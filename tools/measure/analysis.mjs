// Paired benefit analysis for tabrun-measure/v1.
//
// Independent unit: the pair (one split + one control run, same session,
// workload, prompt and family). Tokens, decode steps and duplicated rows
// never add evidence. Uncertainty: percentile bootstrap resampling whole
// pairs, seeded, both statistics from the same resamples.
//
// Primary estimand (matches the brief): 1 - median(split e2e) /
// median(control e2e) per session/workload. The median of per-pair ratios
// is reported separately as pairedRatioReductionPct and never substitutes.

import {canonicalTimestampMs, PRACTICAL_RULE, WORKLOADS} from './contract.mjs';

export const PRIMARY_ESTIMAND = '1 - median(split e2e)/median(control e2e)';

// A session×workload group needs at least this many pairs before its
// bootstrap interval can pass: at n=1-2 a percentile bootstrap is
// degenerate by construction and carries no sampling uncertainty.
export const MIN_PAIRS_PER_GROUP = 5;

const SHA256 = /^[0-9a-f]{64}$/;

// Exact-duplicate independent-sample tuple: a fresh-ID copy of a run
// (same session/workload/prompt/arm with identical timings and start
// time) is not new evidence. Legitimate repeated prompts carry
// distinct measurements or times and never collide here.
function sampleTuple(run) {
  return [run.sessionId, run.workloadId, run.promptId, run.arm,
    run.e2eMs, run.p95ItlMs, run.startedAt].join('::');
}

function codedError(code, message) {
  const error = new Error(message);
  error.code = code;
  return error;
}

export function seededRandom(seed) {
  let state = (seed >>> 0) || 1;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Frozen balanced AB/BA assignment for one session × workload group:
// a seeded shuffle of ceil(n/2) 'AB' and floor(n/2) 'BA'. Collectors and
// validators both derive the expected sequence from this helper, and the
// chronological pair order must match it exactly. Convention: 'AB' means
// the split arm ran first (earlier startedAt), 'BA' the control first.
export function expectedOrderSequence(seed, count) {
  const sequence = [];
  for (let i = 0; i < count; i += 1) sequence.push(i % 2 === 0 ? 'AB' : 'BA');
  const random = seededRandom(seed);
  for (let i = sequence.length - 1; i > 0; i -= 1) {
    const j = Math.floor(random() * (i + 1));
    [sequence[i], sequence[j]] = [sequence[j], sequence[i]];
  }
  return sequence;
}

function validateRun(run) {
  if (run === null || typeof run !== 'object' || Array.isArray(run)) {
    throw codedError('invalid-run', 'run is not an object');
  }
  for (const field of ['runId', 'pairId', 'sessionId', 'partition', 'arm', 'family', 'promptId', 'workloadId', 'orderPattern']) {
    if (typeof run[field] !== 'string' || run[field] === '') {
      throw codedError('invalid-run', `run.${field} missing`);
    }
  }
  // Every run is bound to a resolvable raw record: a sha256 rawRef
  // (the validator verifies it against provenance files) and a unique
  // source-record identity from the collector.
  if (typeof run.rawRef !== 'string' || !SHA256.test(run.rawRef)) {
    throw codedError('invalid-run', 'run.rawRef must be a sha256 raw-record reference');
  }
  if (typeof run.sourceRecordId !== 'string' || run.sourceRecordId === '') {
    throw codedError('invalid-run', 'run.sourceRecordId missing');
  }
  if (!['split', 'control'].includes(run.arm)) {
    throw codedError('invalid-run', 'run.arm must be split or control');
  }
  if (!WORKLOADS.some((w) => w.id === run.workloadId)) {
    throw codedError('invalid-run', `unknown workload ${run.workloadId}`);
  }
  if (!Number.isFinite(run.e2eMs) || run.e2eMs <= 0) {
    throw codedError('invalid-run', 'run.e2eMs must be a positive finite number');
  }
  if (!Number.isFinite(run.p95ItlMs) || run.p95ItlMs < 0) {
    throw codedError('invalid-run', 'run.p95ItlMs must be a non-negative finite number');
  }
  if (run.arm === 'control' && run.p95ItlMs <= 0) {
    throw codedError('invalid-run', 'control p95ItlMs must be positive; a zero baseline makes the regression ratio undefined');
  }
  if (run.partition === 'confirmation') {
    if (run.synchronized !== true) {
      throw codedError('invalid-run', 'confirmation run is not synchronized');
    }
    if (run.phaseKind !== undefined && run.phaseKind !== 'warm') {
      throw codedError('invalid-run', 'confirmation run is not a warm run');
    }
  }
}

function groupPairs(runs) {
  if (!Array.isArray(runs)) throw codedError('invalid-run', 'runs must be an array');
  const seenRunIds = new Set();
  const seenSourceIds = new Set();
  const seenTuples = new Set();
  const byPair = new Map();
  for (const run of runs) {
    validateRun(run);
    if (seenRunIds.has(run.runId)) {
      throw codedError('duplicate-run', `duplicate runId ${run.runId}`);
    }
    seenRunIds.add(run.runId);
    if (seenSourceIds.has(run.sourceRecordId)) {
      throw codedError('duplicate-run', `duplicate sourceRecordId ${run.sourceRecordId}`);
    }
    seenSourceIds.add(run.sourceRecordId);
    const tuple = sampleTuple(run);
    if (seenTuples.has(tuple)) {
      throw codedError('duplicate-run', `exact duplicate sample tuple for run ${run.runId}`);
    }
    seenTuples.add(tuple);
    if (!byPair.has(run.pairId)) byPair.set(run.pairId, []);
    byPair.get(run.pairId).push(run);
  }
  const families = new Set(runs.filter((r) => rA(r)).map((r) => r.family));
  function rA(r) { return r.partition === 'confirmation'; }
  if (families.size > 1) {
    throw codedError('cross-family-pooling', 'GGUF and ONNX runs cannot pool into one causal comparison');
  }
  const pairs = [];
  for (const [pairId, pairRuns] of byPair) {
    const confirmation = pairRuns.filter((r) => r.partition === 'confirmation');
    if (confirmation.length === 0) continue;
    const splits = confirmation.filter((r) => r.arm === 'split');
    const controls = confirmation.filter((r) => r.arm === 'control');
    if (confirmation.length !== 2 || splits.length !== 1 || controls.length !== 1) {
      throw codedError('unpaired-run', `pair ${pairId} needs exactly one split and one control confirmation run`);
    }
    const [split, control] = [splits[0], controls[0]];
    if (split.family !== control.family) {
      throw codedError('cross-family-pooling', `pair ${pairId} mixes families`);
    }
    if (split.sessionId !== control.sessionId || split.workloadId !== control.workloadId
      || split.promptId !== control.promptId) {
      throw codedError('pair-incomplete', `pair ${pairId} arms disagree on session/workload/prompt`);
    }
    if (split.orderPattern !== control.orderPattern
      || (split.orderPattern !== 'AB' && split.orderPattern !== 'BA')) {
      throw codedError('invalid-run', `pair ${pairId} arms disagree on orderPattern`);
    }
    const splitMs = canonicalTimestampMs(split.startedAt);
    const controlMs = canonicalTimestampMs(control.startedAt);
    if (!Number.isFinite(splitMs) || !Number.isFinite(controlMs) || splitMs === controlMs
      || (split.orderPattern === 'AB' && splitMs > controlMs)
      || (split.orderPattern === 'BA' && controlMs > splitMs)) {
      throw codedError('invalid-run', `pair ${pairId} arm startedAt chronology disagrees with orderPattern`);
    }
    pairs.push({pairId, sessionId: split.sessionId, workloadId: split.workloadId,
      family: split.family, orderPattern: split.orderPattern, startedMs: Math.min(splitMs, controlMs),
      splitE2eMs: split.e2eMs, controlE2eMs: control.e2eMs,
      splitP95ItlMs: split.p95ItlMs, controlP95ItlMs: control.p95ItlMs,
      instability: split.instability === true || control.instability === true,
      memoryPressure: split.memoryPressure === true || control.memoryPressure === true});
  }
  return pairs;
}

function median(values) {
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[mid];
  const sum = sorted[mid - 1] + sorted[mid];
  return Number.isFinite(sum) ? sum / 2 : sorted[mid - 1] / 2 + sorted[mid] / 2;
}

function percentile(sortedValues, q) {
  if (sortedValues.length === 0) return null;
  const index = Math.min(sortedValues.length - 1, Math.max(0, Math.floor(q * sortedValues.length)));
  return sortedValues[index];
}

function round6(value) {
  if (!Number.isFinite(value)) throw codedError('invalid-run', 'non-finite paired statistic');
  return Number(value.toFixed(6));
}

// Interpret the parsed timings' canonical decimal strings exactly for decisions.
// A common scale cancels in ratios; BigInt also preserves even-sample midpoints.
function exactTimings(pairs) {
  const fields = ['splitE2eMs', 'controlE2eMs', 'splitP95ItlMs', 'controlP95ItlMs'];
  const decimals = pairs.map(pair => fields.map(field => {
    const [significand, exponent = 0] = String(pair[field]).split('e');
    const [whole, fraction = ''] = significand.split('.');
    return [BigInt(whole + fraction), Number(exponent) - fraction.length];
  }));
  let scale = Infinity;
  for (const row of decimals) for (const [, exponent] of row) scale = Math.min(scale, exponent);
  return decimals.map(row => row.map(([digits, exponent]) => digits * 10n ** BigInt(exponent - scale)));
}

const sign = n => n < 0n ? -1 : n > 0n ? 1 : 0;
const compareIntegers = (a, b) => sign(a - b);

function middleTwo(values, compare) {
  values.sort(compare);
  return [values[(values.length - 1) >> 1], values[values.length >> 1]];
}

function exactThresholdSides(sample, e2eLimit, p95Limit) {
  const [s1, s2] = middleTwo(sample.map(row => row[0]), compareIntegers);
  const [c1, c2] = middleTwo(sample.map(row => row[1]), compareIntegers);
  const [[, , a, b], [, , c, d]] = middleTwo(sample,
    (left, right) => sign(left[2] * right[3] - right[2] * left[3]));
  return [
    sign(e2eLimit * (c1 + c2) - 100n * (s1 + s2)),
    sign(100n * (a * d + c * b) - 2n * p95Limit * b * d),
  ];
}

function verdictFor(reductionSidesCI, p95SidesCI) {
  if (reductionSidesCI[0] >= 0 && p95SidesCI[1] <= 0) return 'pass';
  if (reductionSidesCI[1] < 0 || p95SidesCI[0] > 0) return 'fail';
  return 'inconclusive';
}

function sessionVerdict(pairs, random, bootstraps) {
  const n = pairs.length;
  const reasons = [];
  if (pairs.some((p) => p.instability)) reasons.push('instability');
  if (pairs.some((p) => p.memoryPressure)) reasons.push('memory-pressure');
  const medianControlE2eMs = median(pairs.map((p) => p.controlE2eMs));
  const medianSplitE2eMs = median(pairs.map((p) => p.splitE2eMs));
  const reductionOf = (split, control) => ((control - split) / control) * 100;
  const reductionPct = reductionOf(medianSplitE2eMs, medianControlE2eMs);
  const pairedRatioReductionPct = median(pairs.map((p) => 1 - p.splitE2eMs / p.controlE2eMs)) * 100;
  const p95ChangeOf = (p) => ((p.splitP95ItlMs - p.controlP95ItlMs) / p.controlP95ItlMs) * 100;
  const p95RegressionPct = median(pairs.map(p95ChangeOf));

  const reductionSamples = [];
  const pairedSamples = [];
  const p95Samples = [];
  const exact = exactTimings(pairs);
  const e2eLimit = 100n - BigInt(PRACTICAL_RULE.minReductionPct);
  const p95Limit = 100n + BigInt(PRACTICAL_RULE.maxP95RegressionPct);
  const reductionSides = [];
  const p95Sides = [];
  for (let b = 0; b < bootstraps; b += 1) {
    const sample = [];
    const exactSample = [];
    for (let i = 0; i < n; i += 1) {
      const index = Math.floor(random() * n);
      sample.push(pairs[index]);
      exactSample.push(exact[index]);
    }
    const [reductionSide, p95Side] = exactThresholdSides(exactSample, e2eLimit, p95Limit);
    reductionSides.push(reductionSide);
    p95Sides.push(p95Side);
    const sampleMedianControl = median(sample.map((p) => p.controlE2eMs));
    const sampleMedianSplit = median(sample.map((p) => p.splitE2eMs));
    reductionSamples.push(reductionOf(sampleMedianSplit, sampleMedianControl));
    pairedSamples.push(median(sample.map((p) => 1 - p.splitE2eMs / p.controlE2eMs)) * 100);
    p95Samples.push(median(sample.map(p95ChangeOf)));
  }
  const ciOf = (samples) => {
    samples.sort((a, b) => a - b);
    return [percentile(samples, 0.025), percentile(samples, 0.975)];
  };
  const reductionCI95 = ciOf(reductionSamples);
  const pairedRatioCI95 = ciOf(pairedSamples);
  const p95CI95 = ciOf(p95Samples);
  // Sign relative to a threshold is monotone, so percentile selection
  // commutes with taking the sign. Display calculations stay independent.
  let verdict = verdictFor(ciOf(reductionSides), ciOf(p95Sides));
  if (reasons.length > 0) {
    verdict = 'fail';
  } else if (n < MIN_PAIRS_PER_GROUP) {
    verdict = 'inconclusive';
    reasons.push('insufficient-pairs');
  }
  return {
    nPairs: n,
    primaryEstimand: PRIMARY_ESTIMAND,
    medianControlE2eMs: round6(medianControlE2eMs),
    medianSplitE2eMs: round6(medianSplitE2eMs),
    reductionPct: round6(reductionPct),
    reductionCI95: reductionCI95.map(round6),
    pairedRatioReductionPct: round6(pairedRatioReductionPct),
    pairedRatioCI95: pairedRatioCI95.map(round6),
    p95RegressionPct: round6(p95RegressionPct),
    p95CI95: p95CI95.map(round6),
    verdict,
    reasons,
  };
}

export function analyzePairs(runs, options = {}) {
  const seed = Number.isInteger(options.seed) ? options.seed : 1;
  const bootstraps = Number.isInteger(options.bootstraps) && options.bootstraps > 0
    ? options.bootstraps : PRACTICAL_RULE.bootstrapResamples;
  const compareId = (a, b) => a < b ? -1 : a > b ? 1 : 0;
  // Canonical traversal fixes the mapping from PRNG draws to groups and pairs.
  const pairs = groupPairs(runs).sort((a, b) => compareId(a.sessionId, b.sessionId)
    || compareId(a.workloadId, b.workloadId) || a.startedMs - b.startedMs || compareId(a.pairId, b.pairId));
  const sessions = {};
  const workloadsPresent = WORKLOADS.map((w) => w.id)
    .filter((id) => pairs.some((p) => p.workloadId === id));
  const complete = workloadsPresent.length === WORKLOADS.length;
  if (pairs.length === 0) {
    return {sessions, combined: 'inconclusive', complete, workloadsPresent,
      bootstrapUnit: 'pair', seed, bootstraps};
  }
  const workloadsBySession = new Map();
  for (const pair of pairs) {
    if (!workloadsBySession.has(pair.sessionId)) workloadsBySession.set(pair.sessionId, new Set());
    workloadsBySession.get(pair.sessionId).add(pair.workloadId);
  }
  const groups = new Map();
  for (const pair of pairs) {
    const multiWorkload = workloadsBySession.get(pair.sessionId).size > 1;
    const key = multiWorkload ? `${pair.sessionId}::${pair.workloadId}` : pair.sessionId;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(pair);
  }
  const random = seededRandom(seed);
  let anyFail = false;
  let anyIncomplete = false;
  for (const [key, group] of groups) {
    const result = sessionVerdict(group, random, bootstraps);
    sessions[key] = result;
    if (result.verdict === 'fail') anyFail = true;
    if (result.verdict === 'inconclusive') anyIncomplete = true;
  }
  const sessionIds = new Set(pairs.map((p) => p.sessionId));
  if (sessionIds.size < 2) anyIncomplete = true;
  // Each workload present in the pairs needs two sessions of its own:
  // sess-a on w32x64 plus sess-b on w512x64 confirms neither workload.
  const sessionsByWorkload = new Map();
  for (const pair of pairs) {
    if (!sessionsByWorkload.has(pair.workloadId)) sessionsByWorkload.set(pair.workloadId, new Set());
    sessionsByWorkload.get(pair.workloadId).add(pair.sessionId);
  }
  for (const sessionSet of sessionsByWorkload.values()) {
    if (sessionSet.size < 2) anyIncomplete = true;
  }
  // Standalone analysis never reads as a contract pass on partial
  // coverage: absent canonical workloads cap combined at inconclusive
  // (present groups keep their statistics above).
  const combined = anyFail ? 'fail'
    : (anyIncomplete || !complete ? 'inconclusive' : 'pass');
  return {sessions, combined, complete, workloadsPresent, bootstrapUnit: 'pair', seed, bootstraps};
}

export function preregisterSampleSize(pilotReductionPcts, options = {}) {
  const targetHalfWidthPct = options.targetHalfWidthPct === undefined
    ? 5 : options.targetHalfWidthPct;
  if (!Number.isFinite(targetHalfWidthPct) || targetHalfWidthPct <= 0) {
    throw codedError('invalid-pilot', 'targetHalfWidthPct must be positive and finite');
  }
  if (!Array.isArray(pilotReductionPcts) || pilotReductionPcts.length < 2
    || !pilotReductionPcts.every((v) => Number.isFinite(v))) {
    throw codedError('invalid-pilot', 'pilot must contain at least two finite reductions');
  }
  const n = pilotReductionPcts.length;
  const meanPct = pilotReductionPcts.reduce((sum, v) => sum + v, 0) / n;
  const sdPct = Math.sqrt(pilotReductionPcts.reduce((sum, v) => sum + (v - meanPct) ** 2, 0) / (n - 1));
  const z = 1.96;
  const nPairs = Math.max(5, Math.ceil(((z * sdPct) / targetHalfWidthPct) ** 2));
  return {
    nPairs,
    pilotCount: n,
    meanPct: round6(meanPct),
    sdPct: round6(sdPct),
    targetHalfWidthPct,
    z,
    method: 'normal-approx-halfwidth',
  };
}
