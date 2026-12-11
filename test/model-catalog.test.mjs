import assert from 'node:assert/strict';
import test from 'node:test';
import { selectRuntime } from '../public/model-catalog.js';

function preference({ backend, model }) {
  return { backend, model: model.id };
}

test('selecting a GGUF from WebNN switches to CPU and restores the same model on reload', () => {
  const initial = selectRuntime({}, true);
  assert.deepEqual(preference(initial), { backend: 'webnn', model: 'k2-onnx' });
  const alternative = selectRuntime({ backend: initial.backend, model: 'qwen-coder-1.5b' }, true, 'model');
  const saved = preference(alternative);
  assert.deepEqual(saved, { backend: 'cpu', model: 'qwen-coder-1.5b' });
  assert.deepEqual(preference(selectRuntime(saved, true)), saved);
  assert.deepEqual(preference(selectRuntime({ ...saved, backend: 'gpu' }, true, 'backend')),
    { model: saved.model, backend: 'gpu' });
});

test('switching to WebNN uses the local export; a browser without WebNN restores a CPU model instead', () => {
  const webnn = selectRuntime({ backend: 'webnn', model: 'llama-3.2-3b' }, true, 'backend');
  assert.deepEqual(preference(webnn), { backend: 'webnn', model: 'k2-onnx' });
  assert.deepEqual(preference(selectRuntime(preference(webnn), false)), { backend: 'cpu', model: '0.9B/1B-Q4_K_M' });
});

test('ONNX CPU uses exact FP16; GGUF CPU is a different selection', () => {
  const cpu = selectRuntime({backend:'onnx-cpu'}, false, 'backend');
  assert.deepEqual(preference(cpu), {model:'k2-onnx',backend:'onnx-cpu'});
  assert.deepEqual(preference(selectRuntime(preference(cpu), false)),
    {model:'k2-onnx',backend:'onnx-cpu'});
  assert.deepEqual(preference(selectRuntime({backend:'cpu'}, false,'backend')),
    {model:'0.9B/1B-Q4_K_M',backend:'cpu'});
});
