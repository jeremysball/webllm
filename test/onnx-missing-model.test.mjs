import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  manifestFromFolder, manifestFromMirror,
} from '../public/onnx-manifest.js';

// Regression for the Dec 13 first-send failure:
// "Cannot destructure property 'path' of 'undefined' as it is undefined."
// A clean-checkout build has an empty FP16 catalog (__ONNX_FILES__=[]);
// stageONNXFiles then returned a reader closure over an empty manifest
// and read('tokenizer.json') crashed destructuring undefined instead of
// failing closed with an actionable recovery message.
globalThis.document = {baseURI: 'http://127.0.0.1/wllama/'};
let cachedBytes = 0;
globalThis.caches = {
  open: async () => ({
    match: async () => (cachedBytes-- > 0 ? new Response('x') : undefined),
    put: async () => {},
  }),
};
const {stageONNXFiles} = await import('../public/onnx-source.js');
const source = {id: 'test-source', local: new Map()};
const signal = new AbortController().signal;

test('empty FP16 catalog fails closed with actionable recovery, not a destructure crash', async () => {
  await assert.rejects(
    stageONNXFiles(source, [], undefined, signal),
    error => {
      assert.ok(!(error instanceof TypeError),
        'must not surface the destructure TypeError: ' + error.message);
      assert.match(error.message, /Prepare model|not included in this build|missing/i);
      return true;
    });
});

test('folder source derives the manifest from the selected FP16 files', () => {
  const files = [
    {name: 'tokenizer_config.json', size: 3},
    {name: 'model.onnx', size: 100},
    {name: 'model.layers.0.weight', size: 50},
    {name: 'tokenizer.json', size: 10},
    {name: 'README.md', size: 999},
    {name: 'nested/model.onnx', size: 5},
  ];
  assert.deepEqual(manifestFromFolder(files), [
    {path: 'model.onnx', bytes: 100},
    {path: 'tokenizer.json', bytes: 10},
    {path: 'tokenizer_config.json', bytes: 3},
    {path: 'model.layers.0.weight', bytes: 50},
  ]);
  assert.throws(
    () => manifestFromFolder([{name: 'model.onnx', size: 1}]),
    /missing tokenizer\.json, tokenizer_config\.json/);
});

test('mirror manifest.json supplies path+bytes and validates core files', () => {
  const good = [
    {path: 'model.onnx', bytes: 100},
    {path: 'tokenizer.json', bytes: 10},
    {path: 'tokenizer_config.json', bytes: 3},
    {path: 'private.key', bytes: 1},
    {path: 'model.x.weight', bytes: 'big'},
  ];
  const expect = [
    {path: 'model.onnx', bytes: 100},
    {path: 'tokenizer.json', bytes: 10},
    {path: 'tokenizer_config.json', bytes: 3},
  ];
  assert.deepEqual(manifestFromMirror(good), expect);
  assert.deepEqual(manifestFromMirror({files: good}), expect);
  assert.throws(() => manifestFromMirror({nope: []}), /manifest\.json must be/);
  assert.throws(
    () => manifestFromMirror([{path: 'model.onnx', bytes: 1}]),
    /missing tokenizer\.json/);
});

test('folder Prepare stages files into the cache the reader consumes', async () => {
  const store = new Map();
  const realCaches = globalThis.caches;
  globalThis.caches = {
    open: async () => ({
      match: async (key) => {
        const hit = store.get(String(key.href ?? key));
        return hit ? new Response(hit) : undefined;
      },
      put: async (key, response) => {
        store.set(String(key.href ?? key), await response.text());
      },
    }),
  };
  try {
    const folder = new Map([
      ['model.onnx', new File(['MODEL'], 'model.onnx')],
      ['tokenizer.json', new File(['TOK'], 'tokenizer.json')],
      ['tokenizer_config.json', new File(['CFG'], 'tokenizer_config.json')],
    ]);
    const read = await stageONNXFiles(
      {id: 'local', local: folder}, [], undefined, signal);
    assert.equal(await (await read('model.onnx')).text(), 'MODEL');
    assert.equal(await (await read('tokenizer.json')).text(), 'TOK');
    assert.equal(store.size, 3);
    assert.ok([...store.keys()].some(
      (key) => key.includes('/local/5/model.onnx')), [...store.keys()]);
  } finally {
    globalThis.caches = realCaches;
  }
});

test('reader for a path outside the manifest fails closed naming the path', async () => {
  cachedBytes = 1;
  const read = await stageONNXFiles(source, [{path: 'model.onnx', bytes: 1}], undefined, signal);
  await assert.rejects(
    async () => read('tokenizer.json'),
    error => {
      assert.ok(!(error instanceof TypeError),
        'must not surface the destructure TypeError: ' + error.message);
      assert.match(error.message, /tokenizer\.json/);
      assert.match(error.message, /Prepare model|not part of this model/i);
      return true;
    });
});
