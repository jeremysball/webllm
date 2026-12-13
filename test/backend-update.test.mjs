import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  backendUpdate, isOnnxBackend,
} from '../public/components/backend-update.ts';

const fp16 = { id: 'k2-onnx', name: 'K2 Horizon FP16' };
const q4 = { id: '0.9B/1B-Q4_K_M', name: 'K2 Horizon Q4' };
const catalog = [fp16, q4];

test('isOnnxBackend recognizes only the ONNX backends', () => {
  assert.equal(isOnnxBackend('webnn'), true);
  assert.equal(isOnnxBackend('onnx-cpu'), true);
  for (const backend of ['cpu', 'gpu', '', 'onnx', 'WEBNN', 'webnn ']) {
    assert.equal(isOnnxBackend(backend), false, backend);
  }
});

test('changed ONNX selection disables generation controls and persists', () => {
  const update = backendUpdate(catalog,
    { model: 'k2-onnx', backend: 'webnn' }, true);
  assert.equal(update.entry, fp16);
  assert.equal(update.generationDisabled, true);
  assert.equal(update.onnxPanelHidden, false);
  assert.equal(update.summary,
    'K2 Horizon FP16 · WebNN (request NPU)');
  assert.equal(update.preference,
    '{"model":"k2-onnx","backend":"webnn"}');
});

test('changed GGUF selection leaves controls enabled and hides panel', () => {
  const cpu = backendUpdate(catalog,
    { model: '0.9B/1B-Q4_K_M', backend: 'cpu' }, true);
  assert.equal(cpu.entry, q4);
  assert.equal(cpu.generationDisabled, false);
  assert.equal(cpu.onnxPanelHidden, true);
  assert.equal(cpu.summary, 'K2 Horizon Q4 · GGUF CPU (Wasm)');
  assert.equal(cpu.preference,
    '{"model":"0.9B/1B-Q4_K_M","backend":"cpu"}');

  const gpu = backendUpdate(catalog,
    { model: '0.9B/1B-Q4_K_M', backend: 'gpu' }, true);
  assert.equal(gpu.generationDisabled, false);
  assert.equal(gpu.onnxPanelHidden, true);
  assert.equal(gpu.summary, 'K2 Horizon Q4 · WebGPU');
});

test('ONNX CPU counts as ONNX for controls and panel', () => {
  const update = backendUpdate(catalog,
    { model: 'k2-onnx', backend: 'onnx-cpu' }, true);
  assert.equal(update.generationDisabled, true);
  assert.equal(update.onnxPanelHidden, false);
  assert.equal(update.summary,
    'K2 Horizon FP16 · ONNX CPU (Wasm, experimental)');
});

test('unchanged selection produces no preference to persist', () => {
  for (const changed of [false, undefined]) {
    const update = backendUpdate(catalog,
      { model: 'k2-onnx', backend: 'webnn' }, changed);
    assert.equal(update.entry, fp16);
    assert.equal(update.preference, undefined);
    assert.equal(update.generationDisabled, true);
    assert.equal(update.onnxPanelHidden, false);
  }
});

test('unknown model yields no update in either mode', () => {
  for (const changed of [true, false]) {
    assert.equal(backendUpdate(catalog,
      { model: 'no-such-model', backend: 'cpu' }, changed), undefined);
  }
  assert.equal(backendUpdate([],
    { model: 'k2-onnx', backend: 'webnn' }, true), undefined);
});
