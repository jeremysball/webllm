import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { analyzePairs, preregisterSampleSize } from '../tools/measure/analysis.mjs';

function makeRuns({sessionId, pairs, ratio, p95Ratio = 1, family = 'onnx', workloadId = 'w32x64'}) {
  const runs = [];
  for (let i = 0; i < pairs; i += 1) {
    const pairId = `${sessionId}-${workloadId}-pair-${i}`;
    const r = typeof ratio === 'function' ? ratio(i) : ratio;
    const orderPattern = i % 2 ? 'BA' : 'AB';
    const firstMs = Date.UTC(2026, 11, 13, 2, i * 2);
    const firstAt = new Date(firstMs).toISOString();
    const secondAt = new Date(firstMs + 30000).toISOString();
    runs.push(
      {runId: `${pairId}-control`, pairId, sessionId, partition: 'confirmation',
        arm: 'control', family, promptId: `conf-${workloadId}-0`, workloadId,
        rawRef: 'a'.repeat(64), sourceRecordId: `${pairId}-control-src`,
        orderPattern, phaseKind: 'warm', synchronized: true,
        e2eMs: 1000, p95ItlMs: 50, startedAt: orderPattern === 'AB' ? secondAt : firstAt,
        instability: false, memoryPressure: false},
      {runId: `${pairId}-split`, pairId, sessionId, partition: 'confirmation',
        arm: 'split', family, promptId: `conf-${workloadId}-0`, workloadId,
        rawRef: 'a'.repeat(64), sourceRecordId: `${pairId}-split-src`,
        orderPattern, phaseKind: 'warm', synchronized: true,
        e2eMs: 1000 * r, p95ItlMs: 50 * p95Ratio,
        startedAt: orderPattern === 'AB' ? firstAt : secondAt,
        instability: false, memoryPressure: false},
    );
  }
  return runs;
}

const twoSessions = (opts) => [
  ...makeRuns({sessionId: 'sess-a', ...opts}),
  ...makeRuns({sessionId: 'sess-b', ...opts}),
];

test('additional F4: fixed-seed bootstrap is invariant to pair and group order', () => {
  const runs = twoSessions({pairs: 8, ratio: i => [0.95, 0.8, 0.8, 0.95, 0.8, 0.8, 0.8, 0.8][i]});
  const options = {seed: 20261213, bootstraps: 2000};
  const original = analyzePairs(runs, options);
  assert.equal(original.sessions['sess-a'].nPairs, 8);
  assert.deepEqual(analyzePairs([...runs].reverse(), options), original);
});

const CANONICAL = ['w32x64', 'w512x64', 'w3968x128'];
const twoSessionsAll = (opts) => CANONICAL.flatMap((workloadId) => [
  ...makeRuns({sessionId: 'sess-a', workloadId, ...opts}),
  ...makeRuns({sessionId: 'sess-b', workloadId, ...opts}),
]);

test('a tight 20% paired win passes the practical rule in both sessions', () => {
  const result = analyzePairs(twoSessionsAll({pairs: 12, ratio: 0.8}), {seed: 7, bootstraps: 2000});
  assert.equal(result.bootstrapUnit, 'pair');
  assert.equal(result.complete, true);
  assert.deepEqual(result.workloadsPresent, CANONICAL);
  assert.equal(result.sessions['sess-a::w32x64'].reductionPct, 20);
  assert.ok(result.sessions['sess-a::w32x64'].reductionCI95[0] >= 10);
  assert.ok(result.sessions['sess-a::w32x64'].p95CI95[1] <= 5);
  assert.equal(result.combined, 'pass');
});

test('F13: display rounding cannot move either practical threshold', () => {
  for (const [ratio, p95Ratio, verdict] of [
    [0.9, 1.05, 'pass'],
    [0.899999999, 1.049999999, 'pass'],
    [0.900000001, 1.05, 'fail'],
    [0.9, 1.050000001, 'fail'],
  ]) {
    const result = analyzePairs(twoSessionsAll({pairs: 5, ratio, p95Ratio}),
      {seed: 7, bootstraps: 100});
    const group = result.sessions['sess-a::w32x64'];
    assert.deepEqual(group.reductionCI95, [10, 10]);
    assert.deepEqual(group.p95CI95, [5, 5]);
    assert.equal(result.combined, verdict, `${ratio}, ${p95Ratio}`);
  }
});

test('F17: decimal timings decide both thresholds without display rounding', () => {
  for (const pairs of [5, 6]) {
    for (const [split, p95, verdict] of [
      [2.7, 6.3, 'pass'],
      [2.7000000000000006, 6.3, 'fail'],
      [2.7, 6.300000000000001, 'fail'],
    ]) {
      const runs = twoSessionsAll({pairs, ratio: 1}).map(run => ({
        ...run, e2eMs: run.arm === 'split' ? split : 3, p95ItlMs: run.arm === 'split' ? p95 : 6,
      }));
      const result = analyzePairs(runs, {seed: 7, bootstraps: 100});
      assert.equal(result.combined, verdict, `${pairs}: ${split}, ${p95}`);
      assert.deepEqual(result.sessions['sess-a::w32x64'].reductionCI95, [10, 10]);
      assert.deepEqual(result.sessions['sess-a::w32x64'].p95CI95, [5, 5]);
    }
  }
});

test('F17: varying scientific-notation timings preserve exact even-median boundaries', () => {
  const runs = twoSessionsAll({pairs: 6, ratio: 1}).map(run => {
    const i = Number(run.pairId.at(-1));
    return {...run,
      e2eMs: Number(`${(run.arm === 'split' ? 27 : 30) * (i + 1)}e-12`),
      p95ItlMs: Number(`${(run.arm === 'split' ? 63 : 60) * (i + 1)}e-12`),
    };
  });
  assert.equal(analyzePairs(runs, {seed: 7, bootstraps: 100}).combined, 'pass');
});

test('the primary estimand is 1 - median(split)/median(control); the paired-ratio median is distinct', () => {
  const controls = [100, 100, 1000, 1000];
  const splits = [90, 10, 900, 100];
  const runs = [];
  for (let i = 0; i < 4; i += 1) {
    const pairId = `s1-pair-${i}`;
    runs.push(
      {runId: `${pairId}-control`, pairId, sessionId: 's1', partition: 'confirmation',
        arm: 'control', family: 'onnx', promptId: 'p', workloadId: 'w32x64',
        rawRef: 'a'.repeat(64), sourceRecordId: `${pairId}-control-src`,
        orderPattern: 'AB', phaseKind: 'warm', synchronized: true, e2eMs: controls[i],
        p95ItlMs: 50, startedAt: new Date(Date.UTC(2026, 11, 13, 2, i * 2) + 30000).toISOString(),
        instability: false, memoryPressure: false},
      {runId: `${pairId}-split`, pairId, sessionId: 's1', partition: 'confirmation',
        arm: 'split', family: 'onnx', promptId: 'p', workloadId: 'w32x64',
        rawRef: 'a'.repeat(64), sourceRecordId: `${pairId}-split-src`,
        orderPattern: 'AB', phaseKind: 'warm', synchronized: true, e2eMs: splits[i],
        p95ItlMs: 50, startedAt: new Date(Date.UTC(2026, 11, 13, 2, i * 2)).toISOString(),
        instability: false, memoryPressure: false},
    );
  }
  const result = analyzePairs(runs, {seed: 7, bootstraps: 500});
  const session = result.sessions.s1;
  assert.equal(session.medianControlE2eMs, 550);
  assert.equal(session.medianSplitE2eMs, 95);
  assert.equal(session.reductionPct, 82.727273);
  assert.equal(session.pairedRatioReductionPct, 50);
  assert.equal(session.primaryEstimand, '1 - median(split e2e)/median(control e2e)');
});

test('swapping the arms flips the sign of the estimated reduction', () => {
  const runs = twoSessions({pairs: 12, ratio: 0.8});
  const flipped = runs.map((run) => ({
    ...run,
    arm: run.arm === 'split' ? 'control' : 'split',
    startedAt: runs.find((mate) => mate.pairId === run.pairId && mate.arm !== run.arm).startedAt,
  }));
  const result = analyzePairs(flipped, {seed: 7, bootstraps: 500});
  assert.ok(result.sessions['sess-a'].reductionPct < 0);
  assert.equal(result.combined, 'fail');
});

test('high-variance pairs whose interval crosses the 10% threshold are inconclusive, not a win', () => {
  const result = analyzePairs(
    twoSessions({pairs: 12, ratio: (i) => (i % 2 ? 1.05 : 0.7)}),
    {seed: 7, bootstraps: 2000});
  assert.equal(result.combined, 'inconclusive');
});

test('a p95 token-latency regression beyond 5% fails even with a large median win', () => {
  const result = analyzePairs(twoSessions({pairs: 12, ratio: 0.7, p95Ratio: 1.2}),
    {seed: 7, bootstraps: 2000});
  assert.equal(result.combined, 'fail');
  assert.ok(result.sessions['sess-a'].p95RegressionPct > 5);
});

test('a tight 5% median win fails the 10% rule', () => {
  const result = analyzePairs(twoSessions({pairs: 12, ratio: 0.95}), {seed: 7, bootstraps: 2000});
  assert.equal(result.combined, 'fail');
  assert.equal(result.sessions['sess-a'].reductionPct, 5);
});

test('instability or memory pressure in any paired run fails the session', () => {
  const runs = twoSessions({pairs: 12, ratio: 0.8});
  runs[3].instability = true;
  const result = analyzePairs(runs, {seed: 7, bootstraps: 500});
  assert.equal(result.sessions['sess-a'].verdict, 'fail');
  assert.ok(result.sessions['sess-a'].reasons.includes('instability'));
});

test('pooling GGUF and ONNX runs into one causal comparison throws', () => {
  const runs = twoSessionsAll({pairs: 6, ratio: 0.8});
  const ok = analyzePairs(runs, {seed: 7, bootstraps: 200});
  assert.equal(ok.combined, 'pass');
  runs[0].family = 'gguf';
  assert.throws(() => analyzePairs(runs, {seed: 7, bootstraps: 200}),
    (error) => error.code === 'cross-family-pooling');
});

test('duplicate or unpaired arms throw instead of silently widening n', () => {
  const runs = twoSessions({pairs: 6, ratio: 0.8});
  const duplicated = [...runs, {...runs[1]}];
  assert.throws(() => analyzePairs(duplicated, {seed: 7, bootstraps: 200}),
    (error) => error.code === 'duplicate-run');
  const unpaired = runs.filter((run) => run.runId !== runs[1].runId);
  assert.throws(() => analyzePairs(unpaired, {seed: 7, bootstraps: 200}),
    (error) => error.code === 'unpaired-run');
});

test('unsynchronized or cold runs are refused as timing evidence', () => {
  const runs = twoSessions({pairs: 6, ratio: 0.8});
  runs[0].synchronized = false;
  assert.throws(() => analyzePairs(runs, {seed: 7, bootstraps: 200}),
    (error) => error.code === 'invalid-run');
});

test('preregistration sizes confirmation from pilot variability with a floor of five pairs', () => {
  const tight = preregisterSampleSize([20, 22, 19, 21, 20]);
  assert.equal(tight.nPairs, 5);
  const wide = preregisterSampleSize([30, -5, 25, 0, 35, 5, 15]);
  assert.ok(wide.nPairs > 5, JSON.stringify(wide));
  assert.ok(wide.sdPct > tight.sdPct);
  assert.equal(preregisterSampleSize([10, 10, 10]).nPairs, 5);
  assert.throws(() => preregisterSampleSize([10]),
    (error) => error.code === 'invalid-pilot');
});

test('analyze-pairs CLI prints the verdict and refuses pooled families with exit 2', () => {
  const dir = mkdtempSync(join(tmpdir(), 'measure-'));
  try {
    const cli = new URL('../tools/measure/analyze-pairs.mjs', import.meta.url).pathname;
    const goodPath = join(dir, 'runs.json');
    writeFileSync(goodPath, JSON.stringify({seed: 7, bootstraps: 500,
      runs: twoSessionsAll({pairs: 6, ratio: 0.8})}));
    const good = spawnSync(process.execPath, [cli, goodPath], {encoding: 'utf8'});
    assert.equal(good.status, 0, good.stderr);
    assert.equal(JSON.parse(good.stdout).combined, 'pass');

    const pooled = twoSessions({pairs: 6, ratio: 0.8});
    pooled[0].family = 'gguf';
    const badPath = join(dir, 'pooled.json');
    writeFileSync(badPath, JSON.stringify({runs: pooled}));
    const bad = spawnSync(process.execPath, [cli, badPath], {encoding: 'utf8'});
    assert.equal(bad.status, 2, bad.stderr);
    assert.equal(JSON.parse(bad.stdout).error, 'cross-family-pooling');
  } finally {
    rmSync(dir, {recursive: true, force: true});
  }
});

test('NaN timings and pilot values are rejected, never compared through', () => {
  const runs = twoSessions({pairs: 6, ratio: 0.8});
  const nanE2e = structuredClone(runs);
  nanE2e[0].e2eMs = NaN;
  assert.throws(() => analyzePairs(nanE2e, {seed: 7, bootstraps: 100}),
    (error) => error.code === 'invalid-run');
  const nanP95 = structuredClone(runs);
  nanP95[1].p95ItlMs = NaN;
  assert.throws(() => analyzePairs(nanP95, {seed: 7, bootstraps: 100}),
    (error) => error.code === 'invalid-run');
  assert.throws(() => preregisterSampleSize([20, NaN, 19]),
    (error) => error.code === 'invalid-pilot');
  assert.equal(analyzePairs(twoSessionsAll({pairs: 6, ratio: 0.8}),
    {seed: NaN, bootstraps: NaN}).combined, 'pass');
});

test('zero control p95 baseline is rejected, never compared through', () => {
  const runs = twoSessions({pairs: 6, ratio: 0.8});
  runs.find((run) => run.arm === 'control').p95ItlMs = 0;
  assert.throws(() => analyzePairs(runs, {seed: 7, bootstraps: 100}),
    (error) => error.code === 'invalid-run');
});

test('pair arms with disagreeing orderPattern are rejected', () => {
  const runs = twoSessions({pairs: 6, ratio: 0.8});
  runs[0].orderPattern = runs[0].orderPattern === 'AB' ? 'BA' : 'AB';
  assert.throws(() => analyzePairs(runs, {seed: 7, bootstraps: 100}),
    (error) => error.code === 'invalid-run');
});

test('arm startedAt chronology disagreeing with orderPattern is rejected', () => {
  const runs = twoSessions({pairs: 6, ratio: 0.8});
  const pair = runs.filter((run) => run.pairId === runs[0].pairId);
  const firstStamp = pair[0].startedAt;
  pair[0].startedAt = pair[1].startedAt;
  pair[1].startedAt = firstStamp;
  assert.throws(() => analyzePairs(runs, {seed: 7, bootstraps: 100}),
    (error) => error.code === 'invalid-run');
});

test('two sessions on different workloads confirm neither workload', () => {
  const runsB = makeRuns({sessionId: 'sess-b', pairs: 6, ratio: 0.8});
  runsB.forEach((run) => { run.workloadId = 'w512x64'; });
  const runs = [...makeRuns({sessionId: 'sess-a', pairs: 6, ratio: 0.8}), ...runsB];
  const result = analyzePairs(runs, {seed: 7, bootstraps: 100});
  assert.equal(result.combined, 'inconclusive');
});

test('degenerate target half-widths throw invalid-pilot', () => {
  for (const width of [0, -1, NaN, Infinity]) {
    assert.throws(
      () => preregisterSampleSize([20, 22, 19, 21, 20], {targetHalfWidthPct: width}),
      (error) => error.code === 'invalid-pilot');
  }
});

test('groups below five pairs cannot pass even at n=1 and n=2', () => {
  for (const pairs of [1, 2]) {
    const result = analyzePairs(twoSessionsAll({pairs, ratio: 0.8}), {seed: 7, bootstraps: 200});
    assert.equal(result.complete, true);
    assert.equal(result.combined, 'inconclusive');
    assert.equal(result.sessions['sess-a::w32x64'].verdict, 'inconclusive');
    assert.ok(result.sessions['sess-a::w32x64'].reasons.includes('insufficient-pairs'));
  }
});

test('missing canonical workloads cap combined at inconclusive but keep group stats', () => {
  const result = analyzePairs(twoSessions({pairs: 12, ratio: 0.8}), {seed: 7, bootstraps: 500});
  assert.equal(result.complete, false);
  assert.deepEqual(result.workloadsPresent, ['w32x64']);
  assert.equal(result.sessions['sess-a'].verdict, 'pass');
  assert.equal(result.combined, 'inconclusive');
});

test('fresh-ID exact duplicate samples throw duplicate-run', () => {
  const runs = twoSessionsAll({pairs: 6, ratio: 0.8});
  const pairId = runs[0].pairId;
  const copies = runs.filter((run) => run.pairId === pairId).map((run) => ({
    ...run, runId: `${run.runId}-copy`, sourceRecordId: `${run.sourceRecordId}-copy`,
    pairId: `${pairId}-copy`}));
  assert.throws(() => analyzePairs([...runs, ...copies], {seed: 7, bootstraps: 100}),
    (error) => error.code === 'duplicate-run');
  const dupSource = [...runs, {...runs[0], runId: 'extra-run'}];
  assert.throws(() => analyzePairs(dupSource, {seed: 7, bootstraps: 100}),
    (error) => error.code === 'duplicate-run');
});

test('runs without raw-record binding are refused', () => {
  const noRef = twoSessions({pairs: 6, ratio: 0.8});
  delete noRef[0].rawRef;
  assert.throws(() => analyzePairs(noRef, {seed: 7, bootstraps: 100}),
    (error) => error.code === 'invalid-run');
  const noSource = twoSessions({pairs: 6, ratio: 0.8});
  delete noSource[0].sourceRecordId;
  assert.throws(() => analyzePairs(noSource, {seed: 7, bootstraps: 100}),
    (error) => error.code === 'invalid-run');
});
