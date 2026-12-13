import assert from 'node:assert/strict';
import test from 'node:test';
import {
  argmax,
  compareOutputs,
  failedGates,
  halfToFloat,
  matVecF16,
  matVecInt4,
  mulberry32,
  packInt4,
  splitPacked,
  summarize,
  unpackInt4,
} from '../tools/decode-profile/int4-reference.mjs';

test('halfToFloat decodes known binary16 patterns', () => {
  assert.equal(halfToFloat(0x3c00), 1);
  assert.equal(halfToFloat(0xc000), -2);
  assert.equal(halfToFloat(0x0000), 0);
  assert.ok(halfToFloat(0x8000) === 0); // -0
  assert.equal(halfToFloat(0x7c00), Infinity);
  assert.equal(halfToFloat(0xfc00), -Infinity);
  assert.ok(Number.isNaN(halfToFloat(0x7e00)));
  assert.equal(halfToFloat(0xfbff), -65504); // mask sentinel in int4-inputs.ts
  assert.ok(Math.abs(halfToFloat(0x0001) - 5.960464477539063e-8) < 1e-12);
  assert.ok(Math.abs(halfToFloat(0x3555) - 0.333251953125) < 1e-9);
});

test('packInt4 mirrors quantize.py nibble order and block scales', () => {
  // One row, one 32-wide block. Max magnitude 7, so scale is exactly 1.
  const values = new Float32Array(32);
  for (let i = 0; i < 32; i++) values[i] = (i % 15) - 7; // -7..7,0...
  const {codes, scales} = packInt4(values, 1, 32);
  assert.equal(codes.length, 16);
  assert.equal(scales.length, 1);
  assert.equal(halfToFloat(scales[0]), 1);
  // Even columns are the low nibble, odd columns the high nibble.
  for (let j = 0; j < 16; j++) {
    const evenCode = Math.round(values[2 * j]) + 8;
    const oddCode = Math.round(values[2 * j + 1]) + 8;
    assert.equal(codes[j], evenCode | (oddCode << 4), `byte ${j}`);
  }
});

test('packInt4 zero block uses scale 1 and code 8', () => {
  const {codes, scales} = packInt4(new Float32Array(32), 1, 32);
  assert.equal(halfToFloat(scales[0]), 1);
  assert.ok([...codes].every(b => b === 0x88));
});

test('unpackInt4 inverts packInt4 within half a block scale', () => {
  const rand = mulberry32(1234);
  const rows = 3, cols = 64;
  const values = Float32Array.from({length: rows * cols},
    () => rand() * 2 - 1);
  const {codes, scales} = packInt4(values, rows, cols);
  const decoded = unpackInt4(codes, scales, rows, cols);
  assert.equal(decoded.length, rows * cols);
  for (let r = 0; r < rows; r++) {
    for (let b = 0; b < cols / 32; b++) {
      const scale = halfToFloat(scales[r * (cols / 32) + b]);
      for (let c = 0; c < 32; c++) {
        const i = r * cols + b * 32 + c;
        assert.ok(Math.abs(decoded[i] - values[i]) <= scale / 2 + 1e-6,
          `row ${r} col ${i}: ${decoded[i]} vs ${values[i]}`);
      }
    }
  }
});

test('splitPacked round-trips packInt4 byte layout', () => {
  const rand = mulberry32(9);
  const rows = 40, cols = 96; // >32 rows: catches scale-count halving bugs
  const values = Float32Array.from({length: rows * cols},
    () => rand() * 2 - 1);
  const {codes, scales} = packInt4(values, rows, cols);
  const buf = Buffer.concat([Buffer.from(codes.buffer),
    Buffer.from(scales.buffer)]);
  const split = splitPacked(buf, rows, cols);
  assert.deepEqual(split.codes, codes);
  assert.deepEqual(split.scales, scales);
  assert.deepEqual(
    unpackInt4(split.codes, split.scales, rows, cols),
    unpackInt4(codes, scales, rows, cols));
  assert.throws(() => splitPacked(buf.subarray(0, buf.length - 2), rows, cols),
    RangeError);
});

test('matVecInt4 matches naive dequantized dot product', () => {
  const rand = mulberry32(77);
  const rows = 5, cols = 96;
  const values = Float32Array.from({length: rows * cols},
    () => rand() * 4 - 2);
  const packed = packInt4(values, rows, cols);
  const decoded = unpackInt4(packed.codes, packed.scales, rows, cols);
  const x = Float32Array.from({length: cols}, () => rand() * 2 - 1);
  const got = matVecInt4(packed, x, rows, cols);
  for (let r = 0; r < rows; r++) {
    let want = 0;
    for (let c = 0; c < cols; c++) want += decoded[r * cols + c] * x[c];
    assert.ok(Math.abs(got[r] - want) < 1e-3, `row ${r}`);
  }
});

test('matVecInt4 hand example: identity-like codes', () => {
  // codes all 8 => dequantized weights all zero, regardless of scales.
  const packed = {codes: new Uint8Array(16).fill(0x88),
    scales: new Uint16Array([0x3c00])};
  const got = matVecInt4(packed, new Float32Array(32).fill(3), 1, 32);
  assert.deepEqual([...got], [0]);
});

test('matVecF16 matches naive fp16 dot product', () => {
  const weights = new Float16Array([1, 2, 3, 4, -1, 0.5, 0.25, -2]);
  const bits = new Uint16Array(weights.buffer, weights.byteOffset,
    weights.length);
  const x = new Float32Array([10, 100, 1000, 10000]);
  const got = matVecF16(bits, x, 2, 4);
  assert.deepEqual([...got], [1 * 10 + 2 * 100 + 3 * 1000 + 4 * 10000,
    -1 * 10 + 0.5 * 100 + 0.25 * 1000 + -2 * 10000]);
});

test('argmax returns the first maximum, like the production scan', () => {
  assert.equal(argmax(new Float32Array([1, 5, 5, 2])), 1);
  assert.equal(argmax(new Float32Array([-3])), 0);
  assert.equal(argmax(new Float16Array([0, -1, 7, 7])), 2);
});

test('failedGates names boolean-false and pass:false gates only', () => {
  assert.deepEqual(failedGates({}), []);
  assert.deepEqual(failedGates({
    smallInt4: {pass: true}, smallFp16: {pass: true},
    layerRepeatCap64: {pass: true, diffs: {output: 0}},
  }), []);
  assert.deepEqual(failedGates({smallInt4: {pass: false}}), ['smallInt4']);
  assert.deepEqual(failedGates({smallFp16: false}), ['smallFp16']);
  assert.deepEqual(failedGates({
    smallInt4: {pass: true}, realGate: {pass: false},
    headRepeat: {pass: false},
  }), ['realGate', 'headRepeat']);
});

test('summarize reports median and nearest-rank p95', () => {
  const s = summarize([10, 1, 7, 3, 5]);
  assert.deepEqual(
    {n: s.n, median: s.median, min: s.min, max: s.max},
    {n: 5, median: 5, min: 1, max: 10});
  assert.equal(s.p95, 10);
  const even = summarize([1, 2, 3, 4]);
  assert.equal(even.median, 2.5);
  assert.throws(() => summarize([]), RangeError);
});

test('mulberry32 is deterministic and bounded', () => {
  const a = mulberry32(42), b = mulberry32(42);
  for (let i = 0; i < 100; i++) {
    const v = a();
    assert.equal(v, b());
    assert.ok(v >= 0 && v < 1);
  }
});

test('compareOutputs applies atol/rtol and exact top-id', () => {
  const want = new Float32Array([0, 10, -5]);
  const ok = compareOutputs(new Float32Array([0.01, 10.05, -5.04]), want,
    {atol: 0.05, rtol: 0.01});
  assert.equal(ok.pass, true);
  assert.equal(ok.topMatch, true);
  // Within tolerance everywhere, but a different argmax: must fail.
  const wrongTop = compareOutputs(new Float32Array([9.97, 10.0]),
    new Float32Array([10, 9.99]), {atol: 0.05, rtol: 0.01});
  assert.equal(wrongTop.topMatch, false);
  assert.equal(wrongTop.pass, false);
  const far = compareOutputs(new Float32Array([0, 12, -5]), want,
    {atol: 0.05, rtol: 0.01});
  assert.equal(far.pass, false);
  assert.ok(far.maxAbs > 1);
});
