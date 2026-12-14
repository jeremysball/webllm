import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {
  armBoundedExit,
  closeContextVerified,
  closePageBounded,
  descendantPids,
  ownedPidRecord,
  pidAlive,
  reapOwnedBounded,
  runBoundedSteps,
  settleBound,
  snapshotChildPids,
  terminateOwnedPids,
} from '../scripts/probe-browser-omp-bounded.mjs';
const HELPER_URL = new URL('../scripts/probe-browser-omp-bounded.mjs', import.meta.url).href;
async function recordOf(child) {
  const record = ownedPidRecord(child.pid);
  assert.ok(record, `positive control: /proc identity for pid ${child.pid}`);
  assert.equal(pidAlive(record), true, 'positive control: record alive before');
  return record;
}

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

async function sleeperIgnoringTerm() {
  const child = spawn(process.execPath, ['-e',
    'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000);'],
    {detached: true, stdio: ['ignore', 'pipe', 'ignore']});
  // The child prints only after its SIGTERM handler is installed, so a
  // SIGTERM sent after this resolves is genuinely ignored (SIGKILL path).
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('error', reject);
  });
  return child;
}

async function sleeperPlain() {
  const child = spawn(process.execPath, ['-e',
    'console.log("ready"); setInterval(() => {}, 1000);'],
    {detached: true, stdio: ['ignore', 'pipe', 'ignore']});
  await new Promise((resolve, reject) => {
    child.stdout.once('data', resolve);
    child.once('error', reject);
  });
  return child;
}

async function exited(child) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise(resolve => child.once('exit', resolve));
}

async function cleanupChild(child) {
  try { process.kill(child.pid, 'SIGKILL'); } catch {}
  await settleBound(() => exited(child), 2_000);
}

test('settleBound returns the value of a promptly resolving operation', async () => {
  const result = await settleBound(async () => 42, 1_000);
  assert.equal(result.status, 'fulfilled');
  assert.equal(result.value, 42);
});

test('settleBound surfaces a prompt rejection with the original error', async () => {
  const failure = new Error('boom-prompt');
  const result = await settleBound(async () => { throw failure; }, 1_000);
  assert.equal(result.status, 'rejected');
  assert.equal(result.error, failure);
});

test('settleBound times out a stuck operation and sinks its late rejection', async () => {
  const unhandled = [];
  const onUnhandled = error => unhandled.push(error);
  process.on('unhandledRejection', onUnhandled);
  try {
    let rejectStuck;
    const stuck = new Promise((_, reject) => { rejectStuck = reject; });
    const started = Date.now();
    const result = await settleBound(() => stuck, 120);
    const elapsed = Date.now() - started;
    assert.equal(result.status, 'timeout');
    assert.ok(elapsed >= 100 && elapsed < 5_000,
      `bounded settle took ${elapsed}ms`);
    rejectStuck(new Error('late-stuck-rejection'));
    await sleep(250);
    assert.equal(unhandled.length, 0,
      `late rejection escaped as unhandled: ${unhandled[0]}`);
  } finally {
    process.off('unhandledRejection', onUnhandled);
  }
});

test('closePageBounded closes a normal page and bounds a stuck one', async () => {
  let closed = false;
  const normal = await closePageBounded({close: async () => { closed = true; }}, 1_000);
  assert.equal(closed, true);
  assert.deepEqual(
    {status: normal.status, closed: normal.closed},
    {status: 'fulfilled', closed: true});

  const stuck = await closePageBounded({close: () => new Promise(() => {})}, 120);
  assert.equal(stuck.status, 'timeout');
  assert.equal(stuck.closed, false);

  const failure = new Error('close-boom');
  const rejected = await closePageBounded({close: async () => { throw failure; }}, 1_000);
  assert.equal(rejected.status, 'rejected');
  assert.equal(rejected.closed, false);
  assert.equal(rejected.error, failure);
});

test('terminateOwnedPids SIGKILLs a SIGTERM-ignoring owned child and proves it reaped', async () => {
  const child = await sleeperIgnoringTerm();
  try {
    const record = await recordOf(child);
    const result = await terminateOwnedPids([record], {termMs: 300, killMs: 5_000});
    assert.deepEqual(result.targets, [record]);
    assert.deepEqual(result.survivors, []);
    assert.deepEqual(result.gone, [record]);
    // ESRCH (not a zombie) is the reaping proof: the pid no longer exists.
    assert.equal(pidAlive(record), false);
    await exited(child);
  } finally {
    await cleanupChild(child);
  }
});

test('F3: stale pid identity on a live sleeper is never signalled; correct identity reaps it', async () => {
  // Plain sleeper (default SIGTERM disposition): if the stale record
  // were signalled at all, this process would die — the assertion
  // below therefore proves no signal was sent, not merely no kill.
  const child = await sleeperPlain();
  try {
    const record = await recordOf(child);
    const stale = {...record, starttime: String(Number(record.starttime) + 1)};
    assert.equal(pidAlive(stale), false,
      'mismatched identity reads gone-for-ownership while the pid lives');
    assert.equal(pidAlive(record), true, 'positive control: sleeper itself alive');
    const refused = await terminateOwnedPids([stale], {termMs: 200, killMs: 300});
    assert.deepEqual(refused.targets, [stale]);
    assert.deepEqual(refused.survivors, []);
    assert.deepEqual(refused.gone, [stale]);
    await sleep(300);
    assert.equal(pidAlive(record), true,
      'stale identity must leave the live process completely untouched');
    const killed = await terminateOwnedPids([record], {termMs: 300, killMs: 5_000});
    assert.deepEqual(killed.survivors, []);
    assert.equal(pidAlive(record), false, 'correct identity reaps the sleeper');
    await exited(child);
  } finally {
    await cleanupChild(child);
  }
});

test('F1: absent context with a live owned record terminates and reaps it', async () => {
  const child = await sleeperIgnoringTerm();
  try {
    const record = await recordOf(child);
    const result = await closeContextVerified(null, [record],
      {closeMs: 200, termMs: 300, killMs: 5_000, reapedMs: 1_000});
    assert.equal(result.absent, true);
    assert.equal(result.terminated, true,
      'absent context must still terminate supplied owned pids');
    assert.equal(result.trackedClosed, true);
    assert.equal(result.ownership, 'unknown');
    assert.deepEqual(result.survivors, []);
    assert.ok(result.knownPids.some(r => r.pid === child.pid),
      'knownPids must report the supplied owned record, not []');
    assert.equal(pidAlive(record), false, 'owned pid reaped despite absent context');
    await exited(child);
  } finally {
    await cleanupChild(child);
  }
});

test('F3b: stale root record enumerates no descendants and signals neither tree member', async () => {
  const parent = spawn(process.execPath, ['-e',
    `const {spawn} = require('node:child_process');
     const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
     console.log(g.pid);
     setInterval(() => {}, 1000);`],
    {stdio: ['ignore', 'pipe', 'ignore']});
  let childPid = null;
  try {
    childPid = Number(await new Promise((resolve, reject) => {
      parent.stdout.once('data', chunk => resolve(chunk.toString().trim()));
      parent.once('error', reject);
    }));
    const parentRecord = await recordOf(parent);
    const childRecord = (await descendantPids([parentRecord])).find(r => r.pid === childPid);
    assert.ok(childRecord, 'positive control: child record discovered via correct parent');
    assert.equal(pidAlive(childRecord), true, 'positive control: child alive before');
    const stale = {...parentRecord, starttime: String(Number(parentRecord.starttime) + 1)};
    assert.equal(pidAlive(stale), false,
      'mismatched root identity reads gone-for-ownership');
    assert.deepEqual(await descendantPids([stale]), [],
      'stale root must enumerate no descendants (children are not owned via it)');
    const refused = await terminateOwnedPids([stale], {termMs: 200, killMs: 300});
    assert.deepEqual(refused.targets, [stale]);
    assert.deepEqual(refused.survivors, []);
    await sleep(300);
    assert.equal(pidAlive(parentRecord), true,
      'stale root must leave the live parent untouched');
    assert.equal(pidAlive(childRecord), true,
      'stale root must leave the parent child untouched (no descendant kill)');
    const killed = await terminateOwnedPids([parentRecord], {termMs: 300, killMs: 5_000});
    assert.deepEqual(killed.survivors, []);
    assert.equal(pidAlive(parentRecord), false, 'correct root identity reaps parent');
    assert.equal(pidAlive(childRecord), false, 'correct root identity reaps child tree');
    await exited(parent);
  } finally {
    for (const pid of [childPid, parent.pid]) {
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    }
    await Promise.race([exited(parent), sleep(2_000)]);
  }
});

test('F3c: missing identity and bare integers are never signalled', async () => {
  const child = await sleeperPlain();
  try {
    const record = await recordOf(child);
    assert.equal(pidAlive({pid: child.pid}), false,
      'record without starttime is unverifiable: not alive-for-ownership');
    assert.equal(pidAlive(child.pid), false,
      'bare integer pid is not an owned record');
    const noId = await terminateOwnedPids([{pid: child.pid}], {termMs: 100, killMs: 100});
    assert.deepEqual(noId.targets, [], 'identity-less record yields no targets');
    const bare = await terminateOwnedPids([child.pid], {termMs: 100, killMs: 100});
    assert.deepEqual(bare.targets, [], 'bare integer yields no targets');
    await sleep(300);
    assert.equal(pidAlive(record), true,
      'unverifiable inputs must leave the live process untouched');
    const killed = await terminateOwnedPids([record], {termMs: 300, killMs: 5_000});
    assert.deepEqual(killed.survivors, []);
    assert.equal(pidAlive(record), false, 'verified record still reaps');
    await exited(child);
  } finally {
    await cleanupChild(child);
  }
});

test('runBoundedSteps validates every budget before starting any step', async () => {
  const ran = [];
  await assert.rejects(runBoundedSteps([
    {label: 'first', timeoutMs: 1_000, run: async () => { ran.push('first'); }},
    {label: 'overflow', timeoutMs: 2_147_483_647 + 1, run: async () => { ran.push('overflow'); }},
  ]), TypeError);
  assert.deepEqual(ran, [], 'no step may start when a later budget is invalid');
});

test('runBoundedSteps records the error of a step that rejects during grace', async () => {
  const failure = new Error('late-boom');
  const {results} = await runBoundedSteps([
    {label: 'slow-fail', timeoutMs: 120, graceMs: 2_000, run: async () => {
      await sleep(500);
      throw failure;
    }},
  ]);
  assert.equal(results[0].status, 'timeout');
  assert.equal(results[0].lateSettled, true);
  assert.equal(results[0].error, failure,
    'late rejection cause must survive on the timeout record');
});

test('F2b: subprocess emergency-reaps owned child after abandoned context, before exit',
  {timeout: 30_000}, async () => {
    const source = `
import {spawn} from 'node:child_process';
import {armBoundedExit, ownedPidRecord, reapOwnedBounded, runBoundedSteps, terminateOwnedPids}
  from ${JSON.stringify(HELPER_URL)};
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const sleeper = spawn(process.execPath, ['-e',
  'process.on("SIGTERM", () => {}); console.log("ready"); setInterval(() => {}, 1000);'],
  {detached: true, stdio: ['ignore', 'pipe', 'ignore']});
await new Promise(resolve => sleeper.stdout.once('data', resolve));
const record = ownedPidRecord(sleeper.pid);
const {results} = await runBoundedSteps([
  {label: 'context close', timeoutMs: 120, graceMs: 150, run: async () => {
    await sleep(4000);
    await terminateOwnedPids([record], {termMs: 100, killMs: 1000});
  }},
  {label: 'independent', timeoutMs: 1_000, run: async () => {}},
]);
const ctx = results.find(r => r.label === 'context close');
let emergency = 'not-run';
if (ctx && ctx.status !== 'fulfilled') {
  const result = await reapOwnedBounded([record],
    {termMs: 300, killMs: 5_000, budgetMs: 4_000});
  emergency = result.recordedGone ? 'recorded processes gone' : result.status;
}
process.stdout.write(JSON.stringify({record, emergency,
  statuses: results.map(r => r.label + ':' + r.status)}) + '\\n');
armBoundedExit(1, 200);
`;
    const {code, stdout, elapsed} = await runExitScript(null, source);
    const payload = JSON.parse(stdout.trim().split('\n').at(-1));
    try {
      assert.equal(code, 1, `fixture must exit 1, stdout: ${stdout}`);
      assert.deepEqual(payload.statuses, ['context close:timeout', 'independent:fulfilled']);
      assert.equal(payload.emergency, 'recorded processes gone',
        'bounded emergency reap must complete before forced exit');
      assert.ok(elapsed < 3_500,
        `exit must precede the 4000ms late work (${elapsed}ms)`);
      assert.equal(pidAlive(payload.record), false,
        'owned sleeper must be reaped before fixture exit, not orphaned');
    } finally {
      if (pidAlive(payload.record)) process.kill(payload.record.pid, 'SIGKILL');
    }
  });

test('closeContextVerified reaps the owned pid when context close is injected stuck', async () => {
  const child = await sleeperIgnoringTerm();
  try {
    const record = await recordOf(child);
    const started = Date.now();
    const result = await closeContextVerified(
      {close: () => new Promise(() => {})},
      [record],
      {closeMs: 200, termMs: 300, killMs: 5_000, reapedMs: 5_000});
    const elapsed = Date.now() - started;
    assert.ok(elapsed < 15_000, `bounded teardown took ${elapsed}ms`);
    assert.equal(result.graceful.status, 'timeout');
    assert.equal(result.terminated, true);
    assert.equal(result.trackedClosed, true);
    assert.equal(result.ownership, 'unknown');
    assert.deepEqual(result.survivors, []);
    assert.equal(pidAlive(record), false, 'owned pid must be gone, not just raced past');
    await exited(child);
  } finally {
    await cleanupChild(child);
  }
});

test('closeContextVerified reports unknown after a root exits and leaves a live descendant', async () => {
  const root = spawn(process.execPath, ['-e', `
    const {spawn} = require('node:child_process');
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 5000)'], {stdio: 'ignore'});
    console.log(child.pid);
    process.stdin.resume();
  `], {stdio: ['pipe', 'pipe', 'ignore']});
  let childRecord;
  try {
    const pid = Number(await new Promise((resolve, reject) => {
      root.stdout.once('data', chunk => resolve(chunk.toString().trim()));
      root.once('error', reject);
    }));
    const record = await recordOf(root);
    childRecord = (await descendantPids([record])).find(child => child.pid === pid);
    assert.ok(childRecord, 'positive control: child belongs to the original root');
    root.kill('SIGTERM');
    await exited(root);
    assert.equal(pidAlive(record), false);
    assert.equal(pidAlive(childRecord), true, 'descendant survived its original parent');
    const result = await closeContextVerified(
      {close: async () => {}}, [record],
      {closeMs: 1_000, termMs: 100, killMs: 1_000, reapedMs: 1_000});
    assert.equal(result.graceful.status, 'fulfilled');
    assert.equal(pidAlive(childRecord), true, 'unknown teardown must not signal the orphan');
    assert.equal(result.ok, false);
    assert.equal(result.ownership, 'unknown');
  } finally {
    if (root.exitCode === null && root.signalCode === null) await cleanupChild(root);
    if (childRecord && pidAlive(childRecord)) process.kill(childRecord.pid, 'SIGKILL');
  }
});

async function assertLateDescendantRetainsScratch(t, detached) {
  const scratch = await mkdtemp(join(tmpdir(), 'webllm-omp-ownership-test-'));
  t.after(() => rm(scratch, {recursive: true, force: true}));
  const root = spawn(process.execPath, ['-e', `
    process.stdin.once('data', () => {
      const child = require('node:child_process').spawn(
        process.execPath, ['-e', 'setTimeout(() => {}, 5000)'],
        {detached: ${detached}, stdio: 'ignore'});
      console.log(child.pid);
    });
    setInterval(() => {}, 1000);
  `], {detached: true, stdio: ['pipe', 'pipe', 'ignore']});
  let late;
  try {
    await new Promise((resolve, reject) => {
      root.once('spawn', resolve);
      root.once('error', reject);
    });
    const record = await recordOf(root);
    let result;
    const {results} = await runBoundedSteps([
      {label: 'context close', timeoutMs: 3_000, run: async () => {
        result = await closeContextVerified({close: async () => {
          const reported = new Promise(resolve => root.stdout.once('data', resolve));
          root.stdin.write('spawn');
          const pid = Number((await reported).toString().trim());
          late = (await descendantPids([record])).find(child => child.pid === pid);
          assert.ok(late, 'late process is an owned descendant before the root exits');
          root.kill('SIGTERM');
          await exited(root);
        }}, [record], {closeMs: 2_000, reapedMs: 200});
        if (!result.ok) throw new Error('browser context not verified closed');
      }},
      {label: 'scratch removal', timeoutMs: 1_000, requiresOk: ['context close'],
        run: () => rm(scratch, {recursive: true, force: true})},
    ]);
    assert.equal(result.graceful.status, 'fulfilled', result.graceful.error?.stack);
    assert.equal(pidAlive(late), true, 'late descendant outlived the root undisturbed');
    if (detached) {
      assert.throws(() => process.kill(-root.pid, 0), {code: 'ESRCH'},
        'original group is empty despite the surviving descendant');
      process.kill(-late.pid, 0); // The detached child leads its own group.
    }
    assert.equal(result.ownership, 'unknown');
    assert.equal(result.ok, false);
    assert.equal(result.trackedClosed, detached, 'a nonempty original group blocks tracked closure');
    assert.equal(results[1].status, 'skipped');
    assert.equal(existsSync(scratch), true);
  } finally {
    if (root.exitCode === null && root.signalCode === null) await cleanupChild(root);
    if (late && pidAlive(late)) process.kill(late.pid, 'SIGKILL');
  }
}

test('F9: same-group descendant spawned during close retains scratch',
  t => assertLateDescendantRetainsScratch(t, false));
test('F9: escaped-session descendant spawned during close retains scratch',
  t => assertLateDescendantRetainsScratch(t, true));

test('teardown cannot verify a launch without an owned root', async () => {
  const absent = await closeContextVerified(null);
  assert.equal(absent.ok, true);
  const attempted = await closeContextVerified(null, [], {launchAttempted: true});
  assert.equal(attempted.ok, false);
  assert.equal(attempted.ownership, 'unknown');
  const emergency = await reapOwnedBounded([]);
  assert.equal(emergency.recordedGone, false);
  assert.equal(emergency.ownership, 'unknown');
});

test('closeContextVerified tracks a live root that exits during graceful close', async () => {
  const child = await sleeperPlain();
  try {
    const record = await recordOf(child);
    const result = await closeContextVerified({close: async () => {
      child.kill('SIGTERM');
      await exited(child);
    }}, [record], {closeMs: 1_000, reapedMs: 200});
    assert.equal(result.trackedClosed, true);
    assert.equal(result.ownership, 'unknown');
    assert.equal(result.terminated, false);
    assert.equal(pidAlive(record), false, 'root gone after graceful close');
  } finally {
    if (child.exitCode === null && child.signalCode === null) await cleanupChild(child);
  }
});

test('runBoundedSteps continues past stuck and failing steps', async () => {
  const ran = [];
  const {results, failures} = await runBoundedSteps([
    {label: 'stuck', timeoutMs: 120, graceMs: 150, run: () => new Promise(() => {})},
    {label: 'failing', timeoutMs: 1_000, run: async () => { throw new Error('step-boom'); }},
    {label: 'later', timeoutMs: 1_000, run: async () => { ran.push('later'); }},
  ]);
  assert.deepEqual(ran, ['later'], 'later step must run after stuck/failing steps');
  assert.deepEqual(results.map(r => `${r.label}:${r.status}`),
    ['stuck:timeout', 'failing:rejected', 'later:fulfilled']);
  assert.deepEqual(failures.map(f => f.label), ['stuck', 'failing']);
  assert.equal(results[0].abandoned, true,
    'never-settling step is abandoned only after its grace window');
});

test('F2: a slow step late side effect completes before any later step runs', async () => {
  let slowDone = false;
  let observedByNext = null;
  const started = Date.now();
  const {results, failures} = await runBoundedSteps([
    {label: 'slow', timeoutMs: 120, graceMs: 3_000, run: async () => {
      await sleep(600);
      slowDone = true;
    }},
    {label: 'next', timeoutMs: 1_000, run: async () => { observedByNext = slowDone; }},
  ]);
  const elapsed = Date.now() - started;
  assert.equal(slowDone, true, 'positive control: slow step eventually completed');
  assert.equal(observedByNext, true,
    'next step must not run while the timed-out step is still working');
  assert.ok(elapsed >= 550, `grace wait must cover the late completion (${elapsed}ms)`);
  assert.deepEqual(results.map(r => `${r.label}:${r.status}`),
    ['slow:timeout', 'next:fulfilled']);
  assert.equal(results[0].lateSettled, true);
  assert.deepEqual(failures.map(f => f.label), ['slow']);
});

test('F2: dependent step is skipped when its prerequisite was abandoned', async () => {
  const ran = [];
  const {results, failures} = await runBoundedSteps([
    {label: 'browser', timeoutMs: 120, graceMs: 150, run: () => new Promise(() => {})},
    {label: 'profile-rm', timeoutMs: 1_000, requiresOk: ['browser'],
      run: async () => { ran.push('profile-rm'); }},
    {label: 'independent', timeoutMs: 1_000, run: async () => { ran.push('independent'); }},
  ]);
  assert.deepEqual(ran, ['independent'],
    'dependent step must not run; independent cleanup still runs');
  assert.deepEqual(results.map(r => `${r.label}:${r.status}`),
    ['browser:timeout', 'profile-rm:skipped', 'independent:fulfilled']);
  assert.deepEqual(failures.map(f => f.label), ['browser', 'profile-rm']);
});

async function runExitScript(t, source) {
  const dir = await mkdtemp(join(tmpdir(), 'webllm-exit-test-'));
  const file = join(dir, 'script.mjs');
  await writeFile(file, source);
  const child = spawn(process.execPath, [file], {stdio: ['ignore', 'pipe', 'pipe']});
  let stdout = '';
  child.stdout.on('data', chunk => { stdout += chunk; });
  const started = Date.now();
  let raceTimer;
  try {
    const code = await Promise.race([
      new Promise(resolve => child.once('exit', resolve)),
      new Promise(resolve => {
        raceTimer = setTimeout(() => resolve('still-running'), 15_000);
        raceTimer.unref();
      }),
    ]);
    clearTimeout(raceTimer);
    return {code, stdout, elapsed: Date.now() - started, child};
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGKILL');
    await rm(dir, {recursive: true, force: true});
  }
}

test('F2: subprocess with held-open server exits bounded via armBoundedExit (no force-exit flag)',
  {timeout: 30_000}, async () => {
    const source = `
import {createServer} from 'node:http';
import {armBoundedExit, runBoundedSteps} from ${JSON.stringify(HELPER_URL)};
const server = createServer(() => {});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const events = [];
const {results} = await runBoundedSteps([
  {label: 'never', timeoutMs: 120, graceMs: 150, run: () => new Promise(() => {})},
  {label: 'dependent', timeoutMs: 1_000, requiresOk: ['never'],
    run: async () => { events.push('dependent-ran'); }},
  {label: 'independent', timeoutMs: 1_000, run: async () => { events.push('independent-ran'); }},
]);
process.stdout.write(JSON.stringify({events, results}) + '\\n');
armBoundedExit(1, 600);
`;
    const {code, stdout, elapsed} = await runExitScript(null, source);
    assert.equal(code, 1, `subprocess must exit 1 at its bound, stdout: ${stdout}`);
    assert.ok(elapsed < 10_000, `held-open server must not hang exit (${elapsed}ms)`);
    const payload = JSON.parse(stdout.trim().split('\n').at(-1));
    assert.deepEqual(payload.events, ['independent-ran']);
    assert.deepEqual(payload.results.map(r => `${r.label}:${r.status}`),
      ['never:timeout', 'dependent:skipped', 'independent:fulfilled']);
    assert.equal(payload.results[0].abandoned, true);
  });

test('F2: natural exit wins over a long armBoundedExit grace', {timeout: 30_000}, async () => {
    const source = `
import {armBoundedExit} from ${JSON.stringify(HELPER_URL)};
process.stdout.write('done\\n');
armBoundedExit(0, 60_000);
`;
    const {code, stdout, elapsed} = await runExitScript(null, source);
    assert.equal(code, 0);
    assert.equal(stdout.trim(), 'done');
    assert.ok(elapsed < 5_000, `unref timer must not delay natural exit (${elapsed}ms)`);
  });

test('snapshotChildPids and descendantPids find a spawned child tree', async () => {
  const child = spawn(process.execPath, ['-e',
    `const {spawn} = require('node:child_process');
     const g = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], {stdio: 'ignore'});
     console.log(g.pid);
     setInterval(() => {}, 1000);`],
    {stdio: ['ignore', 'pipe', 'ignore']});
  let grandchildPid = null;
  try {
    grandchildPid = Number(await new Promise((resolve, reject) => {
      child.stdout.once('data', chunk => resolve(chunk.toString().trim()));
      child.once('error', reject);
    }));
    assert.ok(Number.isInteger(child.pid) && child.pid > 0);
    assert.ok(Number.isInteger(grandchildPid) && grandchildPid > 0,
      'positive control: grandchild pid reported');
    const direct = await snapshotChildPids();
    const childRecord = direct.find(r => r.pid === child.pid);
    assert.ok(childRecord,
      `direct children ${JSON.stringify(direct.map(r => r.pid))} must include ${child.pid}`);
    assert.match(childRecord.starttime, /^\d+$/,
      'snapshot records carry /proc starttime identity');
    const descendants = await descendantPids([childRecord]);
    assert.ok(descendants.some(r => r.pid === grandchildPid),
      `descendants ${JSON.stringify(descendants.map(r => r.pid))} must include grandchild ${grandchildPid}`);
    assert.equal(pidAlive(descendants.find(r => r.pid === grandchildPid)), true);
  } finally {
    for (const pid of [grandchildPid, child.pid]) {
      if (pid) { try { process.kill(pid, 'SIGKILL'); } catch {} }
    }
    await Promise.race([exited(child), sleep(2_000)]);
  }
});

// Real-browser layer: SIGSTOP makes the owned Chromium process itself
// unresponsive, so page.evaluate and context.close genuinely never
// resolve through Playwright. Recovery must kill and reap that pid.
async function chromiumExecutable(t) {
  if (process.env.CHROMIUM_PATH && existsSync(process.env.CHROMIUM_PATH)) {
    return process.env.CHROMIUM_PATH;
  }
  try {
    const {chromium} = await import('playwright-core');
    const bundled = chromium.executablePath();
    if (existsSync(bundled)) return bundled;
  } catch {}
  if (existsSync('/usr/bin/chromium')) return '/usr/bin/chromium';
  t.skip('no chromium executable available for the real-browser layer');
  return null;
}

test('real chromium: SIGSTOP-stuck close and diagnostic are bounded and the pid is reaped',
  {timeout: 60_000}, async t => {
    const executablePath = await chromiumExecutable(t);
    if (!executablePath) return;
    const {chromium} = await import('playwright-core');
    const scratch = await mkdtemp(join(tmpdir(), 'webllm-omp-bounded-test-'));
    const before = await snapshotChildPids();
    let context, roots = [], descendants = [];
    try {
      context = await chromium.launchPersistentContext(join(scratch, 'profile'), {
        executablePath, chromiumSandbox: false,
      });
      const beforePids = before.map(r => r.pid);
      roots = (await snapshotChildPids()).filter(r => !beforePids.includes(r.pid));
      assert.equal(roots.length, 1, 'positive control: exactly one owned browser root');
      const root = roots[0];
      assert.equal(pidAlive(root), true, 'positive control: browser root alive');
      descendants = await descendantPids(roots);
      assert.ok(descendants.length > 0, 'positive control: browser descendants recorded');

      const page = context.pages()[0] ?? await context.newPage();
      await page.goto('data:text/html,<h1>bounded</h1>');

      process.kill(root.pid, 'SIGSTOP');
      const diagnostic = await settleBound(() => page.evaluate(() => 42), 300);
      assert.equal(diagnostic.status, 'timeout',
        'diagnostic against a stopped browser must time out, not hang');

      const result = await closeContextVerified(context, roots, {
        closeMs: 300, termMs: 300, killMs: 10_000, reapedMs: 10_000,
      });
      context = undefined; // close was attempted by the verified path
      assert.equal(result.graceful.status, 'timeout');
      assert.equal(result.terminated, true);
      assert.equal(result.trackedClosed, true);
      assert.equal(result.ownership, 'unknown');
      assert.deepEqual(result.survivors, []);
      assert.equal(pidAlive(root), false, 'browser root must be reaped (ESRCH)');
      assert.deepEqual(descendants.filter(pidAlive), [],
        'recorded browser descendants must all be gone');
    } finally {
      if (context) await settleBound(() => context.close(), 3_000);
      for (const record of [...roots, ...descendants]) {
        if (pidAlive(record)) process.kill(record.pid, 'SIGKILL');
      }
      await sleep(100);
      await rm(scratch, {recursive: true, force: true});
    }
  });

test('real chromium: graceful close leaves no owned pid behind',
  {timeout: 60_000}, async t => {
    const executablePath = await chromiumExecutable(t);
    if (!executablePath) return;
    const {chromium} = await import('playwright-core');
    const scratch = await mkdtemp(join(tmpdir(), 'webllm-omp-bounded-test-'));
    const before = await snapshotChildPids();
    let context, roots = [];
    try {
      context = await chromium.launchPersistentContext(join(scratch, 'profile'), {
        executablePath, chromiumSandbox: false,
      });
      roots = (await snapshotChildPids())
        .filter(r => !before.map(b => b.pid).includes(r.pid));
      assert.equal(roots.length, 1, 'positive control: exactly one owned browser root');
      assert.equal(pidAlive(roots[0]), true);
      const page = context.pages()[0] ?? await context.newPage();
      await page.goto('data:text/html,<h1>normal</h1>');
      const result = await closeContextVerified(context, roots, {
        closeMs: 10_000, termMs: 300, killMs: 3_000, reapedMs: 5_000,
      });
      context = undefined;
      assert.equal(result.graceful.status, 'fulfilled');
      assert.equal(result.terminated, false);
      assert.equal(result.trackedClosed, true);
      assert.equal(result.ownership, 'unknown');
      assert.equal(pidAlive(roots[0]), false, 'browser root gone after graceful close');
    } finally {
      if (context) await settleBound(() => context.close(), 3_000);
      for (const record of roots) if (pidAlive(record)) process.kill(record.pid, 'SIGKILL');
      await sleep(100);
      await rm(scratch, {recursive: true, force: true});
    }
  });

test('downloaded GGUF survives only through its server handle, supplied GGUF persists', async t => {
  const {openProbeModel} = await import(HELPER_URL);
  const scratch = await mkdtemp(join(tmpdir(), 'probe-model-test-'));
  t.after(() => rm(scratch, {recursive: true, force: true}));
  for (const downloaded of [false, true]) {
    const path = join(scratch, downloaded ? 'pinned-k2.gguf' : 'owned.gguf');
    await writeFile(path, 'gguf');
    const file = await openProbeModel(path, downloaded);
    try {
      assert.equal(existsSync(path), !downloaded);
      assert.equal(await file.readFile('utf8'), 'gguf');
    } finally {
      await file.close();
    }
    assert.equal(existsSync(path), !downloaded);
  }
});
