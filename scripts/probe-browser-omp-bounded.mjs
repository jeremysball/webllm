// Bounded settling and verified teardown for probe-browser-omp.mjs.
//
// Every await in the probe's close/diagnostic/teardown path goes through
// settleBound: a promise that never resolves (a Playwright Page.close
// whose CDP call is never answered, an evaluate against a stuck page, a
// server stop that never completes) must degrade to an explicit timeout
// result, never hang the probe, and never surface later as an unhandled
// rejection from the abandoned promise.
//
// Teardown goes further than racing: when a graceful close does not
// complete, the exact browser process tree this probe spawned is
// terminated and awaited until those processes no longer exist (ESRCH,
// i.e. reaped), so a timed-out close cannot leak an owned browser.
//
// Owned processes are identified by {pid, starttime} records, starttime
// being /proc/<pid>/stat field 22 captured when the pid was discovered.
// Identity is revalidated immediately before every signal and before
// enumerating a root's descendants: a pid whose current starttime
// differs (or which is gone) is no longer the owned process — it is
// never signalled and counts as gone for ownership. The check fails
// closed: a record without a starttime, or whose identity cannot be
// read back, is not owned. Bare integer pids are not accepted anywhere;
// callers pass records from snapshotChildPids/descendantPids.
import {readFileSync} from 'node:fs';
import {readdir, readFile} from 'node:fs/promises';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
// Node timers overflow past 2^31-1 ms and fire immediately; reject such
// timeouts instead of silently settling at once.
const MAX_TIMEOUT_MS = 2_147_483_647;

function assertTimeoutMs(timeoutMs) {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > MAX_TIMEOUT_MS) {
    throw new TypeError(
      `timeoutMs must be a positive number <= ${MAX_TIMEOUT_MS}, got ${timeoutMs}`);
  }
}

// Settle `work` (a promise or a factory returning one) within timeoutMs.
// Handlers are attached immediately, so a promise that rejects after the
// timeout is sunk here instead of becoming an unhandled rejection.
export async function settleBound(work, timeoutMs) {
  assertTimeoutMs(timeoutMs);
  let promise;
  try {
    promise = Promise.resolve(typeof work === 'function' ? work() : work);
  } catch (error) {
    return {status: 'rejected', error};
  }
  const tracked = promise.then(
    value => ({status: 'fulfilled', value}),
    error => ({status: 'rejected', error}),
  );
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve({status: 'timeout'}), timeoutMs);
  });
  try {
    return await Promise.race([tracked, timeout]);
  } finally {
    clearTimeout(timer);
  }
}

export async function closePageBounded(page, timeoutMs) {
  if (!page) return {status: 'absent', closed: false};
  const result = await settleBound(() => page.close(), timeoutMs);
  return {...result, closed: result.status === 'fulfilled'};
}

// --- Owned-pid identity -------------------------------------------------

// /proc/<pid>/stat: after the parenthesised comm, fields resume at
// field 3 (state), so ppid (field 4) is rest[1] and starttime
// (field 22) is rest[19].
function parseProcStat(stat) {
  const close = stat.lastIndexOf(')');
  const rest = stat.slice(close + 2).split(' ');
  return {
    state: rest[0], ppid: Number(rest[1]), group: Number(rest[2]),
    session: Number(rest[3]), starttime: rest[19],
  };
}

export function ownedPidRecord(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return null;
  try {
    const {starttime} = parseProcStat(readFileSync(`/proc/${pid}/stat`, 'utf8'));
    return {pid, starttime};
  } catch {
    return null;
  }
}

function normalizeRecord(record) {
  if (!record || typeof record !== 'object') return null;
  const {pid, starttime} = record;
  if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) return null;
  if (starttime == null) return null;
  return {pid, starttime: String(starttime)};
}

function dedupeRecords(records) {
  const byIdentity = new Map();
  for (const record of records) {
    if (record) byIdentity.set(`${record.pid}:${record.starttime}`, record);
  }
  return [...byIdentity.values()];
}

function normalizeRecords(records = []) {
  return dedupeRecords(records.map(normalizeRecord).filter(Boolean));
}

export function pidAlive(record) {
  if (!record || typeof record !== 'object') return false;
  const {pid, starttime} = record;
  if (!Number.isInteger(pid) || pid <= 0 || starttime == null) return false;
  return pidStatus(record) === 'alive';
}

function pidStatus({pid, starttime}) {
  const current = ownedPidRecord(pid)?.starttime;
  if (current != null) return current === String(starttime) ? 'alive' : 'gone';
  // A missing stat alone is not proof of exit (e.g. /proc unavailable).
  try {
    process.kill(pid, 0);
  } catch (error) {
    if (error.code === 'ESRCH') return 'gone';
  }
  return 'unknown';
}

async function procTable() {
  let names;
  try {
    names = await readdir('/proc');
  } catch {
    return [];
  }
  const rows = await Promise.all(names.filter(name => /^\d+$/.test(name)).map(async name => {
    try {
      const stat = await readFile(`/proc/${name}/stat`, 'utf8');
      const row = parseProcStat(stat);
      return row.starttime == null ? null : {pid: Number(name), ...row};
    } catch {
      return null;
    }
  }));
  return rows.filter(Boolean);
}

// Direct child records of this process. On the Linux hosts the probe
// runs on (CI and the smoke machines) this is exactly the Chromium
// process tree root Playwright spawned. Empty where /proc is
// unavailable.
export async function snapshotChildPids() {
  const table = await procTable();
  return table
    .filter(({ppid}) => ppid === process.pid)
    .map(({pid, starttime}) => ({pid, starttime}))
    .sort((a, b) => a.pid - b.pid);
}

export async function descendantPids(roots) {
  return (await snapshotTree(normalizeRecords(roots ?? []))).descendants;
}

async function snapshotTree(roots) {
  if (!roots.length) return {groups: [], descendants: []};
  const table = await procTable();
  const byPid = new Map(table.map(row => [row.pid, row]));
  // Validate each root's identity against its current /proc row before
  // walking: a stale root (pid reused since discovery) owns nothing
  // under that number now, including its current children.
  const liveRoots = roots.filter(({pid, starttime}) => {
    const row = byPid.get(pid);
    if (row?.starttime !== starttime || row.state === 'Z') return false;
    // Recheck after the async snapshot so an exit/reuse during collection
    // cannot turn another process's children into targets.
    return pidAlive({pid, starttime});
  });
  const children = new Map();
  for (const row of table) {
    if (!children.has(row.ppid)) children.set(row.ppid, []);
    children.get(row.ppid).push(row);
  }
  const found = new Map();
  const walk = parent => {
    for (const child of children.get(parent) ?? []) {
      if (BigInt(child.starttime) >= BigInt(byPid.get(parent).starttime) &&
          !found.has(child.pid)) {
        found.set(child.pid, {pid: child.pid, starttime: child.starttime});
        walk(child.pid);
      }
    }
  };
  for (const {pid} of liveRoots) walk(pid);
  return {
    groups: liveRoots.filter(({pid}) => {
      const row = byPid.get(pid);
      return row.group === pid && row.session === pid && row.ppid === process.pid;
    }).map(({pid}) => pid),
    descendants: [...found.values()].sort((a, b) => a.pid - b.pid),
  };
}

export async function waitForPidsGone(records, timeoutMs, pollMs = 25) {
  assertTimeoutMs(timeoutMs);
  const unique = normalizeRecords(records);
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const survivors = unique.filter(record => pidStatus(record) !== 'gone');
    if (survivors.length === 0) {
      return {gone: unique, survivors: []};
    }
    if (Date.now() >= deadline) {
      const pending = new Set(survivors);
      return {gone: unique.filter(record => !pending.has(record)), survivors};
    }
    await sleep(Math.min(pollMs, Math.max(1, deadline - Date.now())));
  }
}

function signalAll(records, signal) {
  for (const record of records) {
    if (!record || typeof record !== 'object') continue;
    const {pid, starttime} = record;
    if (!Number.isInteger(pid) || pid <= 1 || pid === process.pid) continue;
    // Fail closed: signal only when the current /proc identity reads
    // back and matches the recorded starttime. Missing identity or a
    // mismatch means this number is not (or is unverifiably) the owned
    // process. Never signal it.
    if (starttime == null) continue;
    const current = ownedPidRecord(pid)?.starttime;
    if (current == null || current !== String(starttime)) continue;
    try {
      process.kill(pid, signal);
    } catch {}
  }
}

// Terminate exactly the given owned roots and their snapshot
// descendants: SIGTERM to the roots, bounded wait, SIGKILL to survivors
// from the recorded target set, bounded wait. Identity is revalidated
// before every signal. `gone` means the owned process no longer exists
// (ESRCH, or a starttime mismatch proving non-ownership): killed and
// reaped, not merely signalled.
export async function terminateOwnedPids(roots, {termMs = 5_000, killMs = 10_000, extraTargets = []} = {}) {
  const rootRecords = normalizeRecords(roots);
  let targets = dedupeRecords([
    ...rootRecords,
    ...normalizeRecords(extraTargets),
    ...await descendantPids(rootRecords),
  ]);
  if (targets.length === 0) return {targets: [], gone: [], survivors: []};

  signalAll(rootRecords, 'SIGTERM');
  let {survivors} = await waitForPidsGone(targets, termMs);
  if (survivors.length > 0) {
    const refreshed = dedupeRecords([...targets, ...await descendantPids(rootRecords)]);
    signalAll(refreshed.filter(pidAlive), 'SIGKILL');
    survivors = (await waitForPidsGone(refreshed, killMs)).survivors;
    if (survivors.length > 0) {
      signalAll(survivors, 'SIGKILL');
      survivors = (await waitForPidsGone(survivors, killMs)).survivors;
    }
    targets = refreshed;
  }
  return {
    targets,
    gone: targets.filter(record => pidStatus(record) === 'gone'),
    survivors: targets.filter(record => pidStatus(record) !== 'gone'),
  };
}

// Playwright launches Chromium in a dedicated Linux group and session.
// Signal 0 sends no signal: ESRCH is a kernel check that the group is
// empty, including children reparented after the teardown snapshot.
function groupGone(group) {
  try {
    process.kill(-group, 0);
  } catch (error) {
    return error.code === 'ESRCH';
  }
  return false;
}

// Close a browser context with proof of reaping. Graceful close is
// tried first; pids still alive afterwards (or a close that timed out /
// rejected) are terminated by exact owned record and awaited to ESRCH.
// An absent context (launch never completed) still terminates any
// supplied owned pids — a partially launched browser is owned.
// Without a dedicated group identified before close and checked after
// teardown, an unobserved reparented child makes ownership unknown.
export async function closeContextVerified(context, ownedPids = [],
  {closeMs = 15_000, termMs = 5_000, killMs = 10_000, reapedMs = 10_000,
   extraTargets = [], launchAttempted = Boolean(context) || ownedPids.length > 0} = {}) {
  const roots = normalizeRecords(ownedPids);
  const {groups, descendants} = await snapshotTree(roots);
  const ownershipAfterClose = () =>
    (roots.length > 0 && groups.length === roots.length &&
      ownedPids.every(normalizeRecord) && groups.every(groupGone)) ||
    (!launchAttempted && !context && ownedPids.length === 0 && extraTargets.length === 0)
      ? 'verified' : 'unknown';
  const knownPids = dedupeRecords([...roots, ...normalizeRecords(extraTargets), ...descendants]);
  if (!context) {
    if (knownPids.length === 0) {
      const ownership = ownershipAfterClose();
      return {ok: ownership === 'verified', ownership, absent: true,
        graceful: {status: 'absent'}, terminated: false, survivors: [], knownPids};
    }
    const {survivors} = await terminateOwnedPids(roots,
      {termMs, killMs, extraTargets: knownPids});
    const ownership = ownershipAfterClose();
    return {ok: ownership === 'verified' && survivors.length === 0, ownership,
      absent: true, graceful: {status: 'absent'},
      terminated: true, survivors, knownPids};
  }
  const graceful = await settleBound(() => context.close(), closeMs);
  let terminated = false;
  let survivors = [];
  if (graceful.status === 'fulfilled') {
    if (knownPids.length > 0) {
      survivors = (await waitForPidsGone(knownPids, reapedMs)).survivors;
      if (survivors.length > 0) {
        terminated = true;
        survivors = (await terminateOwnedPids(roots,
          {termMs, killMs, extraTargets: knownPids})).survivors;
      }
    }
  } else if (knownPids.length > 0) {
    terminated = true;
    survivors = (await terminateOwnedPids(roots,
      {termMs, killMs, extraTargets: knownPids})).survivors;
  }
  const ownership = ownershipAfterClose();
  const ok = ownership === 'verified' && survivors.length === 0 &&
    (graceful.status === 'fulfilled' || terminated);
  return {ok, ownership, graceful, terminated, survivors, knownPids};
}

function trackedWork(run) {
  let promise;
  try {
    promise = Promise.resolve(run());
  } catch (error) {
    promise = Promise.reject(error);
  }
  return promise.then(
    value => ({status: 'fulfilled', value}),
    error => ({status: 'rejected', error}),
  );
}

// Bounded emergency reap of an owned tree after a teardown step did
// not complete: terminate the recorded roots (identity-revalidated by
// terminateOwnedPids) within an outer budget. Never awaits any stuck
// step's own work. `reaped` is true only when every owned record is
// verified gone within the budget.
export async function reapOwnedBounded(roots,
  {termMs = 5_000, killMs = 10_000, budgetMs = 45_000, extraTargets = []} = {}) {
  const settled = await settleBound(async () => {
    const records = normalizeRecords(roots);
    const {groups, descendants} = await snapshotTree(records);
    const result = await terminateOwnedPids(records, {
      termMs, killMs, extraTargets: [...extraTargets, ...descendants],
    });
    return {
      verified: records.length > 0 && groups.length === records.length &&
        roots.every(normalizeRecord) && groups.every(groupGone),
      ...result,
    };
  }, budgetMs);
  const survivors = settled.status === 'fulfilled' ? settled.value.survivors : [];
  return {
    status: settled.status,
    reaped: settled.status === 'fulfilled' && settled.value.verified && survivors.length === 0,
    ownership: settled.status === 'fulfilled' && settled.value.verified ? 'verified' : 'unknown',
    survivors,
    targets: settled.status === 'fulfilled' ? settled.value.targets : [],
  };
}

// Run teardown steps sequentially, each bounded, continuing past any
// step that times out or rejects so later cleanup always runs. A
// timed-out step is not simply abandoned: we wait up to its graceMs
// for it to actually settle before any later step starts, so a slow
// step's late side effects cannot overlap later steps (`lateSettled`).
// If it still has not settled after grace it is `abandoned` (and
// recorded as a failure); a step declaring requiresOk is then skipped
// rather than run against unfinished prerequisite work — e.g. profile
// removal must never race a browser that is not verified dead.
export async function runBoundedSteps(steps) {
  // Validate every budget before any step starts work, so an invalid
  // late budget cannot leave earlier steps running in the background.
  for (const step of steps) {
    assertTimeoutMs(step.timeoutMs ?? 15_000);
    const graceMs = step.graceMs ?? 5_000;
    if (graceMs !== 0) assertTimeoutMs(graceMs);
  }
  const results = [];
  const failures = [];
  const byLabel = new Map();
  for (const step of steps) {
    const unmet = (step.requiresOk ?? [])
      .filter(label => byLabel.get(label)?.status !== 'fulfilled');
    if (unmet.length > 0) {
      const record = {label: step.label, status: 'skipped', requiresOk: unmet};
      record.error = new Error(
        `step ${step.label} skipped: prerequisite not ok: ${unmet.join(', ')}`);
      results.push(record);
      failures.push(record);
      byLabel.set(step.label, record);
      step.onSettled?.(record);
      continue;
    }
    const tracked = trackedWork(step.run);
    const settled = await settleBound(tracked, step.timeoutMs ?? 15_000);
    // trackedWork never rejects: its fulfilled value is the step's own
    // settlement record. Unwrap it; only settleBound's timeout is raw.
    const result = settled.status === 'fulfilled' ? settled.value : settled;
    const record = {label: step.label, status: result.status};
    if (result.status === 'rejected') record.error = result.error;
    if (result.status === 'timeout') {
      const graceMs = step.graceMs ?? 5_000;
      const late = graceMs > 0 ? await settleBound(tracked, graceMs) : {status: 'timeout'};
      if (late.status === 'timeout') {
        record.abandoned = true;
      } else {
        record.lateSettled = true;
        // settleBound(tracked) fulfils with the step's own settlement.
        if (late.value?.status === 'rejected') record.error = late.value.error;
      }
    }
    results.push(record);
    byLabel.set(step.label, record);
    step.onSettled?.(record);
    if (result.status !== 'fulfilled') failures.push(record);
  }
  return {results, failures};
}

// Arm a one-shot forced exit after graceMs. The timer is unref'd, so a
// process whose event loop drains first still exits naturally with its
// own code; the timer only bounds the case where abandoned work (a
// held-open handle, a stuck pipe) would otherwise keep the process
// alive past its declared teardown bounds. Arm this only after owned
// children have been killed/reaped — forced exit is an exit bound,
// never a substitute for reaping.
export function armBoundedExit(code, graceMs = 5_000) {
  assertTimeoutMs(graceMs);
  const timer = setTimeout(() => process.exit(code), graceMs);
  timer.unref();
  return timer;
}
