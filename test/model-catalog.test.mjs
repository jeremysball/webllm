import assert from 'node:assert/strict';
import test from 'node:test';
import { modelSize } from '../public/model-catalog.js';

test('modelSize formats sub-gigabyte sizes in rounded MB', () => {
  assert.equal(modelSize(0), '0 MB');
  assert.equal(modelSize(666184064), '666 MB');
  assert.equal(modelSize(999999999), '1000 MB');
});

test('modelSize formats gigabyte sizes with two decimals', () => {
  assert.equal(modelSize(1000000000), '1.00 GB');
  assert.equal(modelSize(2158123700), '2.16 GB');
});
