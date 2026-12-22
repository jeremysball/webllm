import assert from 'node:assert/strict';
import {spawn, spawnSync} from 'node:child_process';
import {once} from 'node:events';
import {existsSync} from 'node:fs';
import {copyFile, mkdir, mkdtemp, readFile, readdir, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

const scripts = new URL('../scripts/', import.meta.url);
const entry = 'probe-browser-omp.mjs';
const worker = `
  import {spawn} from 'node:child_process';
  import {once} from 'node:events';
  import {mkdirSync, symlinkSync, writeFileSync} from 'node:fs';
  import {join} from 'node:path';
  const {PROBE_SCRATCH, FIXTURE_MODE, WEBLLM_BROWSER_OMP_GGUF} = process.env;
  const profile = join(PROBE_SCRATCH, 'profile', 'OPFS');
  mkdirSync(profile, {recursive: true});
  writeFileSync(join(profile, 'cached.gguf'), 'model cache');
  symlinkSync(WEBLLM_BROWSER_OMP_GGUF, join(profile, 'external'));
  let escapedPid = null;
  if (FIXTURE_MODE === 'escaped') {
    const child = spawn(process.execPath, ['-e', \`
      process.send('ready', () => process.disconnect());
      const timer = setInterval(() => {
        const fs = require('node:fs');
        if (fs.existsSync(process.argv[1])) {
          fs.writeFileSync(process.argv[1] + '.ack', 'still alive after supervisor exit');
          clearInterval(timer);
        }
      }, 30);
      setTimeout(() => process.exit(0), 8000).unref();
    \`, process.argv[3]], {detached: true, stdio: ['ignore', 'inherit', 'inherit', 'ipc']});
    await once(child, 'message');
    escapedPid = child.pid;
    child.unref();
  }
  console.log(JSON.stringify({scratch: PROBE_SCRATCH, args: process.argv.slice(2), childPid: escapedPid}));
  if (FIXTURE_MODE === 'failed') process.exitCode = 23;
`;

function pidAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return error.code === 'EPERM';
  }
}

async function waitFor(check, timeoutMs = 5_000) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (check()) return true;
    await new Promise(resolve => setTimeout(resolve, 25));
  }
  return check();
}

async function setupBin(t, workerSource) {
  const root = await mkdtemp(join(tmpdir(), 'omp-supervisor-budget-'));
  t.after(() => rm(root, {recursive: true, force: true}));
  for (const name of [entry, 'probe-browser-omp-supervisor.py']) {
    await copyFile(new URL(name, scripts), join(root, name));
  }
  await writeFile(join(root, 'probe-browser-omp-worker.mjs'), workerSource);
  return {root, entryPath: join(root, entry)};
}

function spawnProbe(entryPath, env) {
  const child = spawn(process.execPath, [entryPath], {env: {...process.env, ...env}});
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stdout.on('data', data => { stdout += data; });
  child.stderr.on('data', data => { stderr += data; });
  const exited = once(child, 'exit').then(([code, signal]) => ({code, signal}));
  return {child, exited, stdout: () => stdout, stderr: () => stderr};
}

async function firstJson(getStdout) {
  let parsed = null;
  const found = await waitFor(() => {
    const line = getStdout().split('\n').find(value => value.trim().startsWith('{'));
    if (line) parsed = JSON.parse(line);
    return parsed !== null;
  });
  assert.ok(found, 'fixture worker printed no JSON line');
  return parsed;
}

const fastBudgets = {
  WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS: '500',
  WEBLLM_BROWSER_OMP_SUPERVISOR_TERM_MS: '400',
  WEBLLM_BROWSER_OMP_SUPERVISOR_KILL_MS: '500',
  WEBLLM_BROWSER_OMP_SUPERVISOR_REAP_MS: '300',
};

for (const [mode, status] of [['closed', 0], ['escaped', 0], ['failed', 23]]) {
  test(`probe ${mode}: cleanup follows the whole process tree`, {skip: process.platform !== 'linux'}, async t => {
    const root = await mkdtemp(join(tmpdir(), 'omp-supervision-test-'));
    const release = join(root, 'release');
    let escapedPid;
    t.after(async () => {
      if (escapedPid && pidAlive(escapedPid)) {
        try { process.kill(escapedPid, 'SIGKILL'); } catch {}
      }
      await rm(root, {recursive: true, force: true});
    });
    const bin = join(root, 'scripts');
    const supplied = join(root, 'supplied');
    await mkdir(bin);
    await mkdir(supplied);
    const gguf = join(supplied, 'supplied.gguf');
    await writeFile(gguf, 'supplied model');
    for (const name of await readdir(scripts)) {
      if (name === entry || name === 'probe-browser-omp-supervisor.py') {
        await copyFile(new URL(name, scripts), join(bin, name));
      }
    }
    await writeFile(join(bin, 'probe-browser-omp-worker.mjs'), worker);
    const result = spawnSync(process.execPath, [join(bin, entry), supplied, release], {
      env: {...process.env, TMPDIR: root, PROBE_SCRATCH: supplied,
        WEBLLM_BROWSER_OMP_GGUF: gguf, FIXTURE_MODE: mode},
      encoding: 'utf8', timeout: 5_000,
    });
    assert.ifError(result.error);
    const {scratch, args, childPid} = JSON.parse(result.stdout);
    escapedPid = childPid;
    assert.deepEqual(args, [supplied, release]);
    assert.equal(await readFile(gguf, 'utf8'), 'supplied model');
    assert.equal(result.status, status, result.stderr);
    if (mode === 'escaped') {
      // The detached descendant is terminated and reaped before scratch
      // removal, so nothing writes into the profile afterwards.
      assert.ok(childPid > 0, 'fixture reported no detached child pid');
      assert.equal(pidAlive(childPid), false, 'detached descendant survived the supervisor');
      assert.equal(existsSync(scratch), false, `populated profile retained at ${scratch}`);
    } else {
      assert.equal(existsSync(scratch), false, `populated profile retained at ${scratch}`);
    }
  });
}

test('launcher works without execve and stops when the output pipe is full',
  {skip: process.platform !== 'linux', timeout: 15000}, async t => {
    const {spawn} = await import('node:child_process');
    const {once} = await import('node:events');
    const root = await mkdtemp(join(tmpdir(), 'omp-supervisor-output-'));
    t.after(() => rm(root, {recursive: true, force: true}));
    for (const name of [entry, 'probe-browser-omp-supervisor.py']) {
      await copyFile(new URL(name, scripts), join(root, name));
    }
    await writeFile(join(root, 'legacy.cjs'), 'process.execve = undefined;');
    const script = join(root, 'probe-browser-omp-worker.mjs');
    await writeFile(script, 'console.log("ready");');
    const opts = {env: {...process.env, TMPDIR: root}};
    const legacy = spawnSync(process.execPath, ['-r', join(root, 'legacy.cjs'), join(root, entry)],
      {...opts, timeout: 5000, encoding: 'utf8'});
    assert.equal(legacy.status, 0, legacy.stderr);
    assert.equal(legacy.stdout, 'ready\n');
    await writeFile(script, 'process.stdout.write(Buffer.alloc(4 * 1024 * 1024));');
    const child = spawn(process.execPath, [join(root, entry)], opts);
    const timer = setTimeout(() => child.kill(), 6500);
    try {
      const [code, signal] = await once(child, 'exit');
      assert.equal(signal, null);
      assert.equal(code, 1);
    } finally {
      clearTimeout(timer);
      child.stdout.destroy();
      child.stderr.destroy();
    }
  });

const hangingWorker = `
  import {spawn} from 'node:child_process';
  import {mkdirSync} from 'node:fs';
  import {join} from 'node:path';
  mkdirSync(join(process.env.PROBE_SCRATCH, 'profile'), {recursive: true});
  process.on('SIGTERM', () => {});
  const child = spawn(process.execPath,
    ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
    {stdio: 'ignore'});
  console.log(JSON.stringify({scratch: process.env.PROBE_SCRATCH,
    workerPid: process.pid, childPid: child.pid}));
  setInterval(() => {}, 1000);
`;

test('overall deadline terminates a hung worker tree that ignores SIGTERM',
  {skip: process.platform !== 'linux', timeout: 15000}, async t => {
    const {root, entryPath} = await setupBin(t, hangingWorker);
    const unrelated = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000);'],
      {stdio: 'ignore'});
    t.after(() => { try { unrelated.kill('SIGKILL'); } catch {} });
    const started = Date.now();
    const probe = spawnProbe(entryPath, {...fastBudgets, TMPDIR: root});
    const {scratch, workerPid, childPid} = await firstJson(probe.stdout);
    // Positive controls: the whole tree (and the unrelated sleeper) is
    // alive before the deadline fires.
    assert.equal(pidAlive(workerPid), true);
    assert.equal(pidAlive(childPid), true);
    assert.equal(pidAlive(unrelated.pid), true);
    const {code, signal} = await probe.exited;
    assert.equal(signal, null);
    assert.equal(code, 1, probe.stderr());
    assert.ok(Date.now() - started < 10_000, 'supervisor did not exit promptly');
    assert.match(probe.stderr(), /deadline exceeded/);
    assert.equal(pidAlive(workerPid), false);
    assert.equal(pidAlive(childPid), false);
    assert.equal(pidAlive(unrelated.pid), true, 'unrelated process was signalled');
    assert.equal(existsSync(scratch), false);
  });

const gracefulWorker = `
  import {spawn} from 'node:child_process';
  import {mkdirSync, writeFileSync} from 'node:fs';
  import {join} from 'node:path';
  mkdirSync(join(process.env.PROBE_SCRATCH, 'profile'), {recursive: true});
  const child = spawn(process.execPath, ['-e', \`
    const fs = require('node:fs');
    process.on('SIGTERM', () => {
      fs.writeFileSync(process.env.FIXTURE_MARKER, 'term');
      process.exit(0);
    });
    setInterval(() => {}, 1000);
  \`], {stdio: 'ignore'});
  console.log(JSON.stringify({scratch: process.env.PROBE_SCRATCH,
    workerPid: process.pid, childPid: child.pid}));
  setInterval(() => {}, 1000);
`;

for (const [name, signum, code] of [['SIGTERM', 'SIGTERM', 143], ['SIGINT', 'SIGINT', 130]]) {
  test(`${name} to the supervisor terminates and reaps the worker tree`,
    {skip: process.platform !== 'linux', timeout: 15000}, async t => {
      const {root, entryPath} = await setupBin(t, gracefulWorker);
      const marker = join(root, 'term-marker');
      const probe = spawnProbe(entryPath, {
        ...fastBudgets,
        WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS: '30000',
        WEBLLM_BROWSER_OMP_SUPERVISOR_TERM_MS: '3000',
        TMPDIR: root, FIXTURE_MARKER: marker,
      });
      const {scratch, workerPid, childPid} = await firstJson(probe.stdout);
      assert.equal(pidAlive(workerPid), true);
      assert.equal(pidAlive(childPid), true);
      probe.child.kill(signum);
      const exited = await probe.exited;
      assert.equal(exited.signal, null);
      assert.equal(exited.code, code, probe.stderr());
      // Positive control for graceful escalation: the descendant's own
      // SIGTERM handler ran (it cannot run if SIGKILL came first).
      assert.equal(await readFile(marker, 'utf8'), 'term');
      assert.equal(pidAlive(workerPid), false);
      assert.equal(pidAlive(childPid), false);
      assert.equal(existsSync(scratch), false);
    });
}

test('a second signal escalates past the SIGTERM grace window',
  {skip: process.platform !== 'linux', timeout: 15000}, async t => {
    const stubbornWorker = `
      import {spawn} from 'node:child_process';
      import {mkdirSync, writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      mkdirSync(join(process.env.PROBE_SCRATCH, 'profile'), {recursive: true});
      const child = spawn(process.execPath,
        ['-e', "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"],
        {stdio: 'ignore'});
      process.on('SIGTERM', () => writeFileSync(process.env.FIXTURE_MARKER, 'term'));
      console.log(JSON.stringify({scratch: process.env.PROBE_SCRATCH,
        workerPid: process.pid, childPid: child.pid}));
      setInterval(() => {}, 1000);
    `;
    const {root, entryPath} = await setupBin(t, stubbornWorker);
    const marker = join(root, 'term-marker');
    const probe = spawnProbe(entryPath, {
      ...fastBudgets,
      WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS: '60000',
      WEBLLM_BROWSER_OMP_SUPERVISOR_TERM_MS: '8000',
      TMPDIR: root, FIXTURE_MARKER: marker,
    });
    const {scratch, workerPid, childPid} = await firstJson(probe.stdout);
    assert.equal(pidAlive(workerPid), true);
    assert.equal(pidAlive(childPid), true);
    probe.child.kill('SIGTERM');
    // The worker (the supervisor's only direct child) observed SIGTERM
    // and ignored it; only then does the second supervisor signal
    // prove the escalation shortcut.
    assert.equal(await waitFor(() => existsSync(marker)), true);
    assert.equal(pidAlive(workerPid), true);
    assert.equal(pidAlive(childPid), true);
    const secondSignalAt = Date.now();
    probe.child.kill('SIGTERM');
    const exited = await probe.exited;
    assert.equal(exited.code, 143, probe.stderr());
    assert.ok(Date.now() - secondSignalAt < 4_000,
      'second signal did not escalate promptly');
    assert.equal(pidAlive(workerPid), false);
    assert.equal(pidAlive(childPid), false);
    assert.equal(existsSync(scratch), false);
  });

test('detached descendant ignoring SIGTERM is SIGKILLed after the worker exits',
  {skip: process.platform !== 'linux', timeout: 15000}, async t => {
    const detachedWorker = `
      import {spawn} from 'node:child_process';
      import {mkdirSync, writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      mkdirSync(join(process.env.PROBE_SCRATCH, 'profile'), {recursive: true});
      const child = spawn(process.execPath, ['-e', \`
        const fs = require('node:fs');
        process.on('SIGTERM', () => {});
        fs.writeFileSync(process.env.FIXTURE_MARKER, 'alive');
        setInterval(() => {}, 1000);
      \`], {detached: true, stdio: 'ignore'});
      child.unref();
      console.log(JSON.stringify({scratch: process.env.PROBE_SCRATCH, childPid: child.pid}));
    `;
    const {root, entryPath} = await setupBin(t, detachedWorker);
    const marker = join(root, 'child-ready');
    const probe = spawnProbe(entryPath, {
      ...fastBudgets,
      WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS: '30000',
      WEBLLM_BROWSER_OMP_SUPERVISOR_REAP_MS: '1500',
      TMPDIR: root, FIXTURE_MARKER: marker,
    });
    const {scratch, childPid} = await firstJson(probe.stdout);
    assert.equal(await waitFor(() => existsSync(marker)), true);
    assert.equal(pidAlive(childPid), true);
    const exited = await probe.exited;
    assert.equal(exited.code, 0, probe.stderr());
    assert.equal(pidAlive(childPid), false);
    assert.equal(existsSync(scratch), false);
  });

test('detached child spawned by a dying worker SIGTERM handler is adopted and terminated',
  {skip: process.platform !== 'linux', timeout: 15000}, async t => {
    const lateSpawnWorker = `
      import {spawn} from 'node:child_process';
      import {mkdirSync, writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      mkdirSync(join(process.env.PROBE_SCRATCH, 'profile'), {recursive: true});
      let spawned = false;
      process.on('SIGTERM', () => {
        if (spawned) return;
        spawned = true;
        const child = spawn(process.execPath, ['-e', \`
          const fs = require('node:fs');
          process.on('SIGTERM', () => {
            fs.writeFileSync(process.env.FIXTURE_TERM_MARKER, 'term');
            process.exit(0);
          });
          fs.writeFileSync(process.env.FIXTURE_READY_MARKER, 'ready');
          setInterval(() => {}, 1000);
        \`], {detached: true, stdio: 'ignore'});
        child.unref();
        writeFileSync(process.env.FIXTURE_PID_MARKER, String(child.pid));
        setTimeout(() => process.exit(0), 400);
      });
      console.log(JSON.stringify({scratch: process.env.PROBE_SCRATCH, workerPid: process.pid}));
      setInterval(() => {}, 1000);
    `;
    const {root, entryPath} = await setupBin(t, lateSpawnWorker);
    const pidMarker = join(root, 'late-pid');
    const readyMarker = join(root, 'late-ready');
    const termMarker = join(root, 'late-term');
    const probe = spawnProbe(entryPath, {
      ...fastBudgets,
      WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS: '30000',
      WEBLLM_BROWSER_OMP_SUPERVISOR_TERM_MS: '3000',
      TMPDIR: root, FIXTURE_PID_MARKER: pidMarker,
      FIXTURE_READY_MARKER: readyMarker, FIXTURE_TERM_MARKER: termMarker,
    });
    const {scratch, workerPid} = await firstJson(probe.stdout);
    assert.equal(pidAlive(workerPid), true);
    probe.child.kill('SIGTERM');
    // Positive controls: the late-spawned detached child is alive and
    // has its SIGTERM handler installed while the worker is dying.
    assert.equal(await waitFor(() => existsSync(pidMarker)), true);
    const latePid = Number(await readFile(pidMarker, 'utf8'));
    assert.equal(await waitFor(() => existsSync(readyMarker)), true);
    assert.equal(pidAlive(latePid), true);
    const exited = await probe.exited;
    assert.equal(exited.code, 143, probe.stderr());
    // The child only dies by the adopted-direct-child round: its own
    // SIGTERM handler ran after the worker had already exited.
    assert.equal(await readFile(termMarker, 'utf8'), 'term');
    assert.equal(pidAlive(latePid), false);
    assert.equal(pidAlive(workerPid), false);
    assert.equal(existsSync(scratch), false);
  });

test('worker can wait for an adopted descendant to disappear before exiting',
  {skip: process.platform !== 'linux', timeout: 10000}, async t => {
    const {root, entryPath} = await setupBin(t, `
      import {execFileSync} from 'node:child_process';
      import {existsSync} from 'node:fs';
      import {setTimeout} from 'node:timers/promises';
      const pid = Number(execFileSync('sh', ['-c', 'sleep 30 >/dev/null 2>&1 & echo $!']));
      if (!(pid > 1)) throw new Error('missing descendant');
      process.kill(pid, 'SIGTERM');
      while (existsSync('/proc/' + pid)) await setTimeout(20);
      process.exitCode = 23;
    `);
    const probe = spawnProbe(entryPath, {...fastBudgets, TMPDIR: root,
      WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS: '3000'});
    assert.equal((await probe.exited).code, 23, probe.stderr());
  });

test('scratch identity change fails closed and retains the replacement',
  {skip: process.platform !== 'linux', timeout: 15000}, async t => {
    const swappingWorker = `
      import {mkdirSync, rmSync, writeFileSync} from 'node:fs';
      import {join} from 'node:path';
      const scratch = process.env.PROBE_SCRATCH;
      console.log(JSON.stringify({scratch}));
      rmSync(scratch, {recursive: true, force: true});
      mkdirSync(scratch, {recursive: true});
      writeFileSync(join(scratch, 'marker'), 'kept');
    `;
    const {root, entryPath} = await setupBin(t, swappingWorker);
    const result = spawnSync(process.execPath, [entryPath], {
      env: {...process.env, ...fastBudgets, TMPDIR: root},
      encoding: 'utf8', timeout: 10_000,
    });
    assert.ifError(result.error);
    const {scratch} = JSON.parse(result.stdout);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /retained scratch.*identity changed/);
    assert.equal(await readFile(join(scratch, 'marker'), 'utf8'), 'kept');
  });

test('invalid supervisor budgets fail closed before spawning the worker',
  {skip: process.platform !== 'linux', timeout: 15000}, async t => {
    const {root, entryPath} = await setupBin(t, 'console.log("worker ran");\n');
    const valid = spawnSync(process.execPath, [entryPath], {
      env: {...process.env, TMPDIR: root}, encoding: 'utf8', timeout: 10_000,
    });
    assert.equal(valid.status, 0, valid.stderr);
    assert.equal(valid.stdout, 'worker ran\n');
    for (const bad of ['0', 'not-a-number']) {
      const invalid = spawnSync(process.execPath, [entryPath], {
        env: {...process.env, TMPDIR: root,
          WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS: bad},
        encoding: 'utf8', timeout: 10_000,
      });
      assert.equal(invalid.status, 1, invalid.stderr);
      assert.equal(invalid.stdout, '', 'worker ran despite an invalid budget');
      assert.match(invalid.stderr, /WEBLLM_BROWSER_OMP_SUPERVISOR_TIMEOUT_MS/);
    }
  });
