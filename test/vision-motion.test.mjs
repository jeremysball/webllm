import test from 'node:test';
import assert from 'node:assert/strict';
import {createMotionTrails} from '../public/vision-motion.js';

function frame(w, h, pixels = {}) {
  const f = new Uint8ClampedArray(w * h * 4);
  for (let i = 3; i < f.length; i += 4) f[i] = 255;
  for (const [index, value] of Object.entries(pixels)) {
    const o = Number(index) * 4;
    if (Array.isArray(value)) {
      f[o] = value[0]; f[o + 1] = value[1]; f[o + 2] = value[2];
    } else {
      f[o] = value; f[o + 1] = value; f[o + 2] = value;
    }
  }
  return f;
}

function px(out, w, x, y) {
  const o = (y * w + x) * 4;
  return [out[o], out[o + 1], out[o + 2], out[o + 3]];
}

function assertBlack(out, w, h) {
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) assert.deepEqual(px(out, w, x, y), [0, 0, 0, 255]);
  }
}

test('first frame is an opaque black baseline and a static scene stays black', () => {
  const p = createMotionTrails(3, 2);
  const scene = frame(3, 2, {4: 255});
  const first = p.process(scene);
  assert.ok(first instanceof Uint8ClampedArray);
  assert.equal(first.length, 3 * 2 * 4);
  assertBlack([...first], 3, 2);
  // Same scene again: still no motion (paired positive case is the moved test).
  assertBlack([...p.process(scene, {})], 3, 2);
});

test('moved pixels light up spectrally while unmoved pixels stay black', () => {
  const p = createMotionTrails(4, 1);
  p.process(frame(4, 1));
  const out = p.process(frame(4, 1, {0: 255, 1: 128, 2: 32}));
  // Full contrast: bright silver-blue.
  assert.deepEqual(px(out, 4, 0, 0), [235, 242, 255, 255]);
  // Mid contrast: cyan dominant.
  const mid = px(out, 4, 1, 0);
  assert.ok(mid[2] >= mid[1] && mid[1] > mid[0] && mid[0] > 0, `mid=${mid}`);
  assert.equal(mid[3], 255);
  // Small (supra-threshold) contrast: violet dominant (b > r > g), still visible.
  const small = px(out, 4, 2, 0);
  assert.ok(small[2] > small[0] && small[0] >= small[1] && small[2] > 20, `small=${small}`);
  assert.equal(small[3], 255);
  // Unmoved pixel stays opaque black.
  assert.deepEqual(px(out, 4, 3, 0), [0, 0, 0, 255]);
});

test('threshold gates small changes and clamps to 0..255', () => {
  const p = createMotionTrails(2, 1);
  p.process(frame(2, 1));
  // Diff 20 <= default threshold 24: black. Then jump proves the gate is live.
  assertBlack([...p.process(frame(2, 1, {0: 20}))], 2, 1);
  const lit = p.process(frame(2, 1, {0: 220}));
  assert.notDeepEqual(px(lit, 2, 0, 0).slice(0, 3), [0, 0, 0]);

  const q = createMotionTrails(1, 1);
  q.process(frame(1, 1));
  // threshold=255: even a 0->255 jump is not > threshold.
  assertBlack([...q.process(frame(1, 1, {0: 255}), {threshold: 255})], 1, 1);
  // Previous is now white; jump back to black under threshold 999 (clamped to 255): black.
  assertBlack([...q.process(frame(1, 1), {threshold: 999})], 1, 1);
  // threshold below 0 clamps to 0: a diff of 1 lights the pixel.
  const faint = q.process(frame(1, 1, {0: 1}), {threshold: -5});
  assert.ok(px(faint, 1, 0, 0)[2] > 0, `faint=${px(faint, 1, 0, 0)}`);
});

test('trails decay each static frame, persist at decay 1, and clear at decay 0', () => {
  const p = createMotionTrails(1, 1);
  p.process(frame(1, 1));
  const fresh = [...px(p.process(frame(1, 1, {0: 255})), 1, 0, 0)];
  assert.deepEqual(fresh, [235, 242, 255, 255]);
  const still1 = px(p.process(frame(1, 1, {0: 255}), {decay: 0.5}), 1, 0, 0);
  const still2 = px(p.process(frame(1, 1, {0: 255}), {decay: 0.5}), 1, 0, 0);
  const sum = (a) => a[0] + a[1] + a[2];
  assert.ok(sum(still1) < sum(fresh) && sum(still1) > 0, `still1=${still1}`);
  assert.ok(sum(still2) < sum(still1) && sum(still2) > 0, `still2=${still2}`);
  // decay 0 clears immediately on the next static frame.
  assertBlack([...p.process(frame(1, 1, {0: 255}), {decay: 0})], 1, 1);
  // Long default decay eventually fades a trail fully to black.
  const q = createMotionTrails(1, 1);
  q.process(frame(1, 1));
  q.process(frame(1, 1, {0: 255}));
  let last;
  for (let i = 0; i < 200; i++) last = q.process(frame(1, 1, {0: 255}));
  assertBlack(last, 1, 1);

  const r = createMotionTrails(1, 1);
  r.process(frame(1, 1));
  const lit = [...px(r.process(frame(1, 1, {0: 255})), 1, 0, 0)];
  for (let i = 0; i < 5; i++) r.process(frame(1, 1, {0: 255}), {decay: 1});
  const held = px(r.process(frame(1, 1, {0: 255}), {decay: 1}), 1, 0, 0);
  assert.deepEqual(held, lit);
  // decay above 1 clamps to 1 (still held), below 0 clamps to 0 (clears).
  r.process(frame(1, 1, {0: 255}), {decay: 7});
  assertBlack([...r.process(frame(1, 1, {0: 255}), {decay: -2})], 1, 1);
});

test('reset clears previous frame and trails, then re-baselines', () => {
  const p = createMotionTrails(2, 1);
  p.process(frame(2, 1));
  const lit = p.process(frame(2, 1, {0: 255}));
  assert.notDeepEqual(px(lit, 2, 0, 0).slice(0, 3), [0, 0, 0]);
  p.reset();
  // First frame after reset re-baselines: the white scene itself shows no motion.
  assertBlack([...p.process(frame(2, 1, {0: 255}))], 2, 1);
  // Same scene again: still black, proving the old trail was cleared (not just masked).
  assertBlack([...p.process(frame(2, 1, {0: 255}))], 2, 1);
  // A subsequent real change lights up again.
  const again = p.process(frame(2, 1));
  assert.deepEqual(px(again, 2, 0, 0), [235, 242, 255, 255]);
});

test('input is never mutated and the output buffer is reused and fully overwritten', () => {
  const p = createMotionTrails(3, 1);
  const a = frame(3, 1, {1: 90});
  const aCopy = [...a];
  const out1 = p.process(a);
  const out2 = p.process(frame(3, 1, {1: 200, 2: 255}));
  assert.strictEqual(out1, out2);
  assert.equal(out1.length, 12);
  assert.deepEqual([...a], aCopy);
  // Scribbling on the reused output must not poison the next frame.
  out1.fill(99);
  const out3 = p.process(frame(3, 1, {1: 200, 2: 255}));
  assert.strictEqual(out3, out1);
  // Untouched pixel is overwritten back to black; trailed pixels are
  // rewritten with their (decayed) trail, never left as scribble.
  assert.deepEqual(px(out3, 3, 0, 0), [0, 0, 0, 255]);
  assert.notDeepEqual(px(out3, 3, 1, 0), [99, 99, 99, 99]);
  assert.equal(px(out3, 3, 1, 0)[3], 255);
});

test('invalid dimensions and frame sizes are rejected', () => {
  for (const [w, h] of [[0, 1], [1, 0], [-1, 2], [2, -3], [1.5, 2], [NaN, 2], [2, undefined], ['2', 2]]) {
    assert.throws(() => createMotionTrails(w, h), RangeError, `w=${w} h=${h}`);
  }
  const p = createMotionTrails(2, 2);
  assert.throws(() => p.process(new Uint8ClampedArray(3)), RangeError);
  assert.throws(() => p.process(new Uint8ClampedArray(17)), RangeError);
  assert.throws(() => p.process(null), RangeError);
  // A rejected frame does not corrupt the processor: it still baselines correctly.
  const out = p.process(frame(2, 2, {0: 255}));
  assertBlack([...out], 2, 2);
});
