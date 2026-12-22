import { Database } from 'bun:sqlite';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function equal(label, actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
  return actual;
}

async function failure(label, action, expected) {
  try {
    await action();
  } catch (error) {
    return equal(label, Object.fromEntries(Object.keys(expected)
      .map(key => [key, error[key]])), expected);
  }
  throw Error(`${label}: operation unexpectedly succeeded`);
}

const mode = stat => stat.mode & 0o777;

async function modes(root) {
  const owners = join(root, 'private', 'owners');
  fs.mkdirSync(owners, { recursive: true, mode: 0o700 });
  const parent = mode(fs.lstatSync(join(root, 'private')));
  const directory = mode(fs.lstatSync(owners));
  const file = join(owners, 'direct');
  fs.writeFileSync(file, 'initial', { mode: 0o600 });
  fs.writeFileSync(file, 'overwritten', { mode: 0o644 });
  const overwritten = { mode: mode(fs.lstatSync(file)), data: fs.readFileSync(file, 'utf8') };
  const opened = join(owners, 'open');
  const fd = fs.openSync(opened, 'w', 0o600);
  let created;
  let updated;
  try {
    created = mode(fs.fstatSync(fd));
    fs.fchmodSync(fd, 0o640);
    updated = mode(fs.fstatSync(fd));
  } finally {
    fs.closeSync(fd);
  }
  const moved = join(owners, 'moved');
  fs.renameSync(opened, moved);
  const renamed = mode(fs.lstatSync(moved));
  const missing = await failure('rename removes source', () => fs.lstatSync(opened), { code: 'ENOENT' });
  await fsp.chmod(moved, 0o604);
  const chmod = mode(await fsp.lstat(moved));
  return equal('Run Bun private creation and mode updates', {
    parent, directory, overwritten, created, updated, renamed, chmod, missing,
  }, {
    parent: 0o700, directory: 0o700,
    overwritten: { mode: 0o600, data: 'overwritten' },
    created: 0o600, updated: 0o640, renamed: 0o640, chmod: 0o604,
    missing: { code: 'ENOENT' },
  });
}

async function bunFile(root) {
  const path = join(root, 'Bun-file');
  const file = Bun.file(path);
  const content = 'café\n';
  const written = await Bun.write(path, new Blob([content]));
  const [stat, dir] = await Promise.all([
    file.slice(0, 3).stat(), Bun.file(pathToFileURL(root)).stat(),
  ]);
  const missingPath = join(root, 'never-created');
  const missing = await failure('Bun.file stat missing path',
    () => Bun.file(missingPath).stat(),
    { code: 'ENOENT', syscall: 'stat', path: missingPath });
  missing.path = 'never-created';
  return equal('Run Bun file VFS and sliced stat', {
    written, disk: fs.readFileSync(path, 'utf8'), text: await file.text(),
    slice: await file.slice(0, 3).text(), isFile: stat.isFile(),
    size: stat.size, mtime: Number.isFinite(stat.mtimeMs),
    isDirectory: dir.isDirectory(), missing,
  }, {
    written: 6, disk: content, text: content, slice: 'caf', isFile: true,
    size: 6, mtime: true, isDirectory: true,
    missing: { code: 'ENOENT', syscall: 'stat', path: 'never-created' },
  });
}

async function bunWriteDestination(root) {
  const original = process.cwd();
  const nested = join(root, 'nested');
  fs.mkdirSync(nested);
  try {
    process.chdir(nested);
    const file = Bun.file('destination');
    const url = pathToFileURL(join(nested, 'url target'));
    const fileBytes = await Bun.write(file, new Blob(['café\n']));
    const urlBytes = await Bun.write(url, 'URL bytes');
    return equal('Bun.write persists BunFile and file URL destinations', {
      fileBytes, urlBytes, entries: fs.readdirSync(nested).sort(),
      disk: fs.readFileSync(join(nested, 'destination'), 'utf8'),
      reopened: await Bun.file('destination').text(),
      urlDisk: fs.readFileSync(url, 'utf8'),
    }, {
      fileBytes: 6, urlBytes: 9, entries: ['destination', 'url target'],
      disk: 'café\n', reopened: 'café\n', urlDisk: 'URL bytes',
    });
  } finally {
    process.chdir(original);
  }
}

async function unsupportedWrite(root) {
  const file = join(root, 'unchanged');
  fs.writeFileSync(file, 'original');
  const fd = fs.openSync(file, 'r+');
  try {
    const outcome = await failure('Bun.write unsupported fd destination',
      () => Bun.write(fd, 'overwritten'), { name: 'TypeError' });
    return { outcome, data: equal('Unsupported writes leave bytes intact',
      fs.readFileSync(file, 'utf8'), 'original') };
  } finally {
    fs.closeSync(fd);
  }
}

async function io(root) {
  const dir = join(root, 'data');
  const path = join(dir, 'original');
  await fsp.mkdir(dir);
  await fsp.writeFile(path, 'abcd');
  await fsp.appendFile(path, 'e');
  fs.appendFileSync(path, 'f');
  const fd = fs.openSync(path, 'r+');
  const prefix = Buffer.alloc(2);
  let bytesRead;
  let bytesWritten;
  try {
    bytesRead = fs.readSync(fd, prefix, 0, 2, 0);
    bytesWritten = fs.writeSync(fd, Buffer.from('XY'), 0, 2, 2);
    await new Promise((resolve, reject) => {
      fs.write(fd, Buffer.from('Z'), 0, 1, 4, (error, count) => {
        if (error) reject(error);
        else resolve(count);
      });
    }).then(count => equal('callback write byte count', count, 1));
    fs.ftruncateSync(fd, 5);
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  const closed = await failure('fsync closed descriptor', () => fs.fsyncSync(fd), { code: 'EBADF' });
  const file = await fsp.open(path, 'r');
  let data;
  try { data = await file.readFile('utf8'); }
  finally { await file.close(); }
  const copied = join(dir, 'copy');
  await fsp.copyFile(path, copied);
  const asyncCopyData = await fsp.readFile(copied, 'utf8');
  const excl = await failure('copy exclusive destination', () =>
    fs.copyFileSync(path, copied, fs.constants.COPYFILE_EXCL), { code: 'EEXIST' });
  const syncCopy = join(root, 'sync-copy');
  fs.copyFileSync(path, syncCopy, fs.constants.COPYFILE_EXCL);
  const syncCopyData = fs.readFileSync(syncCopy, 'utf8');
  fs.unlinkSync(syncCopy);
  const mirror = join(root, 'mirror');
  const syncMirror = join(root, 'sync-mirror');
  await fsp.cp(dir, mirror, { recursive: true });
  fs.cpSync(dir, syncMirror, { recursive: true });
  const mirrorData = await fsp.readFile(join(mirror, 'original'), 'utf8');
  const copyData = fs.readFileSync(join(syncMirror, 'copy'), 'utf8');
  const renamed = join(mirror, 'renamed');
  await fsp.rename(join(mirror, 'original'), renamed);
  await fsp.truncate(renamed, 2);
  const truncated = await fsp.readFile(renamed, 'utf8');
  const resolved = fs.realpathSync(`${mirror}/../mirror/renamed`) === renamed &&
    await fsp.realpath(`${mirror}/../mirror/renamed`) === renamed;
  const sizes = [fs.statSync(renamed).size, (await fsp.stat(renamed)).size];
  await fsp.access(renamed, fsp.constants.R_OK);
  fs.accessSync(renamed, fs.constants.R_OK);
  await fsp.unlink(renamed);
  const existence = [fs.existsSync(path), fs.existsSync(renamed)];
  const namespacedRead = await fs.promises.readFile(path, 'utf8');
  fs.unlinkSync(join(mirror, 'copy'));
  const absent = await failure('access unlinked file', () => fsp.access(renamed), { code: 'ENOENT' });
  const contents = (await fsp.readdir(dir)).sort();
  fs.rmdirSync(mirror);
  const temporary = await fsp.mkdtemp(join(root, 'empty-'));
  const temporarySync = fs.mkdtempSync(join(root, 'sync-temp-'));
  const syncTemp = fs.statSync(temporarySync).isDirectory() && temporarySync.startsWith(join(root, 'sync-temp-'));
  fs.writeFileSync(join(temporarySync, 'sentinel'), 'recursive cleanup');
  fs.rmSync(temporarySync, { recursive: true });
  await fsp.rmdir(temporary);
  await fsp.rm(syncMirror, { recursive: true });
  return equal('Run Bun descriptor and tree operations', {
    bytesRead, prefix: prefix.toString(), bytesWritten, data, closed, excl,
    mirrorData, copyData, truncated, resolved, sizes, absent, contents,
    existence, namespacedRead, asyncCopyData, syncCopyData, syncTemp,
    cleaned: fs.readdirSync(root).sort(),
  }, {
    bytesRead: 2, prefix: 'ab', bytesWritten: 2, data: 'abXYZ',
    closed: { code: 'EBADF' }, excl: { code: 'EEXIST' },
    mirrorData: 'abXYZ', copyData: 'abXYZ', truncated: 'ab', resolved: true,
    sizes: [2, 2], absent: { code: 'ENOENT' }, contents: ['copy', 'original'],
    existence: [true, false], namespacedRead: 'abXYZ',
    asyncCopyData: 'abXYZ', syncCopyData: 'abXYZ', syncTemp: true,
    cleaned: ['data'],
  });
}

async function rawWatchFile(path) {
  fs.writeFileSync(path, 'seed');
  const first = Promise.withResolvers();
  const listener = (current, previous) => first.resolve([current.size, previous.size]);
  fs.watchFile(path, { interval: 15 }, listener).unref();
  const timeout = AbortSignal.timeout(1_000);
  const deadline = new Promise((_, reject) =>
    timeout.addEventListener('abort', () => {
      reject(Error('Raw watcher did not deliver a stat sample after rewrite'));
    }, { once: true }));
  let samples;
  try {
    await Bun.sleep(60);
    fs.writeFileSync(path, 'changed bytes');
    samples = await Promise.race([first.promise, deadline]);
  } finally {
    fs.unwatchFile(path, listener);
  }
  return equal('Raw stat watcher reports zero for an existing VFS file', {
    expectedSize: fs.statSync(path).size, samples,
  }, { expectedSize: 13, samples: [0, 0] });
}

async function ioStreams(root) {
  const path = join(root, 'stream');
  const sink = fs.createWriteStream(path);
  await new Promise((resolve, reject) => {
    sink.once('error', reject);
    sink.once('finish', resolve);
    sink.end('streamed bytes');
  });
  let text = '';
  for await (const bytes of fs.createReadStream(path)) text += bytes.toString();
  let watcher;
  try {
    const change = new Promise(resolve => {
      watcher = fs.watch(path, (event, file) => resolve({ event, file }));
    });
    fs.writeFileSync(path, 'changed bytes');
    return equal('Run Bun streams and VFS watch', {
      text, watch: await change, data: fs.readFileSync(path, 'utf8'),
      rawWatchFile: await rawWatchFile(join(root, 'stat-watch')),
    }, {
      text: 'streamed bytes', watch: { event: 'change', file: 'stream' },
      data: 'changed bytes', rawWatchFile: { expectedSize: 13, samples: [0, 0] },
    });
  } finally {
    watcher?.close();
  }
}

async function unsupportedLinks(root) {
  const source = join(root, 'source');
  const target = join(root, 'link');
  await fsp.writeFile(source, 'retained');
  const denied = { code: 'EPERM' };
  const links = {
    hard: await failure('hard link cannot be created', () => fsp.link(source, target), denied),
    hardSync: await failure('sync hard link cannot be created', () => fs.linkSync(source, target), denied),
    symbolic: await failure('symbolic link cannot be created', () => fsp.symlink(source, target), denied),
    read: await failure('readlink on regular file', () => fsp.readlink(source), { code: 'EINVAL' }),
    readSync: await failure('sync readlink on regular file', () => fs.readlinkSync(source), { code: 'EINVAL' }),
  };
  const entries = equal('Rejected links leave only the original file', fs.readdirSync(root), ['source']);
  const content = equal('Rejected links preserve data', fs.readFileSync(source, 'utf8'), 'retained');
  return { links, entries, content };
}

async function sqlite(root) {
  const path = join(root, 'persistent.sqlite');
  const db = new Database(path);
  let rejected = false;
  try {
    db.run('CREATE TABLE proof (id INTEGER PRIMARY KEY, value TEXT NOT NULL)');
    const insert = db.query('INSERT INTO proof VALUES (?, ?)');
    db.transaction(() => insert.run(1, 'committed'))();
    try {
      db.transaction(() => {
        insert.run(2, 'rolled back');
        insert.run(1, 'constraint violation');
      })();
    } catch (error) {
      if (!(error instanceof Error) || !/UNIQUE constraint failed: proof\.id/.test(error.message)) {
        throw error;
      }
      rejected = true;
    }
  } finally {
    db.close();
  }
  const header = fs.readFileSync(path).subarray(0, 16).toString();
  const reopened = new Database(path);
  try {
    const rows = reopened.query('SELECT id, value FROM proof ORDER BY id').all();
    return equal('Run Bun SQLite rollback and reopen', { header, rejected, rows }, {
      header: 'SQLite format 3\0', rejected: true,
      rows: [{ id: 1, value: 'committed' }],
    });
  } finally {
    reopened.close();
  }
}

async function virtualProcess(root) {
  const original = process.cwd();
  const uid = process.getuid();
  if (!Number.isSafeInteger(uid) || uid < 0) throw Error(`Invalid virtual uid: ${uid}`);
  try {
    process.chdir(root);
    fs.writeFileSync('cwd-owned', 'relative from changed cwd');
    const file = join(root, 'cwd-owned');
    const cwd = process.cwd() === root;
    const disk = fs.readFileSync(file, 'utf8');
    const owners = [fs.lstatSync(root).uid, fs.lstatSync(file).uid];
    return equal('Run Bun virtual process identity and working directory', {
      cwd, disk, owners,
    }, {
      cwd: true, disk: 'relative from changed cwd', owners: [uid, uid],
    });
  } finally {
    process.chdir(original);
  }
}

async function virtualMetadata() {
  const originalTitle = process.title;
  const originalCode = process.exitCode;
  const before = process.uptime();
  try {
    process.title = 'omp-gate-b';
    process.exitCode = 7;
    await new Promise(resolve => setTimeout(resolve, 1));
    return equal('Run Bun virtual launch metadata', {
      title: process.title, exitCode: process.exitCode, arch: process.arch,
      platform: process.platform, pid: process.pid, ppid: process.ppid,
      env: process.env.LANG, argv: process.argv[0],
      loadedEntry: fs.existsSync(process.argv[1]),
      execArgv: process.execArgv, version: /^v\d+\.\d+\.\d+$/.test(process.version),
      uptime: process.uptime() > before,
      descriptors: [process.stdin.fd, process.stdout.fd, process.stderr.fd],
    }, {
      title: 'omp-gate-b', exitCode: 7, arch: 'x64', platform: 'linux', pid: 1,
      ppid: 0, env: 'C.UTF-8', argv: 'bun', loadedEntry: true, execArgv: [],
      version: true, uptime: true, descriptors: [0, 1, 2],
    });
  } finally {
    process.title = originalTitle;
    process.exitCode = originalCode;
  }
}

async function virtualEvents() {
  const event = 'gate-b-fs-event';
  const seen = [];
  let tick = false;
  const listener = value => seen.push(value);
  const removed = () => seen.push('removed');
  process.on(event, listener);
  process.once(event, value => seen.push(`once:${value}`));
  process.on(event, removed);
  const registered = process.listenerCount(event);
  try {
    process.off(event, removed);
    process.emit(event, 'first');
    process.emit(event, 'second');
    process.removeListener(event, listener);
    process.emit(event, 'third');
    process.on(event, listener);
    process.removeAllListeners(event);
    process.emit(event, 'fourth');
    await new Promise(resolve => process.nextTick(() => { tick = true; resolve(); }));
    return equal('Run Bun process event delivery and removal', { registered, seen, tick }, {
      registered: 3, seen: ['first', 'once:first', 'second'], tick: true,
    });
  } finally {
    process.removeAllListeners(event);
  }
}

async function virtualExit(root) {
  const entry = join(root, 'exit.mjs');
  fs.writeFileSync(entry, `
process.stdin.once('data', bytes => {
  process.stdout.write('received:' + bytes.toString());
  process.stderr.write('before exit');
  process.exit(7);
  process.stdout.write('after exit');
});
`);
  const child = Bun.spawn(['bun', entry], { stdin: 'pipe', stdout: 'pipe', stderr: 'pipe' });
  child.stdin.write('sentinel');
  child.stdin.end();
  const [code, stdout, stderr] = await Promise.all([
    child.exited, new Response(child.stdout).text(), new Response(child.stderr).text(),
  ]);
  return equal('Run Bun exit and standard-stream side effects', { code, stdout, stderr }, {
    code: 7, stdout: 'received:sentinel', stderr: 'before exit',
  });
}

async function unavailableProcess() {
  const stats = equal('Run Bun reports placeholder process metrics', {
    cpu: process.cpuUsage(), memory: process.memoryUsage(),
  }, {
    cpu: { user: 0, system: 0 },
    memory: { rss: 0, heapTotal: 0, heapUsed: 0, external: 0, arrayBuffers: 0 },
  });
  const ipc = equal('Direct Run Bun launch has no host IPC or executable', {
    channel: typeof process.channel, connected: typeof process.connected, send: typeof process.send,
    virtualExecutable: typeof process.execPath === 'string' && process.execPath.startsWith('/'),
    hostBinary: fs.existsSync(process.execPath), argv0: typeof process.argv0,
    reallyExit: typeof process.reallyExit,
  }, {
    channel: 'undefined', connected: 'undefined', send: 'undefined',
    virtualExecutable: true, hostBinary: false,
    argv0: 'undefined', reallyExit: 'undefined',
  });
  const self = equal('Virtual process can probe its own PID', process.kill(process.pid, 0), true);
  const kill = await failure('No host signal target', () => process.kill(2147483647, 0), { code: 'ESRCH' });
  return { stats, ipc, self, kill };
}

async function timestamps(root) {
  const file = join(root, 'times');
  fs.writeFileSync(file, 'untouched');
  await fsp.utimes(file, 100, 200);
  const asyncStat = await fsp.stat(file);
  fs.utimesSync(file, 300, 400);
  const syncStat = fs.statSync(file);
  return equal('Run Bun only tracks mtime, not independent atime', {
    async: [asyncStat.atimeMs, asyncStat.mtimeMs],
    sync: [syncStat.atimeMs, syncStat.mtimeMs],
    data: fs.readFileSync(file, 'utf8'),
  }, { async: [200000, 200000], sync: [400000, 400000], data: 'untouched' });
}

async function unavailableFs(root) {
  const file = join(root, 'exists');
  fs.writeFileSync(file, 'visible');
  const pathExists = fs.existsSync(file);
  equal('positive control for unimplemented async exists', pathExists, true);
  const outcome = await failure('fs/promises lacks exists', () => fsp.exists(file), { name: 'TypeError' });
  return { pathExists, outcome };
}

const scoped = probe => async () => {
  const root = fs.mkdtempSync(join(process.cwd(), 'platform-fs-'));
  try { return await probe(root); }
  finally { fs.rmSync(root, { recursive: true }); }
};

export const platformFs = {
  'platform-fs-modes': scoped(modes),
  'platform-fs-bun-file': scoped(bunFile),
  'platform-fs-bun-write-destination': scoped(bunWriteDestination),
  'platform-fs-bun-write-unavailable': scoped(unsupportedWrite),
  'platform-fs-io': scoped(io),
  'platform-fs-streams': scoped(ioStreams),
  'platform-fs-link-degradation': scoped(unsupportedLinks),
  'platform-fs-unavailable': scoped(unavailableFs),
  'platform-fs-timestamps': scoped(timestamps),
  'platform-fs-sqlite': scoped(sqlite),
  'platform-fs-process': scoped(virtualProcess),
  'platform-fs-process-metadata': virtualMetadata,
  'platform-fs-process-events': virtualEvents,
  'platform-fs-process-exit': scoped(virtualExit),
  'platform-fs-process-ipc': unavailableProcess,
};
