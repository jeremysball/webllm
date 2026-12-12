import assert from 'node:assert/strict';
import { test } from 'node:test';
import { acquireGGUF } from '../public/components/prepare-gguf.ts';

const source = {
  url: 'https://models.test/k2.gguf', bytes: 1000, name: 'K2 Test',
};

// Faithful-enough wllama 4.0.0 semantics: downloadModel returns a
// valid same-URL cache entry without fetching, whatever its size;
// only remove() clears the way for a fresh download.
function world(cachedSize) {
  const calls = [];
  let store = cachedSize === undefined ? null :
    { url: source.url, size: cachedSize };
  const modelFor = entry => ({
    url: entry.url,
    size: entry.size,
    files: [{}],
    validate: () => store?.url === entry.url &&
      store.size === entry.size ? 'valid' : 'invalid',
    remove: async () => {
      calls.push('remove');
      if (store?.url === entry.url) store = null;
    },
  });
  return {
    calls,
    manager: {
      getModelOrDownload: async ({ url }) => {
        calls.push('getModelOrDownload');
        return modelFor(store ?? { url, size: -1 });
      },
      downloadModel: async ({ url }) => {
        calls.push('downloadModel');
        if (store?.url === url) return modelFor(store);
        store = { url, size: source.bytes };
        return modelFor(store);
      },
    },
  };
}

test('a catalog-wrong valid cache entry is removed then re-downloaded',
  async () => {
    const { calls, manager } = world(999);
    const model = await acquireGGUF(manager, source,
      new AbortController().signal, () => {});
    assert.equal(model.size, source.bytes);
    assert.deepEqual(calls,
      ['getModelOrDownload', 'remove', 'downloadModel']);
  });

test('a compatible cache entry is returned without remove or download',
  async () => {
    const { calls, manager } = world(source.bytes);
    const model = await acquireGGUF(manager, source,
      new AbortController().signal, () => {});
    assert.equal(model.size, source.bytes);
    assert.deepEqual(calls, ['getModelOrDownload']);
  });

test('a missing entry downloads fresh after a no-op remove', async () => {
  const { calls, manager } = world(undefined);
  const model = await acquireGGUF(manager, source,
    new AbortController().signal, () => {});
  assert.equal(model.size, source.bytes);
  assert.deepEqual(calls,
    ['getModelOrDownload', 'remove', 'downloadModel']);
});

test('a download that stays catalog-wrong fails with recovery guidance',
  async () => {
    const { manager } = world(999);
    manager.downloadModel = async ({ url }) => ({
      url, size: 999, files: [{}], validate: () => 'valid',
      remove: async () => {},
    });
    await assert.rejects(
      acquireGGUF(manager, source, new AbortController().signal, () => {}),
      /incomplete after download/);
  });
