import {readFileSync} from 'node:fs';
import {resolve} from 'node:path';

const [dir, ...extra] = process.argv.slice(2);
if (!dir || extra.length) {
  console.error('Usage: node scripts/summarize-v86-guest-profile.mjs PROFILE_DIR');
  process.exit(2);
}
const text = readFileSync(resolve(dir, 'omp-guest-profile.txt'), 'utf8');
const timeline = JSON.parse(readFileSync(resolve(dir, 'omp-guest-timeline.json'), 'utf8'));
const event = name => {
  const match = timeline.find(row => row.event === name);
  if (!match) throw new Error(`Missing timeline event: ${name}`);
  return match;
};
const anchor = event('guestClock');
const exportAnchor = event('profile export began');
const guestAtExport = Number(/^=== CLOCK ===\n(\d+)/.exec(text)?.[1]);
const rate = (guestAtExport - anchor.guestUptimeMs) / (exportAnchor.startMs - anchor.startMs);
const ticks = Number(/clockTicksPerSecond,(\d+)/.exec(text)?.[1]);
const pageBytes = Number(/pageBytes,(\d+)/.exec(text)?.[1]);
if (![rate, ticks, pageBytes].every(n => Number.isFinite(n) && n > 0)) throw new Error('Missing or invalid guest clock calibration');
const guestTime = ms => anchor.guestUptimeMs + (ms - anchor.startMs) * rate;
const processRows = [], threadRows = new Map(), jsEvents = [];
for (const line of text.split('\n')) {
  if (line === '=== DEBUG RESULT ===') break;
  const [kind, time, id, comm, state, user, sys, min, maj, threads, virtual, rss, vol, invol] = line.split(',');
  if (kind === 'jsRequest' || kind === 'jsDone') {
    jsEvents.push({event: kind, guestUptimeMs: +time, requestStatus: id === undefined ? undefined : +id});
  }
  if (kind !== 'thread' && kind !== 'process') continue;
  const row = {time: +time, id: +id, comm, state, user: +user, sys: +sys, min: +min, maj: +maj,
    threads: +threads, virtual: +virtual, rss: +rss, vol: +vol, invol: +invol};
  if (kind === 'process') processRows.push(row);
  else {
    if (!threadRows.has(row.id)) threadRows.set(row.id, []);
    threadRows.get(row.id).push(row);
  }
}
if (!processRows.length) throw new Error('No guest process counters found');

// Use only complete counter intervals inside each window. Short windows may have no usable delta.
function rollup(name, start, end, rows = processRows) {
  const lower = guestTime(start), upper = guestTime(end);
  const inside = rows.filter(row => row.time >= lower && row.time <= upper);
  const summary = {name, wallS: (end - start) / 1000, samples: inside.length};
  if (inside.length < 2) return summary;
  const a = inside[0], b = inside.at(-1);
  const switches = key => a[key] < 0 || b[key] < 0 ? null : b[key] - a[key];
  return {...summary, guestS: (b.time - a.time) / 1000, userS: (b.user - a.user) / ticks,
    systemS: (b.sys - a.sys) / ticks, minorFaults: b.min - a.min, majorFaults: b.maj - a.maj,
    voluntary: switches('vol'), involuntary: switches('invol'), rssMiB: b.rss * pageBytes / 2 ** 20,
    virtualMiB: b.virtual / 2 ** 20, threads: b.threads};
}

const command = event('omp command').startMs, ready = event('omp ready').startMs;
const prefix = event('omp typing prefix');
const keys = timeline.filter(row => row.event.startsWith('omp typed key '));
const typingEnd = keys.at(-1)?.endMs ?? prefix.endMs;
const phases = [], starts = new Map();
for (const row of timeline) {
  const match = /^startup:(.+):(start|done|fail)$/.exec(row.event);
  if (!match) continue;
  const [, name, state] = match;
  if (state === 'start') starts.set(name, row.startMs);
  else if (starts.has(name)) {
    const start = starts.get(name);
    starts.delete(name);
    if (row.startMs <= typingEnd) phases.push(rollup(name, start, row.startMs));
  }
}
const cpu = row => (row.userS ?? 0) + (row.systemS ?? 0);
const threads = Array.from(threadRows, ([id, rows]) => ({id, ...rollup(rows.at(-1).comm, command, typingEnd, rows)}));
threads.sort((a, b) => cpu(b) - cpu(a));
const jitWorkerCpuS = threads.filter(row => row.name === 'JITWorker').reduce((sum, row) => sum + cpu(row), 0);
console.log(JSON.stringify({clock: {rate, anchor, exportAnchor, guestAtExport}, jsEvents,
  startup: rollup('startup', command, ready),
  prefix: rollup('first prefix', prefix.startMs, prefix.endMs),
  typing: rollup('all input', prefix.startMs, typingEnd),
  keys: keys.map(key => rollup(key.event, key.startMs, key.endMs)),
  phases: phases.sort((a, b) => b.wallS - a.wallS), threads, jitWorkerCpuS}, null, 2));
