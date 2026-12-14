// Pure helpers for the Tabrun interop probe: fixed payloads, exact
// reference comparison, negative control, and paired-timing statistics.
// No browser or ORT dependency, so these rules are unit-testable in Node
// and shared verbatim with the browser probe.

export const PAYLOADS = [
  {name: '3KiB', elements: 768, bytes: 3072},
  {name: '96KiB', elements: 24576, bytes: 98304},
];

// Deterministic float32 payload. Every value is an integer quarter in
// [-64, 63.75], exactly representable in float32, so an Identity graph
// must reproduce the buffer bit-for-bit: exact comparison (not a
// tolerance) is the correct reference rule here.
export function makePayload(elements) {
  const data = new Float32Array(elements);
  for (let i = 0; i < elements; i++) {
    data[i] = (((i * 31 + 7) % 512) - 256) / 4;
  }
  return data;
}

// Negative control: a copy with exactly one element perturbed by +1.
// A probe whose comparison cannot flag this is not measuring anything.
export function corruptCopy(data) {
  const copy = new Float32Array(data);
  if (copy.length > 0) copy[0] += 1;
  return copy;
}

export function exactCompare(actual, expected) {
  const result = {pass: false, diff: -1, maxAbs: null, firstMismatch: null};
  if (!actual || actual.length !== expected.length) {
    result.error =
      `length mismatch: actual ${actual?.length} vs expected ${expected.length}`;
    return result;
  }
  let diff = 0;
  let maxAbs = 0;
  let firstMismatch = null;
  for (let i = 0; i < expected.length; i++) {
    const a = actual[i];
    const e = expected[i];
    if (!Object.is(a, e)) {
      diff++;
      const d = Math.abs(a - e);
      if (d > maxAbs) maxAbs = d;
      if (!firstMismatch) firstMismatch = {index: i, actual: a, expected: e};
    }
  }
  result.pass = diff === 0;
  result.diff = diff;
  result.maxAbs = maxAbs;
  result.firstMismatch = firstMismatch;
  return result;
}

export function medianMs(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = sorted.length >> 1;
  return sorted.length % 2
    ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}

// Per-pair deltas (a - b) for pairs present in both lists, in pair order.
export function pairedDeltasMs(aTotals, bTotals) {
  const n = Math.min(aTotals.length, bTotals.length);
  const deltas = [];
  for (let i = 0; i < n; i++) deltas.push(aTotals[i] - bTotals[i]);
  return deltas;
}

// Even pairs run in listed order, odd pairs reversed, so a fixed
// first-mover bias cannot masquerade as an arm effect.
export function pairOrderFor(pairIndex, arms) {
  return pairIndex % 2 === 0 ? [...arms] : [...arms].reverse();
}

export function summarizeArm(runs) {
  const field = name => medianMs(
    runs.map(r => r[name]).filter(v => typeof v === 'number'));
  return {
    n: runs.length,
    medianTotalMs: field('totalMs'),
    medianRunMs: field('runMs'),
    medianFinalReadMs: field('finalReadMs'),
    exactPasses: runs.filter(r => r.exactPass).length,
  };
}

export function validComparison(detected, rows) {
  return detected === true && rows.length > 0 &&
    rows.every(r => r.exactPass === true && Number.isFinite(r.totalMs));
}
