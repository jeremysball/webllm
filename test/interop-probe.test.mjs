// Frozen rules for the Tabrun interop probe (tools/interop-probe):
// fixed 3 KiB / 96 KiB float32 payloads, exact (bit-for-bit) reference
// comparison, a corrupted-input negative control that MUST be detected,
// >=5 alternating pairs with order alternation, and deterministic
// hand-built Identity graphs loadable by ORT.
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {
  PAYLOADS, makePayload, corruptCopy, exactCompare,
  medianMs, pairedDeltasMs, pairOrderFor, summarizeArm,
} from '../tools/interop-probe/core.mjs';
import {buildIdentityGraph} from '../tools/interop-probe/build_graphs.mjs';

test('payloads are exactly 3 KiB and 96 KiB of float32', () => {
  assert.equal(PAYLOADS.length, 2);
  const [small, large] = PAYLOADS;
  assert.equal(small.name, '3KiB');
  assert.equal(small.elements * 4, 3072);
  assert.equal(large.name, '96KiB');
  assert.equal(large.elements * 4, 98304);
  for (const p of PAYLOADS) {
    const data = makePayload(p.elements);
    assert.equal(data.length, p.elements);
    assert.equal(data.byteLength, p.bytes ?? p.elements * 4);
  }
});

test('payload is deterministic, dyadic-exact in float32, and pinned', () => {
  const a = makePayload(768);
  const b = makePayload(768);
  assert.deepEqual([...a.slice(0, 16)], [...b.slice(0, 16)]);
  // Quarters of integers: exactly representable, so an Identity/Add-zero
  // graph must reproduce the payload bit-for-bit.
  for (let i = 0; i < a.length; i++) assert.equal(a[i] * 4, Math.round(a[i] * 4));
  assert.equal(a[0], -62.25);
  assert.equal(a[1], -54.5);
  assert.equal(a[767], -6);
});

test('exactCompare passes identical buffers and reports the first mismatch', () => {
  const expected = makePayload(768);
  const same = new Float32Array(expected);
  const ok = exactCompare(same, expected);
  assert.equal(ok.pass, true);
  assert.equal(ok.diff, 0);
  assert.equal(ok.maxAbs, 0);
  assert.equal(ok.firstMismatch, null);

  const bad = corruptCopy(expected);
  const res = exactCompare(bad, expected);
  assert.equal(res.pass, false);
  assert.equal(res.diff, 1);
  assert.equal(res.firstMismatch.index, 0);
  assert.equal(res.firstMismatch.expected, expected[0]);
  assert.equal(res.firstMismatch.actual, expected[0] + 1);
  assert.equal(res.maxAbs, 1);
});

test('negative control: corrupted input is detected, uncorrupted is not flagged', () => {
  const expected = makePayload(24576);
  assert.equal(exactCompare(new Float32Array(expected), expected).pass, true);
  const corrupted = corruptCopy(expected);
  const detected = exactCompare(corrupted, expected);
  assert.equal(detected.pass, false);
  assert.equal(detected.diff, 1);
});

test('exactCompare flags length mismatch instead of passing silently', () => {
  const res = exactCompare(makePayload(16), makePayload(8));
  assert.equal(res.pass, false);
  assert.match(res.error ?? '', /length/);
});

test('pair order alternates direction every pair and is a permutation', () => {
  const arms = ['shared', 'host', 'independent'];
  assert.deepEqual(pairOrderFor(0, arms), ['shared', 'host', 'independent']);
  assert.deepEqual(pairOrderFor(1, arms), ['independent', 'host', 'shared']);
  assert.deepEqual(pairOrderFor(2, arms), ['shared', 'host', 'independent']);
  for (const a of pairOrderFor(3, arms)) assert.ok(arms.includes(a));
  assert.equal(new Set(pairOrderFor(3, arms)).size, 3);
});

test('median and paired deltas match hand-computed values', () => {
  assert.equal(medianMs([3, 1, 2]), 2);
  assert.equal(medianMs([4, 1, 2, 3]), 2.5);
  assert.equal(medianMs([]), null);
  assert.deepEqual(pairedDeltasMs([10, 12, 11], [7, 7, 9]), [3, 5, 2]);
  assert.deepEqual(pairedDeltasMs([1], [1, 2]), [0]);
  assert.deepEqual(pairedDeltasMs([], []), []);
});

test('summarizeArm reports medians per timing field and exact pass rate', () => {
  const runs = [
    {totalMs: 10, runMs: 4, finalReadMs: 2, exactPass: true},
    {totalMs: 20, runMs: 6, finalReadMs: 3, exactPass: true},
    {totalMs: 15, runMs: 5, finalReadMs: 4, exactPass: false},
  ];
  const s = summarizeArm(runs);
  assert.equal(s.n, 3);
  assert.equal(s.medianTotalMs, 15);
  assert.equal(s.medianRunMs, 5);
  assert.equal(s.medianFinalReadMs, 3);
  assert.equal(s.exactPasses, 2);
});

test('identity graphs are deterministic, small, and carry shape + op', () => {
  for (const elements of [768, 24576]) {
    const a = buildIdentityGraph(elements);
    const b = buildIdentityGraph(elements);
    assert.equal(createHash('sha256').update(a).digest('hex'),
      createHash('sha256').update(b).digest('hex'));
    assert.ok(a.byteLength < 2048, `graph too large: ${a.byteLength}`);
    const text = new TextDecoder().decode(a);
    assert.match(text, /Identity/);
    assert.match(text, /interop_identity_\d+/);
  }
  const small = buildIdentityGraph(768);
  const large = buildIdentityGraph(24576);
  assert.notEqual(
    createHash('sha256').update(small).digest('hex'),
    createHash('sha256').update(large).digest('hex'));
});

test('identity graphs load in ORT WASM and reproduce payloads exactly', async t => {
  let ort;
  try {
    const mod = await import('onnxruntime-web');
    ort = mod.default ?? mod;
  } catch {
    t.skip('onnxruntime-web not installed in this worktree');
    return;
  }
  ort.env.wasm.numThreads = 1;
  for (const elements of [768, 24576]) {
    const expected = makePayload(elements);
    const session = await ort.InferenceSession.create(
      buildIdentityGraph(elements),
      {executionProviders: ['wasm'], graphOptimizationLevel: 'basic'});
    const out = await session.run({x: new ort.Tensor('float32', expected, [elements])});
    const actual = out.y.data;
    assert.equal(actual.length, elements);
    assert.equal(exactCompare(actual, expected).pass, true,
      `identity mismatch at ${elements} elements`);
    const corrupted = exactCompare(corruptCopy(expected), expected);
    assert.equal(corrupted.pass, false);
    await session.release();
  }
});

test('a missed control or incorrect timed row blocks the entire comparison', async () => {
  const {validComparison} = await import('../tools/interop-probe/core.mjs');
  const runs = [{exactPass:true,totalMs:1}];
  assert.equal(validComparison(true, runs), true);
  assert.equal(validComparison(false, runs), false);
  assert.equal(validComparison(true, [...runs, {exactPass:false,totalMs:2}]), false);
});
