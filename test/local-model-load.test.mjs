import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  localModelDecision, localModelLoadOptions, missingChatTemplateError,
  webgpuAdapterError,
} from '../public/components/local-model-load.ts';

test('local model decision loads when nothing is loaded yet', () => {
  assert.deepEqual(localModelDecision(undefined, 'gpu', 'model-a'), {
    modelKey: 'gpu/model-a',
    statusText: 'Checking model cache…',
    needsLoad: true,
    needsEviction: false,
  });
});

test('local model decision reuses the same model on the same backend', () => {
  assert.deepEqual(localModelDecision('gpu/model-a', 'gpu', 'model-a'), {
    modelKey: 'gpu/model-a',
    statusText: 'Starting the local run…',
    needsLoad: false,
    needsEviction: false,
  });
});

test('local model decision evicts a different loaded model', () => {
  assert.deepEqual(localModelDecision('gpu/model-a', 'gpu', 'model-b'), {
    modelKey: 'gpu/model-b',
    statusText: 'Checking model cache…',
    needsLoad: true,
    needsEviction: true,
  });
});

test('local model decision evicts on a backend switch for one model', () => {
  assert.deepEqual(localModelDecision('cpu/model-a', 'gpu', 'model-a'), {
    modelKey: 'gpu/model-a',
    statusText: 'Checking model cache…',
    needsLoad: true,
    needsEviction: true,
  });
  assert.deepEqual(localModelDecision('gpu/model-a', 'cpu', 'model-a'), {
    modelKey: 'cpu/model-a',
    statusText: 'Checking model cache…',
    needsLoad: true,
    needsEviction: true,
  });
});

test('load options pin context and jinja for a K2 model on CPU', () => {
  const entry = {
    id: '0.9B/1B-Q4_K_M', name: 'K2 Horizon 0.9B Q4', contextTokens: 8192,
  };
  assert.deepEqual(localModelLoadOptions(entry, 'cpu'), {
    n_ctx: 8192,
    jinja: true,
    default_template_kwargs: { reasoning_effort: 'low' },
    n_gpu_layers: 0,
  });
});

test('load options omit GPU layers off CPU and kwargs off K2 names', () => {
  const k2 = {
    id: 'k2', name: 'K2 Horizon 0.9B Q4', contextTokens: 4096,
  };
  const other = {
    id: 'qwen', name: 'Qwen2.5-Coder 1.5B Instruct Q4',
    contextTokens: 4096,
  };
  assert.deepEqual(localModelLoadOptions(k2, 'gpu'), {
    n_ctx: 4096,
    jinja: true,
    default_template_kwargs: { reasoning_effort: 'low' },
  });
  assert.deepEqual(localModelLoadOptions(other, 'cpu'), {
    n_ctx: 4096,
    jinja: true,
    n_gpu_layers: 0,
  });
  assert.deepEqual(localModelLoadOptions(other, 'gpu'), {
    n_ctx: 4096,
    jinja: true,
  });
  assert.deepEqual(localModelLoadOptions(
    { id: 'x', name: 'k2 horizon lowercase', contextTokens: 4096 }, 'gpu'), {
    n_ctx: 4096,
    jinja: true,
  });
});

test('webgpu adapter error fires only for gpu without an adapter', () => {
  assert.equal(webgpuAdapterError('gpu', false),
    'No WebGPU adapter is available. Select CPU (Wasm).');
  assert.equal(webgpuAdapterError('gpu', true), null);
  assert.equal(webgpuAdapterError('cpu', false), null);
  assert.equal(webgpuAdapterError('webnn', false), null);
});

test('missing chat template error names the model or stays null', () => {
  assert.equal(missingChatTemplateError('Llama 3.2 3B Instruct Q4', null),
    'Llama 3.2 3B Instruct Q4 has no embedded chat template. ' +
    'Select another model.');
  assert.equal(missingChatTemplateError('Model B', ''),
    'Model B has no embedded chat template. Select another model.');
  assert.equal(missingChatTemplateError('Model B', '{% for m in messages %}'),
    null);
});
