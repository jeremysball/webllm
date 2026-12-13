import assert from 'node:assert/strict';
import test from 'node:test';
import {cachedInt4} from '../public/onnx-int4-source.js';
import {packedManifest} from '../public/onnx-packed-source.js';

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
