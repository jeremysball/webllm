import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  acquireGGUF, GGUFCatalogSizeMismatch,
} from '../public/components/prepare-gguf.ts';

const source = {
  url: 'https://models.test/k2.gguf', bytes: 1000, name: 'K2 Test',
};

// Faithful-enough wllama 4.0.0 semantics: getModels only returns
// entries whose internal validate() is valid; downloadModel returns
// a valid same-URL cache entry without fetching, whatever its size;
// only remove() clears the way for a fresh download.
function world(cachedSize) {
  const calls = [];
  let store = cachedSize === undefined ? null :
    { url: source.url, size: cachedSize };
  const modelFor = entry => ({
    url: entry.url,
    size: entry.size,
    mmprojUrl: undefined, draftUrl: undefined, loraUrls: [],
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
      getModels: async () => {
        calls.push('getModels');
        return store ? [modelFor(store)] : [];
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
    assert.deepEqual(calls, ['getModels', 'remove', 'downloadModel']);
  });

test('a compatible cache entry is returned without remove or download',
  async () => {
    const { calls, manager } = world(source.bytes);
    const model = await acquireGGUF(manager, source,
      new AbortController().signal, () => {});
    assert.equal(model.size, source.bytes);
    assert.deepEqual(calls, ['getModels']);
  });

test('a missing entry downloads fresh', async () => {
  const { calls, manager } = world(undefined);
  const model = await acquireGGUF(manager, source,
    new AbortController().signal, () => {});
  assert.equal(model.size, source.bytes);
  assert.deepEqual(calls, ['getModels', 'downloadModel']);
});

test('a download that stays catalog-wrong fails with recovery guidance',
  async () => {
    const { manager } = world(999);
    manager.downloadModel = async ({ url }) => ({
      url, size: 999, mmprojUrl: undefined, draftUrl: undefined,
      loraUrls: [], files: [{}], validate: () => 'valid',
      remove: async () => {},
    });
    await assert.rejects(
      acquireGGUF(manager, source, new AbortController().signal, () => {}),
      GGUFCatalogSizeMismatch);
  });
