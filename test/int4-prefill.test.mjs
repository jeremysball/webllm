import assert from 'node:assert/strict';
import test from 'node:test';
import {cachedInt4, layout} from '../public/onnx-int4-source.js';
import {packedManifest} from '../public/onnx-packed-source.js';

import {
  createInt4Inputs, fillInt4Inputs,
} from '../public/components/int4-inputs.ts';

test('clean builds require all common INT4 assets in cache', async () => {
  const signal = new AbortController().signal;
  const source = {id: 'public'};
  const files = new Set(packedManifest.files.map(f => f.path));
  const missing = 'model.model.embed_tokens.weight';
  const cache = {
    match(key) {
      const path = key.pathname.split('/').at(-1);
      if (files.has(path)) return path;
    },
  };
  globalThis.document = {baseURI: 'https://example.org/webllm/'};
  globalThis.caches = {open: async () => cache};
  try {
    const read = await cachedInt4(source, [], signal);
    assert.equal(await read(missing), missing);
    assert.equal(await read('tokenizer.json'), 'tokenizer.json');
    files.delete(missing);
    assert.equal(await cachedInt4(source, [], signal), undefined);
  } finally {
    delete globalThis.document;
    delete globalThis.caches;
  }
});

test('prefill positions and causal attention match serial decode', () => {
  const rows = layout.prefillRows;
  const capacity = 128;
  const inputs = createInt4Inputs(rows, capacity);
  const single = createInt4Inputs(1, capacity);
  const weights = Uint16Array.from({length: 128 * 1536}, (_, i) =>
    1 + Math.floor(i / 1536));
  for (const length of [1, 3, 31, 32, 33, 37, 64, 95, 128]) {
    const tokens = Array.from({length}, (_, i) => i);
    let seen = 0;
    while (seen < length) {
      const count = fillInt4Inputs(inputs, layout, weights, tokens, seen, seen);
      assert.equal(count, (length - seen) % rows || rows);
      for (let row = 0; row < rows; row++) {
        const token = seen + count - rows + row;
        if (token >= 0) {
          fillInt4Inputs(single, layout, weights, [token], 0, token);
          for (const key of ['cos', 'sin', 'hidden']) {
            const n = single[key].length;
            assert.deepEqual(inputs[key].subarray(row*n, (row+1)*n),
              single[key]);
          }
          assert.equal(inputs.hidden[row * 1536], token + 1);
        }
        for (let group = 0; group < 4; group++) {
          const offset = (row * 4 + group) * capacity;
          const mask = inputs.mask.subarray(offset, offset + capacity);
          const end = capacity - rows + row;
          const start = token < 0 ? end : end - token;
          const expected = new Float16Array(capacity).fill(-65504);
          assert.deepEqual(mask, expected.fill(0, start, end + 1));
        }
      }
      seen += count;
    }
  }
});
