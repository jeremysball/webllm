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

test('verified GGUF entries carry pinned artifact and template hashes', () => {
  const byId = new Map(models.map(entry => [entry.id, entry]));
  const sha = /^[0-9a-f]{64}$/u;
  for (const id of ['0.9B/1B-Q4_K_M', '0.9B/1B-Q8_0',
    'qwen-coder-1.5b', 'llama-3.2-3b', 'qwen3-4b']) {
    assert.match(byId.get(id).artifactSha256, sha, id);
    assert.match(byId.get(id).templateSha256, sha, id);
    assert.match(byId.get(id).quantization, /^Q\d/u, id);
  }
  assert.equal(byId.get('0.9B/1B-Q4_K_M').artifactSha256,
    '78bff592aeba235c767c93a0bda5870d5a4a8dca21c2a2d502930dd3078c79f2');
  for (const id of ['3.7B/4B-Q4_K_M', '7B/7B-Q4_K_M']) {
    assert.match(byId.get(id).xet.sha256, sha, id);
    assert.equal(byId.get(id).templateSha256, undefined, id);
  }
});

test('modelSize formats gigabyte sizes with two decimals', () => {
  assert.equal(modelSize(1000000000), '1.00 GB');
  assert.equal(modelSize(2158123700), '2.16 GB');
});
