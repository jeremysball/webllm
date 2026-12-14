import assert from 'node:assert/strict';
import test from 'node:test';
import { modelSize, models } from '../public/model-catalog.js';

test('modelSize formats sub-gigabyte sizes in rounded MB', () => {
  assert.equal(modelSize(0), '0 MB');
  assert.equal(modelSize(666184064), '666 MB');
  assert.equal(modelSize(999999999), '1000 MB');
});

test('only the unsupported K2 GGUF entries declare legacy low', () => {
  const byId = new Map(models.map(entry => [entry.id, entry]));
  for (const id of ['3.7B/4B-Q4_K_M', '7B/7B-Q4_K_M']) {
    assert.deepEqual(byId.get(id).defaultTemplateKwargs,
      { reasoning_effort: 'low' }, id);
    assert.equal(byId.get(id).thinking, undefined, id);
  }
  for (const id of ['0.9B/1B-Q4_K_M', '0.9B/1B-Q8_0',
    'qwen-coder-1.5b', 'llama-3.2-3b', 'qwen3-4b']) {
    assert.equal(byId.get(id).defaultTemplateKwargs, undefined, id);
  }
  assert.equal(byId.get('k2-onnx').defaultTemplateKwargs, undefined);
});

test('modelSize formats gigabyte sizes with two decimals', () => {
  assert.equal(modelSize(1000000000), '1.00 GB');
  assert.equal(modelSize(2158123700), '2.16 GB');
});
