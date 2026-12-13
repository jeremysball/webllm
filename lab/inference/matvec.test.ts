import assert from 'node:assert/strict';
import {test} from 'node:test';
import {matvec} from './matvec.ts';

function check(weights: Float32Array, input: Float32Array, expected: number[]) {
  const before = [weights.slice(), input.slice()];
  const actual = matvec(weights, input, expected.length, input.length);
  assert.deepEqual(actual, Float32Array.from(expected));
  assert.deepEqual([weights, input], before, 'inputs changed');
  assert.notEqual(actual.buffer, weights.buffer);
  assert.notEqual(actual.buffer, input.buffer);
  return actual;
}

test('two rows, three inputs', () => {
  check(Float32Array.of(1, 4, -1, 0, 2, 3), Float32Array.of(2, 3, 5), [9, 21]);
});

test('select each column with a unit vector', () => {
  const weights = Float32Array.of(1, -2, 3, 4, -5, 6);
  const first = check(weights, Float32Array.of(1, 0), [1, 3, -5]);
  check(weights, Float32Array.of(0, 1), [-2, 4, 6]);
  assert.deepEqual(first, Float32Array.of(1, 3, -5), 'result was reused');
});

test('one output with cancellation and fractional inputs', () => {
  check(Float32Array.of(2, -4, 1), Float32Array.of(0.5, 0.25, -3), [-3]);
});

test('one column with an offset into a larger weight file', () => {
  const file = Float32Array.of(42, 1.5, 0, -2, 42);
  check(file.subarray(1, 4), Float32Array.of(2), [3, 0, -4]);
});
