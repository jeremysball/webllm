import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { layout, packQ4 } from '../public/onnx-int4-source.js';
import { selectRuntime } from '../public/model-catalog.js';

test('browser packs the real K2 value projection exactly as the native INT4 ONNX export', async () => {
  const name = 'model.model.layers.0.self_attn.v_proj.weight';
  const raw = await readFile(new URL('../onnx-export/k2-horizon-0.9b-fp16/' + name, import.meta.url));
  const signal = new AbortController().signal;
  const bytes = await packQ4(raw, signal);
  assert.equal(bytes.byteLength, raw.byteLength * 18 / 64);
  assert.equal(createHash('sha256').update(bytes).digest('hex'), layout.weights[name][2]);
  await assert.rejects(packQ4(raw, AbortSignal.abort()), { name: 'AbortError' });
});

test('an INT4 model selection and saved preference use WebNN', () => {
  for (const changed of ['model', undefined]) {
    const saved = selectRuntime({ model:'k2-onnx-int4', backend:'cpu' }, true, changed);
    assert.equal(saved.model.id, 'k2-onnx-int4');
    assert.equal(saved.backend, 'webnn');
  }
});
