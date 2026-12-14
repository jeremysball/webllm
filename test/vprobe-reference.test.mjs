// Unit tests for the V-projection probe reference oracle and frozen
// comparison rules (tools/vprobe/COMPARISON-RULES.md). Written before the
// module exists; smallest failing group for the probe task.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as ref from '../tools/vprobe/reference.mjs';

test('half conversions round-trip representative values', () => {
  for (const v of [0, 1, -1, 0.5, -0.25, 3.140625, 65504]) {
    assert.equal(ref.halfToFloat(ref.floatToHalfBits(v)), v, `${v}`);
  }
  assert.equal(ref.halfToFloat(0x7c00), Infinity);
  assert.ok(Number.isNaN(ref.halfToFloat(0x7e00)));
});

test('unpack matches block-32 (code-8)*scale semantics, even=low nibble', () => {
  // 1 row x 32 cols, one block, scale 0.5 (half bits), codes 0..15 twice.
  const codes = new Uint8Array(16);
  for (let j = 0; j < 16; j++) codes[j] = (j % 16) | ((j % 16) << 4);
  const scales = new Uint16Array([ref.floatToHalfBits(0.5)]);
  const w = ref.unpackInt4F64(codes, scales, 1, 32);
  assert.equal(w[0], (0 - 8) * 0.5);
  assert.equal(w[1], (0 - 8) * 0.5); // byte 0 high nibble is also code 0
  assert.equal(w[2], (1 - 8) * 0.5);
  assert.equal(w[31], (15 - 8) * 0.5);
  // splitPacked on the .q4 byte layout (codes then fp16 scales).
  const packed = new Uint8Array(16 + 2);
  packed.set(codes, 0);
  packed[16] = scales[0] & 0xff;
  packed[17] = scales[0] >> 8;
  const split = ref.splitPacked(packed, 1, 32);
  assert.deepEqual([...split.codes], [...codes]);
  assert.deepEqual([...split.scales], [...scales]);
  assert.throws(() => ref.splitPacked(new Uint8Array(3), 1, 32), /packed/);
});

test('f64 matmul and rmsnorm references are exact on trivial inputs', () => {
  const x = new Float64Array([1, 2, 3, 4]); // 1 row, 4 cols
  const w = new Float64Array([1, 0, 0, 1, 1, 1, 1, 1]); // 2 rows
  assert.deepEqual([...ref.matMulF64(x, 1, w, 2, 4)], [5, 10]);
  const n = ref.rmsNormF64(new Float64Array([3, 4]), 1,
    new Float64Array([1, 2]));
  const denom = Math.sqrt((9 + 16) / 2 + 1e-6);
  assert.ok(Math.abs(n[0] - 3 / denom) < 1e-12);
  assert.ok(Math.abs(n[1] - 8 / denom) < 1e-12);
});

test('frozen tolerances: elementwise rule and exact reporting stay separate', () => {
  const {normed, projection} = ref.TOLERANCES;
  assert.deepEqual(normed, {atol: 0.002, rtol: 0.01});
  assert.deepEqual(projection, {atol: 0.004, rtol: 0.01});
  const good = ref.compareToRef(
    new Float64Array([1.005, -2.0]), new Float64Array([1.0, -2.0]),
    projection);
  assert.equal(good.pass, true);
  assert.equal(good.maxAbs, 1.005 - 1.0);
  const bad = ref.compareToRef(
    new Float64Array([1.1]), new Float64Array([1.0]), projection);
  assert.equal(bad.pass, false);
  assert.equal(bad.firstMismatch.index, 0);
  // Exact-bit comparison is a separate report from numerical acceptance.
  const exact = ref.compareExactBits(
    new Uint16Array([0x3c00, 0x3c00]), new Uint16Array([0x3c00, 0x4000]));
  assert.equal(exact.diff, 1);
  assert.equal(exact.maxAbs, 1);
  assert.equal(exact.firstMismatch.index, 1);
  const same = ref.compareExactBits(
    new Uint16Array([0x3c00]), new Uint16Array([0x3c00]));
  assert.equal(same.diff, 0);
  assert.equal(same.firstMismatch, null);
});

test('deterministic seeded inputs are identical across calls', () => {
  const a = ref.seededHiddenBits();
  const b = ref.seededHiddenBits();
  assert.equal(a.length, 32 * 1536);
  assert.deepEqual([...a.subarray(0, 64)], [...b.subarray(0, 64)]);
  assert.deepEqual([...a], [...b]);
});

test('corrupted packed codes must fail the projection tolerance', () => {
  // Build a tiny packed matrix, corrupt codes, and require the frozen
  // projection tolerance to reject the corrupted dequantization. This is
  // the unit-level version of the deliberately-corrupted control arm.
  const rows = 4, cols = 32;
  const codes = new Uint8Array(rows * cols / 2).fill(0x88);
  const scales = new Uint16Array(rows).fill(ref.floatToHalfBits(0.5));
  const clean = ref.unpackInt4F64(codes, scales, rows, cols);
  const corrupt = new Uint8Array(codes);
  for (let j = 0; j < 16; j++) corrupt[j] ^= 0x88;
  const dirty = ref.unpackInt4F64(corrupt, scales, rows, cols);
  const x = new Float64Array(cols).fill(1);
  const want = ref.matMulF64(x, 1, clean, rows, cols);
  const got = ref.matMulF64(x, 1, dirty, rows, cols);
  const cmp = ref.compareToRef(got, want, ref.TOLERANCES.projection);
  assert.equal(cmp.pass, false);
  assert.ok(cmp.maxAbs > 0.05, `maxAbs ${cmp.maxAbs}`);
});
