import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createEdgeSketch } from '../public/vision-edges.js';

const BLACK = [0, 0, 0, 255];
const EDGE = [174, 207, 214, 255];

function frame(width, height, grayAt) {
  const rgba = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const v = grayAt(x, y);
      const o = (y * width + x) * 4;
      rgba[o] = v;
      rgba[o + 1] = v;
      rgba[o + 2] = v;
      rgba[o + 3] = 255;
    }
  }
  return rgba;
}

function pixel(buffer, width, x, y) {
  const o = (y * width + x) * 4;
  return [...buffer.slice(o, o + 4)];
}

const verticalEdge = () => frame(5, 5, (x) => (x >= 3 ? 255 : 0));
const horizontalEdge = () => frame(5, 5, (_x, y) => (y >= 3 ? 255 : 0));

function assertAllBlack(buffer, width, height) {
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      assert.deepEqual(pixel(buffer, width, x, y), BLACK, `pixel ${x},${y}`);
    }
  }
}

test('flat frame is opaque black everywhere', () => {
  const sketch = createEdgeSketch(5, 5);
  const primed = sketch.process(verticalEdge());
  assert.deepEqual(pixel(primed, 5, 2, 2), EDGE);

  const out = sketch.process(frame(5, 5, () => 128));
  assertAllBlack(out, 5, 5);
});

test('vertical step edge is drawn on both sides of the boundary', () => {
  const sketch = createEdgeSketch(5, 5);
  const out = sketch.process(verticalEdge());
  assert.deepEqual(pixel(out, 5, 2, 2), EDGE);
  assert.deepEqual(pixel(out, 5, 3, 2), EDGE);
  assert.deepEqual(pixel(out, 5, 1, 2), BLACK);
});

test('horizontal step edge is drawn on both sides of the boundary', () => {
  const sketch = createEdgeSketch(5, 5);
  const out = sketch.process(horizontalEdge());
  assert.deepEqual(pixel(out, 5, 2, 2), EDGE);
  assert.deepEqual(pixel(out, 5, 2, 3), EDGE);
  assert.deepEqual(pixel(out, 5, 2, 1), BLACK);
});

test('threshold controls whether a weak edge is drawn', () => {
  const sketch = createEdgeSketch(5, 5);
  // 0 -> 64 step: Sobel magnitude is 4 * 64 = 256 at the boundary.
  const weak = frame(5, 5, (x) => (x >= 3 ? 64 : 0));

  const shown = sketch.process(weak);
  assert.deepEqual(pixel(shown, 5, 2, 2), EDGE);

  const hidden = sketch.process(weak, { threshold: 300 });
  assert.deepEqual(pixel(hidden, 5, 2, 2), BLACK);
});

test('magnitude equal to the threshold is not an edge', () => {
  const sketch = createEdgeSketch(5, 5);
  // 0 -> 20 step: Sobel magnitude is 4 * 20 = 80 at the boundary.
  const faint = frame(5, 5, (x) => (x >= 3 ? 20 : 0));

  const shown = sketch.process(faint, { threshold: 79 });
  assert.deepEqual(pixel(shown, 5, 2, 2), EDGE);

  const hidden = sketch.process(faint, { threshold: 80 });
  assert.deepEqual(pixel(hidden, 5, 2, 2), BLACK);
});

test('reset clears the output to opaque black', () => {
  const sketch = createEdgeSketch(5, 5);
  const out = sketch.process(verticalEdge());
  assert.deepEqual(pixel(out, 5, 2, 2), EDGE);

  sketch.reset();
  assertAllBlack(out, 5, 5);

  const again = sketch.process(verticalEdge());
  assert.deepEqual(pixel(again, 5, 2, 2), EDGE);
});

test('borders stay opaque black where an edge meets them', () => {
  const sketch = createEdgeSketch(5, 5);
  const out = sketch.process(verticalEdge());
  assert.deepEqual(pixel(out, 5, 2, 2), EDGE);

  for (let i = 0; i < 5; i++) {
    assert.deepEqual(pixel(out, 5, i, 0), BLACK, `top border x=${i}`);
    assert.deepEqual(pixel(out, 5, i, 4), BLACK, `bottom border x=${i}`);
    assert.deepEqual(pixel(out, 5, 0, i), BLACK, `left border y=${i}`);
    assert.deepEqual(pixel(out, 5, 4, i), BLACK, `right border y=${i}`);
  }
});

test('input frame is not mutated', () => {
  const sketch = createEdgeSketch(5, 5);
  const input = verticalEdge();
  const snapshot = Uint8ClampedArray.from(input);

  const out = sketch.process(input);
  assert.deepEqual(pixel(out, 5, 2, 2), EDGE);
  assert.deepEqual(input, snapshot);
});

test('output buffer is reused across frames', () => {
  const sketch = createEdgeSketch(5, 5);
  const first = sketch.process(verticalEdge());
  assert.ok(first instanceof Uint8ClampedArray);
  assert.equal(first.length, 5 * 5 * 4);
  assert.deepEqual(pixel(first, 5, 2, 2), EDGE);

  const second = sketch.process(horizontalEdge());
  assert.equal(second, first);
  assert.deepEqual(pixel(second, 5, 2, 3), EDGE);
});

test('invalid dimensions are rejected at construction', () => {
  assert.throws(() => createEdgeSketch(0, 5), RangeError);
  assert.throws(() => createEdgeSketch(5, 0), RangeError);
  assert.throws(() => createEdgeSketch(-1, 5), RangeError);
  assert.throws(() => createEdgeSketch(2.5, 5), RangeError);
  assert.throws(() => createEdgeSketch(5, Number.NaN), RangeError);
});

test('a frame of the wrong size is rejected', () => {
  const sketch = createEdgeSketch(5, 5);
  assert.throws(() => sketch.process(new Uint8ClampedArray(4)), RangeError);
});
