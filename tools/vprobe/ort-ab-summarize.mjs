// Summarize ORT A/B evidence into per-case verdicts and timing stats.
// Inputs in one evidence directory:
//   linux-<label>-r<N>.json          (probe-node.mjs outputs)
//   win-<label>-<backend>-r<N>.log   (runner.mjs logs; backend wasm|webnn)
//   win-<label>-wasm-timing.log      (optional separate timing launch)
// Frozen rules (COMPARISON-RULES.md) apply unchanged: exact-bit diffs
// are reported separately from numerical acceptance vs the f64
// reference; int4corrupt must fail vs reference with maxAbs > 0.05;
// a BLOCKED/unsupported arm is never a pass. Timing reports raw
// arrays, median, p95 (nearest-rank), and paired INT4-FP16 deltas.
//
// Usage: node tools/vprobe/ort-ab-summarize.mjs --evidence DIR
//          --out summary.json
import {readFile, readdir, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {isDeepStrictEqual} from 'node:util';
import {canTime, corruptControlOk, p95} from './ort-ab.mjs';
import {TAP_ORDER} from './matrix.mjs';
import {median} from './reference.mjs';

const args = process.argv.slice(2);
const opt = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const evidenceDir = opt('--evidence');
const out = opt('--out');
if (!evidenceDir || !out) {
  throw new Error('--evidence DIR --out FILE required');
}

const cases = new Map(); // key -> case record
const timing = new Map(); // label|rows -> timing record
const artifactLogs = [];
const unparsed = [];
const logicalKey = c => [c.version, c.backend, c.kind, c.variant, c.repeat].join('|');
const keyOf = c => `${logicalKey(c)}|${c.source ?? ''}`;
const evidence = new Map(); // logical case and record slot -> first row and affected cases

function recordEvidence(rec, slot, row) {
  const key = `${logicalKey(rec)}|${slot}`;
  let entry = evidence.get(key);
  if (!entry) {
    entry = {row, cases: new Set()};
    evidence.set(key, entry);
  }
  entry.cases.add(rec);
  if (!isDeepStrictEqual(entry.row, row)) entry.conflict = true;
}

function caseRecord(base) {
  const key = keyOf(base);
  if (!cases.has(key)) cases.set(key, {...base, taps: {}, blocked: []});
  return cases.get(key);
}

function tapVerdict(rec) {
  return {
    tap: rec.tap,
    exactDiff: rec.exactDiff, exact: rec.exact,
    serialVsRefPass: rec.sr?.pass, batchVsRefPass: rec.br?.pass,
    serialVsBatchPass: rec.sb?.pass,
    serialVsRefMaxAbs: rec.sr?.max, batchVsRefMaxAbs: rec.br?.max,
    serialVsBatchMaxAbs: rec.sb?.max,
    serialVsRefMae: rec.sr?.mae, batchVsRefMae: rec.br?.mae,
  };
}

for (const file of await readdir(evidenceDir)) {
  const path = join(evidenceDir, file);
  const linux = file.match(/^linux-(stable|dev)-r(\d+)\.json$/);
  if (linux) {
    const label = linux[1];
    const fileRepeat = +linux[2];
    const data = JSON.parse(await readFile(path, 'utf8'));
    for (const s of data.summaries) {
      // Fresh-process repeats are separate files with repeat=1 inside;
      // the filename repeat is the case identity for this A/B.
      const rec = caseRecord({
        version: label, backend: 'linux-wasm', kind: s.kind,
        variant: s.variant, repeat: fileRepeat,
        firstDivergentSerial: s.firstDivergentSerial,
        firstDivergentBatch: s.firstDivergentBatch,
        runtimeOrtVersion: data.env?.ort,
      });
      for (const t of s.taps) {
        rec.taps[t.tap] = {
          tap: t.tap, exactDiff: t.exactDiff, exact: t.exact,
          serialVsRefPass: t.serialVsRefPass,
          batchVsRefPass: t.batchVsRefPass,
          serialVsBatchPass: t.serialVsBatchPass,
          serialVsRefMaxAbs: t.serialVsRefMaxAbs,
          batchVsRefMaxAbs: t.batchVsRefMaxAbs,
          serialVsBatchMaxAbs: t.serialVsBatchMaxAbs,
        };
      }
    }
    continue;
  }
  const win = file.match(/^win-(stable|dev)-(wasm|webnn)-(.+)\.log$/);
  if (!win) continue;
  const [, label, backend] = win;
  const text = await readFile(path, 'utf8');
  const launchCases = new Set();
  const repeats = new Set();
  let host;
  const launchErrors = new Set();
  let starts = 0;
  function browserCase(row) {
    const rec = caseRecord({
      version: label, backend, kind: row.kind, variant: row.variant,
      repeat: row.repeat, source: file,
    });
    launchCases.add(rec);
    repeats.add(row.repeat);
    if (row.backend !== backend) launchErrors.add('record backend does not match log');
    return rec;
  }
  for (const line of text.split('\n')) {
    if (line.startsWith('START ')) ++starts;
    if (line.startsWith('ARTIFACTS ')) {
      try {
        artifactLogs.push({file, label, backend,
          ...JSON.parse(line.slice('ARTIFACTS '.length))});
      } catch { unparsed.push(`${file}: ARTIFACTS`); }
      continue;
    }
    if (!line.startsWith('TEST VPROBE_')) continue;
    const rest = line.slice('TEST '.length);
    const sp = rest.indexOf(' ');
    const kind = rest.slice(0, sp);
    let row;
    try {
      row = JSON.parse(rest.slice(sp + 1));
    } catch {
      unparsed.push(`${file}: ${kind} (unparseable, runner truncates at 750c)`);
      continue;
    }
    if (kind === 'VPROBE_HOST') {
      if (host && !isDeepStrictEqual(host, row)) launchErrors.add('conflicting host records');
      host ??= row;
      if (row.repeat !== undefined) repeats.add(row.repeat);
      if (row.backend !== undefined && row.backend !== backend) {
        launchErrors.add('host backend does not match log');
      }
      artifactLogs.push({file, label, backend, host: row});
    } else if (kind === 'VPROBE_TAP') {
      const rec = browserCase(row);
      recordEvidence(rec, `tap ${row.tap}`, row);
      rec.taps[row.tap] ??= tapVerdict(row);
    } else if (kind === 'VPROBE_SUMMARY') {
      const rec = browserCase(row);
      recordEvidence(rec, 'summary', row);
      rec.firstDivergentSerial = row.firstDivergentSerial;
      rec.firstDivergentBatch = row.firstDivergentBatch;
      rec.dispatchDelta = row.dispatchDelta;
      rec.dispatchCalls = row.dispatchCalls;
    } else if (kind === 'VPROBE_ARM_ERROR') {
      const rec = browserCase(row);
      rec.blocked.push(row.error);
    } else if (kind === "VPROBE_TIMING" && backend === "wasm") {
      const tkey = `${label}|${row.rows}`;
      if (!timing.has(tkey)) {
        timing.set(tkey, {version: label, rows: row.rows,
          threads: row.threads, warmups: row.warmups, pairs: row.pairs,
          fp16deqMs: row.fp16deqMs, int4Ms: row.int4Ms});
      }
    } else if (kind === 'VPROBE_DONE') {
      for (const b of row.blocked ?? []) {
        artifactLogs.push({file, label, backend, doneBlocked: b});
      }
    }
  }
  if (starts > 1 || repeats.size > 1) launchErrors.add('multiple launches or repeats in one log');
  for (const rec of launchCases) {
    rec.runtimeOrtVersion = host?.runtimeOrtVersion ?? host?.ort?.web;
    rec.userAgent = host?.ua;
    rec.versionOk = host?.versionOk;
    rec.blocked.push(...launchErrors);
  }
  if (text.includes('VPROBE_VERSION_MISMATCH')) {
    artifactLogs.push({file, label, backend,
      doneBlocked: 'VPROBE_VERSION_MISMATCH (see log)'});
  }
}

for (const {cases: affected, conflict} of evidence.values()) {
  if (conflict) {
    for (const rec of affected) rec.blocked.push('conflicting duplicate correctness evidence');
  }
}

// Final verdict per case under the frozen rules.
const verdicts = [];
for (const rec of cases.values()) {
  const taps = Object.values(rec.taps);
  const incomplete = TAP_ORDER.filter(tap => {
    const result = rec.taps[tap];
    return !result || !['serialVsRefPass', 'batchVsRefPass', 'serialVsBatchPass']
      .every(field => typeof result[field] === 'boolean');
  });
  if (incomplete.length) {
    rec.blocked.push(`incomplete tap evidence: ${incomplete.join(', ')}`);
  }
  const expectedFail = rec.kind === 'int4corrupt';
  let verdict;
  if (rec.blocked.length) {
    verdict = 'BLOCKED';
  } else if (taps.every(t => t.serialVsRefPass && t.batchVsRefPass)) {
    verdict = expectedFail ? 'INVALID (corrupt control passed)' : 'PASS';
  } else if (expectedFail) {
    const exceedsFrozenMinimum = (pass, maxAbs) =>
      pass === false && Number.isFinite(maxAbs) && maxAbs > 0.05;
    verdict = TAP_ORDER.some(tap => {
      const t = rec.taps[tap];
      return exceedsFrozenMinimum(t.serialVsRefPass, t.serialVsRefMaxAbs)
        || exceedsFrozenMinimum(t.batchVsRefPass, t.batchVsRefMaxAbs);
    }) ? 'EXPECTED-FAIL (corrupt control)' : 'INVALID (corrupt control signal insufficient)';
  } else {
    verdict = 'FAIL';
  }
  verdicts.push({...rec, verdict});
}
verdicts.sort((a, b) => keyOf(a).localeCompare(keyOf(b)));

const timingStats = [...timing.values()].filter(t => canTime(t.version, verdicts)).map(t => {
  const deltas = t.int4Ms.map((v, i) => v - t.fp16deqMs[i]);
  return {
    ...t,
    fp16deqMedian: median(t.fp16deqMs), fp16deqP95: p95(t.fp16deqMs),
    int4Median: median(t.int4Ms), int4P95: p95(t.int4Ms),
    pairedDeltasMs: deltas, pairedDeltaMedian: median(deltas),
    int4SlowerPairs: deltas.filter(d => d > 0).length,
  };
});

const summary = {
  evidenceDir,
  generatedFrom: (await readdir(evidenceDir)).sort(),
  unparsed,
  artifactLogs,
  cases: verdicts,
  timing: timingStats,
  corruptControlOk: corruptControlOk(verdicts),
};
await writeFile(out, JSON.stringify(summary, null, 1));

// Console table (also the STATUS.md source).
for (const c of verdicts) {
  const div = `divS=${c.firstDivergentSerial ?? '-'} divB=${c.firstDivergentBatch ?? '-'}`;
  const vpre = c.taps.v_pre;
  const exact = vpre ? ` v_preExactDiff=${vpre.exactDiff}` : '';
  console.log(`${c.version} ${c.backend} ${c.kind} ${c.variant} r${c.repeat}: ${c.verdict} ${div}${exact}${c.blocked.length ? ' blocked=' + c.blocked.join(';') : ''}`);
}
for (const t of timingStats) {
  console.log(`timing ${t.version} rows=${t.rows}: fp16deq median=${t.fp16deqMedian.toFixed(3)}ms p95=${t.fp16deqP95.toFixed(3)}ms | int4 median=${t.int4Median.toFixed(3)}ms p95=${t.int4P95.toFixed(3)}ms | deltas=[${t.pairedDeltasMs.map(d => d.toFixed(3)).join(', ')}] int4Slower=${t.int4SlowerPairs}/${t.pairs}`);
}
console.log(`corruptControlOk=${summary.corruptControlOk} unparsed=${unparsed.length}`);
