import * as fs from 'node:fs';
import { join } from 'node:path';
import { Database } from 'bun:sqlite';
import * as root from '@oh-my-pi/pi-natives';
import { pollFile } from '@oh-my-pi/pi-natives/file-poll';
import * as locks from '@oh-my-pi/pi-natives/sqlite-locks';
import * as vcs from '@oh-my-pi/pi-natives/vcs';
import { observe } from './runtime.mjs';

const unsupportedRepository = 'Repository-backed operations require Linux mode; browser projects are read-only text snapshots';
const requireExclusive = 'OMP requires an exclusive browser VFS for SQLite';
const requireLiveGuard = 'OMP browser SQLite host has no live-file guard';

function expect(label, value, expected) {
  if (JSON.stringify(value) !== JSON.stringify(expected)) {
    throw Error(`${label}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(value)}`);
  }
  return value;
}

async function fails(label, operation, name, code, message) {
  return expect(label, await observe(operation), { error: { name, code, message } });
}

function withoutRepository(path, operation) {
  return fails(path, operation, 'VcsError', 'NotARepository', `not a repository: ${path}`);
}

function unavailable(label, operation, message = unsupportedRepository) {
  return fails(label, operation, 'VcsError', 'Unsupported', message);
}

async function deadline(signal, label) {
  let timer;
  try {
    return await Promise.race([signal, new Promise((_, reject) => {
      timer = setTimeout(() => reject(Error(`${label}: no file change observed`)), 1500);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

async function pollChanges(dir) {
  const parent = join(dir, 'watched');
  fs.mkdirSync(parent);
  const path = join(parent, 'poll.txt');
  const replacement = join(dir, 'replacement.txt');
  fs.writeFileSync(path, 'original');
  fs.writeFileSync(replacement, 'renamed over the old text');
  let change = Promise.withResolvers();
  const seen = [];
  const dispose = pollFile(path, () => {
    const contents = fs.existsSync(path) ? fs.readFileSync(path, 'utf8') : null;
    seen.push(contents);
    change.resolve();
  }, 15);
  try {
    // Let fs.watchFile take its initial sample before replacing its subject.
    await new Promise(resolve => setTimeout(resolve, 45));
    fs.renameSync(replacement, path);
    await deadline(change.promise, 'rename over watched path');
    change = Promise.withResolvers();
    fs.rmSync(parent, { recursive: true });
    fs.writeFileSync(parent, 'a path component may become a regular file');
    await deadline(change.promise, 'replace watched parent with a file');
    change = Promise.withResolvers();
    fs.unlinkSync(parent);
    fs.mkdirSync(parent);
    fs.writeFileSync(path, 'restored parent');
    await deadline(change.promise, 'restore watched path');
    expect('poll before disposal', seen, ['renamed over the old text', null, 'restored parent']);
  } finally {
    dispose();
  }
  fs.writeFileSync(path, 'after disposal');
  await new Promise(resolve => setTimeout(resolve, 75));
  expect('poll after disposal', seen, ['renamed over the old text', null, 'restored parent']);
  return seen;
}

const patch = [
  'diff --git a/note.txt b/note.txt', '--- a/note.txt', '+++ b/note.txt',
  '@@ -1 +1 @@', '-old', '+new', '',
].join('\n');
const selection = { path: 'note.txt', kind: 'indices', indices: [3] };

export async function nativeFilesystem() {
  const dir = 'native-filesystem/snapshot';
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(join(dir, 'note.txt'), 'text snapshot, not a repository');
  const absent = {
    rootDiscover: root.vcsDiscover(dir),
    rootDisplay: root.vcsDiscoverForDisplay(dir), rootGit: root.vcsGitDiscover(dir, { gitDirs: true }),
    rootGitInfo: root.vcsGitRepoInfo(dir), rootJj: root.vcsJjDiscover(dir),
    rootPureJj: root.vcsIsPureJj(dir), git: vcs.git(dir), gitInfo: vcs.gitInfo(dir),
    jj: vcs.jj(dir), pureJj: vcs.isPureJj(dir), repo: vcs.repo(dir), display: vcs.repoForDisplay(dir),
  };
  expect('snapshot outside a repository', absent, {
    rootDiscover: null,
    rootDisplay: null, rootGit: null, rootGitInfo: null, rootJj: null, rootPureJj: false,
    git: null, gitInfo: null, jj: null, pureJj: false, repo: null, display: null,
  });
  let vcsErrors;
  try {
    vcs.requireGit(dir);
  } catch (error) {
    const empty = Object.assign(Error('already applied'), { name: 'VcsError', code: 'EmptyCherryPick' });
    vcsErrors = {
      typed: vcs.isVcsError(error), nonCherryPick: vcs.isEmptyCherryPick(error),
      emptyCherryPick: vcs.isEmptyCherryPick(empty), ordinaryError: vcs.isVcsError(Error('Git failed')),
      plainObject: vcs.isVcsError({ name: 'VcsError' }),
    };
  }
  expect('VCS error classification', vcsErrors, {
    typed: true, nonCherryPick: false, emptyCherryPick: true, ordinaryError: false, plainObject: false,
  });
  const parts = [patch, '', 'no trailing newline', 'already two\n\n'];
  const combined = `${patch}\nno trailing newline\nalready two\n\n`;
  const args = [join(dir, 'note.txt'), String.raw`C:\PROGRA~1\café`];
  return {
    paths: expect('POSIX path spelling', args.map(path => [
      root.expandWindowsLongPath(path), root.getWindowsShortPath(path),
    ]), args.map(path => [path, path])),
    pollFile: await pollChanges(dir),
    nonRepository: { ...absent, require: await withoutRepository(dir, () => vcs.require(dir, 'stage')),
      requireGit: await withoutRepository(dir, () => vcs.requireGit(dir)),
      copyGitObjects: await withoutRepository(dir, () => vcs.copyGitObjects(dir, dir)),
      text: fs.readFileSync(join(dir, 'note.txt'), 'utf8') },
    vcsErrors,
    patches: {
      joinPatches: expect('native patch concatenation', root.vcsJoinPatches(parts), combined),
      wrappedJoinPatches: expect('public patch concatenation', vcs.joinPatches(parts), combined),
    },
  };
}

async function directoryWatch(dir) {
  const event = Promise.withResolvers();
  // The upstream LSP takes node:fs.watch on POSIX, not the Windows-only class.
  const watcher = fs.watch(dir, (_kind, file) => {
    if (file === 'watch.txt') event.resolve(file);
  });
  try {
    fs.writeFileSync(join(dir, 'watch.txt'), 'browser directory changed');
    return {
      platform: expect('browser watch route', process.platform, 'linux'),
      windowsClass: expect('Windows-only watcher', typeof root.DirectoryWatcher, 'undefined'),
      file: await deadline(event.promise, 'POSIX directory watch'),
      text: fs.readFileSync(join(dir, 'watch.txt'), 'utf8'),
    };
  } finally {
    watcher.close();
  }
}

function filesIn(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))
    .flatMap(entry => {
      const path = join(dir, entry.name);
      return [[path, entry.isDirectory() ? null : fs.readFileSync(path, 'utf8')],
        ...(entry.isDirectory() ? filesIn(path) : [])];
    });
}

async function repositoryLimits(dir) {
  const git = join(dir, 'git');
  const jj = join(dir, 'jj');
  const target = join(dir, 'clone');
  const gitDir = join(git, '.git');
  const hook = join(gitDir, 'hooks', 'post-checkout');
  fs.mkdirSync(join(gitDir, 'objects', 'ab'), { recursive: true });
  fs.mkdirSync(join(gitDir, 'refs'), { recursive: true });
  fs.mkdirSync(join(gitDir, 'hooks'));
  fs.mkdirSync(join(jj, '.jj', 'repo'), { recursive: true });
  fs.writeFileSync(join(gitDir, 'HEAD'), 'ref: refs/heads/main\n');
  fs.writeFileSync(join(gitDir, 'objects', 'ab', 'c'.repeat(38)), 'retained object');
  fs.writeFileSync(hook, '#!/bin/sh\nprintf ran > hook-ran\n', { mode: 0o700 });
  fs.writeFileSync(join(git, 'checkout.txt'), 'keep working tree text');
  const before = filesIn(dir);
  const discovery = {};
  for (const [name, run] of Object.entries({
    rootDiscover: () => root.vcsDiscover(git),
    rootDisplay: () => root.vcsDiscoverForDisplay(git), rootGit: () => root.vcsGitDiscover(git),
    rootBare: () => root.vcsGitDiscover(gitDir, { gitDirs: true }), rootGitInfo: () => root.vcsGitRepoInfo(git),
    rootJj: () => root.vcsJjDiscover(jj), git: () => vcs.git(git), gitInfo: () => vcs.gitInfo(git),
    jj: () => vcs.jj(jj), repo: () => vcs.repo(git), display: () => vcs.repoForDisplay(jj),
    require: () => vcs.require(git, 'stage'), requireGit: () => vcs.requireGit(git),
  })) discovery[name] = await unavailable(name, run);
  discovery.pureJj = expect('pure Jujutsu marker', [root.vcsIsPureJj(jj), vcs.isPureJj(jj), vcs.isPureJj(git)],
    [true, true, false]);
  const mutations = {};
  for (const [name, run] of Object.entries({
    rootClone: () => root.vcsGitClone(git, target, {}), rootDetach: () => root.vcsDetachGitDir(git, gitDir),
    clone: () => vcs.clone(git, target), detach: () => vcs.detachGitDir(git, gitDir),
    copyGitObjects: () => vcs.copyGitObjects(git, jj),
  })) mutations[name] = await unavailable(name, run);
  mutations.postCheckoutHook = await unavailable('post-checkout hook',
    () => vcs.runPostCheckoutHook(git, 'f'.repeat(40)), 'Git checkout hooks require Linux mode');
  const after = filesIn(dir);
  expect('VCS failures must not create a checkout, run hooks, or edit metadata', after, before);
  mutations.unchangedFiles = after.filter(([, contents]) => contents !== null).map(([path]) => path);
  const repositoryClasses = {
    repo: expect('generic VCS handle', typeof root.VcsRepo, 'undefined'),
    git: expect('Git VCS handle', typeof root.VcsGitRepo, 'undefined'),
    jj: expect('Jujutsu VCS handle', typeof root.VcsJjWorkspace, 'undefined'),
    markerBacked: [discovery.display, discovery.git, discovery.jj],
  };
  return { repositoryClasses, discovery, mutations };
}

async function unsupportedSearch(n, path) {
  const requests = [];
  return {
    glob: await fails('malformed glob', () => n.glob({ path, pattern: 'x[', recursive: false }),
      'Error', undefined, 'Invalid glob pattern: x['),
    mountedGrep: await fails('denied provider', () => n.grep({ path: 'mem://denied', pattern: 'text', filesystem: {
      async handler(error, request) {
        if (error) throw error;
        requests.push([request.op, request.path]);
        return { error: { code: 'EACCES', message: 'mount denied search' } };
      },
    } }), 'Error', 'EACCES', 'mount denied search'),
    requests: expect('denied provider stopped at metadata', requests, [['metadata', 'mem://denied']]),
    streamLimit: await fails('non-streamable grep pagination', () => n.grep({ path, pattern: 'text',
      maxCount: 1, onMatches: () => { throw Error('unexpected match'); },
    }), 'Error', undefined, 'Streaming grep does not support maxCount or offset'),
    // \K is a PCRE match-start reset, not supported by the JS regexp engine.
    searchLiteral: expect('PCRE escape matched only as literal',
      n.search('plain\n\\K', { pattern: '\\K' }).matches.map(match => [match.lineNumber, match.line]), [[2, '\\K']]),
    hasMatchLiteral: expect('PCRE escape literal and non-match', [n.hasMatch('\\K', '\\K'), n.hasMatch('plain', '\\K')],
      [true, false]),
  };
}

async function lockLimits(dir) {
  const path = join(dir, 'lease');
  const denied = join(dir, 'denied');
  const dbPath = join(dir, 'live.sqlite');
  const lease = root.FileLock.tryAcquire(path);
  try {
    expect('owned file lease', [lease.acquired, root.FileLock.isHeld(path), root.heldFileKind(path)], [true, true, 'locked']);
    const owner = globalThis.ompNativeOwnsSqliteVfs;
    let lockOwnership;
    try {
      globalThis.ompNativeOwnsSqliteVfs = undefined;
      lockOwnership = {
        acquire: await fails('unowned lease', () => root.FileLock.tryAcquire(denied), 'Error', undefined, requireExclusive),
        isHeld: await fails('unowned lock query', () => root.FileLock.isHeld(path), 'Error', undefined, requireExclusive),
        install: await fails('unowned lock shim', () => root.installSqliteLockShim(), 'Error', undefined, requireExclusive),
        wrappedInstall: await fails('unowned lock wrapper', () => locks.installSqliteLockShim(), 'Error', undefined, requireExclusive),
      };
    } finally {
      globalThis.ompNativeOwnsSqliteVfs = owner;
    }
    lockOwnership.deniedFileExists = expect('unowned lease must not create a file', fs.existsSync(denied), false);
    lockOwnership.retained = expect('ownership restoration retains lease', root.FileLock.isHeld(path), true);
    const db = new Database(dbPath);
    const liveGuard = globalThis.ompNativeSqliteHoldsPath;
    let sqliteLiveGuard;
    try {
      const live = expect('real database is classified while open', [root.heldFileKind(dbPath), locks.heldFileKind(dbPath)],
        ['database', 'database']);
      globalThis.ompNativeSqliteHoldsPath = undefined;
      sqliteLiveGuard = { live,
        root: await fails('missing live-file guard', () => root.heldFileKind(dbPath), 'Error', undefined, requireLiveGuard),
        wrapper: await fails('missing wrapped live-file guard', () => locks.heldFileKind(dbPath), 'Error', undefined, requireLiveGuard),
      };
    } finally {
      globalThis.ompNativeSqliteHoldsPath = liveGuard;
      db.close();
    }
    sqliteLiveGuard.closed = expect('closed database lease', locks.heldFileKind(dbPath), null);
    return { lockOwnership, sqliteLiveGuard };
  } finally {
    lease.release();
  }
}

export async function nativeFilesystemLimits(n) {
  const dir = 'native-filesystem-limits';
  fs.mkdirSync(dir);
  return {
    directoryWatcher: await directoryWatch(dir),
    ...await repositoryLimits(dir),
    patches: {
      nativeValidator: expect('Linux-only raw patch validator', typeof root.vcsValidateHunkSelections, 'undefined'),
      wrappedValidator: await fails('wrapped patch validator', () => vcs.validateHunkSelections(patch, [selection]),
        'BrowserNativeUnavailableError', 'ERR_BROWSER_NATIVE_UNAVAILABLE',
        'Git hunk validation is unavailable in browser OMP. Use Linux mode.'),
    },
    search: await unsupportedSearch(n, dir),
    ...await lockLimits(dir),
  };
}
