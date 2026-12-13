import assert from 'node:assert/strict';
import { test } from 'node:test';
import { models } from '../public/model-catalog.js';
import {
  restoreRuntime, runtimeBackendName, runtimeCapabilities, supportedRuntime,
} from '../public/components/runtime-picker-options.ts';

const none = { webnn: false, webgpu: false };
const webnnOnly = { webnn: true, webgpu: false };
const webgpuOnly = { webnn: false, webgpu: true };
const both = { webnn: true, webgpu: true };
const safe = { model: '0.9B/1B-Q4_K_M', backend: 'cpu' };
const genericNotice = 'Saved model choice unavailable. ' +
  'Using K2 Horizon 0.9B Q4 on CPU instead. Your saved choice is unchanged.';

function saved(model, backend) {
  return JSON.stringify({ model, backend });
}

// supportedRuntime

test('supportedRuntime returns a valid GGUF CPU preference verbatim', () => {
  assert.deepEqual(
    supportedRuntime(models, { model: 'qwen-coder-1.5b', backend: 'cpu' }, none),
    { model: 'qwen-coder-1.5b', backend: 'cpu' });
});

test('supportedRuntime honors WebGPU presence for GGUF gpu', () => {
  const value = { model: 'llama-3.2-3b', backend: 'gpu' };
  assert.deepEqual(supportedRuntime(models, value, webgpuOnly),
    { model: 'llama-3.2-3b', backend: 'gpu' });
  assert.equal(supportedRuntime(models, value, none), undefined);
  assert.equal(supportedRuntime(models, value, webnnOnly), undefined);
});

test('supportedRuntime honors WebNN presence for the FP16 ONNX model', () => {
  const value = { model: 'k2-onnx', backend: 'webnn' };
  assert.deepEqual(supportedRuntime(models, value, webnnOnly),
    { model: 'k2-onnx', backend: 'webnn' });
  assert.equal(supportedRuntime(models, value, none), undefined);
  assert.equal(supportedRuntime(models, value, webgpuOnly), undefined);
});

test('supportedRuntime allows ONNX CPU FP16 with neither API present', () => {
  const value = { model: 'k2-onnx', backend: 'onnx-cpu' };
  assert.deepEqual(supportedRuntime(models, value, none),
    { model: 'k2-onnx', backend: 'onnx-cpu' });
  assert.deepEqual(supportedRuntime(models, value, both),
    { model: 'k2-onnx', backend: 'onnx-cpu' });
  // The GGUF CPU backend is a different selection from ONNX CPU.
  assert.deepEqual(
    supportedRuntime(models, { model: '0.9B/1B-Q4_K_M', backend: 'cpu' }, none),
    safe);
});

test('supportedRuntime requires WebNN for the INT4 entry and rejects cpu for it', () => {
  const value = { model: 'k2-onnx-int4', backend: 'webnn' };
  assert.deepEqual(supportedRuntime(models, value, webnnOnly), value);
  assert.equal(supportedRuntime(models, value, none), undefined);
  assert.equal(
    supportedRuntime(models, { model: 'k2-onnx-int4', backend: 'cpu' }, both),
    undefined);
  assert.equal(
    supportedRuntime(models, { model: 'k2-onnx-int4', backend: 'onnx-cpu' }, both),
    undefined);
});

test('supportedRuntime rejects a GGUF model on the WebNN backend', () => {
  assert.deepEqual(
    supportedRuntime(models, { model: 'qwen-coder-1.5b', backend: 'cpu' }, both),
    { model: 'qwen-coder-1.5b', backend: 'cpu' });
  assert.equal(
    supportedRuntime(models, { model: 'qwen-coder-1.5b', backend: 'webnn' }, both),
    undefined);
  assert.equal(
    supportedRuntime(models, { model: 'qwen-coder-1.5b', backend: 'onnx-cpu' }, both),
    undefined);
});

test('supportedRuntime rejects unknown models and backends', () => {
  assert.deepEqual(
    supportedRuntime(models, { model: 'qwen3-4b', backend: 'gpu' }, webgpuOnly),
    { model: 'qwen3-4b', backend: 'gpu' });
  assert.equal(
    supportedRuntime(models, { model: 'no-such-model', backend: 'cpu' }, both),
    undefined);
  assert.equal(
    supportedRuntime(models, { model: 'qwen3-4b', backend: 'tpu' }, both),
    undefined);
  assert.equal(
    supportedRuntime(models, { model: 'qwen3-4b', backend: 'GPU' }, both),
    undefined);
});

test('supportedRuntime rejects malformed preferences and strips extra fields', () => {
  assert.deepEqual(
    supportedRuntime(models,
      { model: 'qwen-coder-1.5b', backend: 'cpu', extra: 1 }, none),
    { model: 'qwen-coder-1.5b', backend: 'cpu' });
  for (const value of [null, undefined, 'qwen-coder-1.5b', 42, true, [], {},
    { model: 'qwen-coder-1.5b' }, { backend: 'cpu' },
    { model: 42, backend: 'cpu' }, { model: 'qwen-coder-1.5b', backend: 42 }]) {
    assert.equal(supportedRuntime(models, value, both), undefined, String(value));
  }
});

// restoreRuntime: no saved preference

test('restoreRuntime with no saved preference defaults to FP16 WebNN when available', () => {
  assert.deepEqual(restoreRuntime(models, null, webnnOnly),
    { selection: { model: 'k2-onnx', backend: 'webnn' }, notice: null });
  assert.deepEqual(restoreRuntime(models, null, both),
    { selection: { model: 'k2-onnx', backend: 'webnn' }, notice: null });
});

test('restoreRuntime with no saved preference defaults to GGUF Q4 CPU without WebNN', () => {
  assert.deepEqual(restoreRuntime(models, null, none),
    { selection: safe, notice: null });
  assert.deepEqual(restoreRuntime(models, null, webgpuOnly),
    { selection: safe, notice: null });
});

// restoreRuntime: valid saved preferences

test('restoreRuntime restores a valid saved GGUF preference with no notice', () => {
  const restored = restoreRuntime(models, saved('qwen-coder-1.5b', 'cpu'), none);
  assert.deepEqual(restored, {
    selection: { model: 'qwen-coder-1.5b', backend: 'cpu' }, notice: null,
  });
  // A restored selection round-trips as the next saved preference.
  assert.deepEqual(
    restoreRuntime(models, saved(restored.selection.model, restored.selection.backend), both),
    restored);
});

test('restoreRuntime restores valid ONNX single-precision selections', () => {
  assert.deepEqual(restoreRuntime(models, saved('k2-onnx', 'webnn'), webnnOnly),
    { selection: { model: 'k2-onnx', backend: 'webnn' }, notice: null });
  assert.deepEqual(restoreRuntime(models, saved('k2-onnx', 'onnx-cpu'), none),
    { selection: { model: 'k2-onnx', backend: 'onnx-cpu' }, notice: null });
  assert.deepEqual(restoreRuntime(models, saved('k2-onnx-int4', 'webnn'), webnnOnly),
    { selection: { model: 'k2-onnx-int4', backend: 'webnn' }, notice: null });
});

test('restoreRuntime restores a valid saved WebGPU GGUF preference', () => {
  assert.deepEqual(restoreRuntime(models, saved('llama-3.2-3b', 'gpu'), webgpuOnly),
    { selection: { model: 'llama-3.2-3b', backend: 'gpu' }, notice: null });
});

test('restoreRuntime ignores extra fields in a valid saved preference', () => {
  const text = JSON.stringify({ model: 'qwen3-4b', backend: 'cpu', extra: 1 });
  assert.deepEqual(restoreRuntime(models, text, none),
    { selection: { model: 'qwen3-4b', backend: 'cpu' }, notice: null });
});

// restoreRuntime: saved preference unavailable on this device

test('restoreRuntime falls back with a WebNN reason when WebNN is unavailable', () => {
  assert.deepEqual(restoreRuntime(models, saved('k2-onnx', 'webnn'), none), {
    selection: safe,
    notice: 'Saved model choice unavailable. WebNN API unavailable. ' +
      'Using K2 Horizon 0.9B Q4 on CPU instead. Your saved choice is unchanged.',
  });
  // The same saved choice restores cleanly on a WebNN device.
  assert.deepEqual(restoreRuntime(models, saved('k2-onnx', 'webnn'), webnnOnly),
    { selection: { model: 'k2-onnx', backend: 'webnn' }, notice: null });
});

test('restoreRuntime falls back with a WebGPU reason when WebGPU is unavailable', () => {
  assert.deepEqual(restoreRuntime(models, saved('llama-3.2-3b', 'gpu'), none), {
    selection: safe,
    notice: 'Saved model choice unavailable. WebGPU API unavailable. ' +
      'Using K2 Horizon 0.9B Q4 on CPU instead. Your saved choice is unchanged.',
  });
  assert.deepEqual(restoreRuntime(models, saved('llama-3.2-3b', 'gpu'), webgpuOnly),
    { selection: { model: 'llama-3.2-3b', backend: 'gpu' }, notice: null });
});

test('restoreRuntime falls back generically for a GGUF saved on WebNN', () => {
  // The GGUF entry does not offer WebNN, so the saved pair is unsupported
  // even though WebNN itself is available; no backend reason is appended.
  assert.deepEqual(restoreRuntime(models, saved('qwen-coder-1.5b', 'webnn'), both),
    { selection: safe, notice: genericNotice });
  assert.deepEqual(restoreRuntime(models, saved('qwen-coder-1.5b', 'cpu'), both),
    { selection: { model: 'qwen-coder-1.5b', backend: 'cpu' }, notice: null });
});

test('restoreRuntime falls back generically for INT4 saved on a CPU backend', () => {
  assert.deepEqual(restoreRuntime(models, saved('k2-onnx-int4', 'cpu'), both),
    { selection: safe, notice: genericNotice });
  assert.deepEqual(restoreRuntime(models, saved('k2-onnx-int4', 'webnn'), both),
    { selection: { model: 'k2-onnx-int4', backend: 'webnn' }, notice: null });
});

test('restoreRuntime falls back generically for unknown model or backend', () => {
  assert.deepEqual(restoreRuntime(models, saved('no-such-model', 'cpu'), both),
    { selection: safe, notice: genericNotice });
  assert.deepEqual(restoreRuntime(models, saved('qwen3-4b', 'tpu'), both),
    { selection: safe, notice: genericNotice });
  assert.deepEqual(restoreRuntime(models, saved('qwen3-4b', 'cpu'), both),
    { selection: { model: 'qwen3-4b', backend: 'cpu' }, notice: null });
});

// restoreRuntime: missing or corrupt saved preference

test('restoreRuntime falls back with a notice for corrupt saved JSON', () => {
  assert.deepEqual(restoreRuntime(models, 'not json{', both),
    { selection: safe, notice: genericNotice });
  assert.deepEqual(restoreRuntime(models, '', both),
    { selection: safe, notice: genericNotice });
  assert.deepEqual(restoreRuntime(models, saved('qwen3-4b', 'cpu'), both),
    { selection: { model: 'qwen3-4b', backend: 'cpu' }, notice: null });
});

test('restoreRuntime falls back with a notice for non-preference saved JSON', () => {
  for (const text of ['null', '42', '"qwen3-4b"', '[]', '{}',
    '{"model":"qwen3-4b"}', '{"backend":"cpu"}',
    '{"model":42,"backend":"cpu"}', '{"model":"qwen3-4b","backend":42}']) {
    assert.deepEqual(restoreRuntime(models, text, both),
      { selection: safe, notice: genericNotice }, text);
  }
  // An actual missing preference (null, not the string) has no notice.
  assert.deepEqual(restoreRuntime(models, null, none),
    { selection: safe, notice: null });
});

// runtimeBackendName and runtimeCapabilities

test('runtimeBackendName names every backend', () => {
  assert.equal(runtimeBackendName('webnn'), 'WebNN (request NPU)');
  assert.equal(runtimeBackendName('cpu'), 'GGUF CPU (Wasm)');
  assert.equal(runtimeBackendName('gpu'), 'WebGPU');
  assert.equal(runtimeBackendName('onnx-cpu'), 'ONNX CPU (Wasm, experimental)');
});

test('runtimeCapabilities detects callable ml and gpu surfaces only', () => {
  const capable = {
    ml: { createContext() {} }, gpu: { requestAdapter() {} },
  };
  assert.deepEqual(runtimeCapabilities(capable),
    { webnn: true, webgpu: true });
  assert.deepEqual(runtimeCapabilities({ ml: capable.ml }),
    { webnn: true, webgpu: false });
  assert.deepEqual(runtimeCapabilities({ gpu: capable.gpu }),
    { webnn: false, webgpu: true });
  for (const browser of [null, undefined, 'browser', 42, {},
    { ml: {}, gpu: {} },
    { ml: { createContext: 'yes' }, gpu: { requestAdapter: 1 } },
    { ml: null, gpu: null }]) {
    assert.deepEqual(runtimeCapabilities(browser),
      { webnn: false, webgpu: false }, String(browser));
  }
});
