import assert from 'node:assert/strict';
import { test } from 'node:test';
import { CacheManager, ModelManager } from '@wllama/wllama';
import {
  GGUFCatalogSizeMismatch, prepareGGUF,
} from '../public/components/prepare-gguf.ts';
import { PreparationRun } from '../public/components/model-preparation.ts';

const url = 'https://models.test/model.gguf';
const expectedBytes = 100;

function storage() {
  const files = new Map([['user-notes', new Blob(['keep'])]]);
  const removed = [];
  return {
    files, removed,
    isSupported: () => true,
    read: async key => files.get(key) ?? null,
    async write(key, stream) {
      files.set(key, await new Response(stream).blob());
    },
    getSize: async key => files.get(key)?.size ?? -1,
    list: async () => [...files].map(([key, blob]) => ({key, size: blob.size})),
    async delete(key) { removed.push(key); files.delete(key); },
  };
}

function run() {
  return new PreparationRun({model: 'K2 Q4', runtime: 'cpu', source: 'test'},
    'Checking saved GGUF files');
}

function fixture(t, sizes, advertised) {
  const disk = storage();
  const cacheManager = new CacheManager([disk]);
  const manager = new ModelManager({cacheManager});
  let gets = 0;
  t.mock.method(globalThis, 'fetch', async (_url, options = {}) => {
    if (options.method === 'HEAD') {
      return new Response(null, {headers: {'content-length': String(advertised)}});
    }
    const size = sizes[Math.min(gets++, sizes.length - 1)];
    return new Response(new Uint8Array(size), {
      headers: {'content-length': String(advertised)},
    });
  });
  // Fail an interrupted transfer immediately; the next Prepare can retry it.
  const adapter = {
    getModels: (...args) => manager.getModels(...args),
    downloadModel: (source, options) => manager.downloadModel(source,
      {...options, retries: 0}),
  };
  return {disk, cacheManager, manager, adapter, gets: () => gets};
}

function prepare(manager) {
  return prepareGGUF(manager, url, new AbortController().signal, run(),
    undefined, {expectedBytes});
}

test('complete short response is a catalog mismatch even when invalid',
  async t => {
    const f = fixture(t, [12], 12);
    const name = await f.cacheManager.getNameFromURL(url);
    await assert.rejects(prepare(f.adapter), error => {
      assert.ok(error instanceof GGUFCatalogSizeMismatch);
      assert.match(error.message, /expected 100 bytes, found 12/);
      assert.ok(error.message.includes(name));
      assert.ok(error.message.includes(`__metadata__${name}`));
      return true;
    });
    assert.equal(f.gets(), 1);
    assert.deepEqual(await f.manager.getModels(), []);
    const [model] = await f.manager.getModels({includeInvalid: true});
    assert.equal(model.validate(), 'invalid');
    assert.equal(model.files[0].size, 12);
    assert.equal(model.files[0].metadata.originalSize, 12);
    assert.equal(model.files[0].metadata.originalURL, url);
    const reused = await f.manager.downloadModel({url}, {retries: 0});
    assert.equal(reused.validate(), 'invalid');
    assert.equal(f.gets(), 1, 'Wllama reuses the complete short entry');
    assert.equal(await f.disk.files.get('user-notes').text(), 'keep');
    assert.ok(!f.disk.removed.includes('user-notes'));
  });

test('a complete wrong-sized response over the minimum is also rejected',
  async t => {
    const f = fixture(t, [40], 40);
    await assert.rejects(prepare(f.adapter), error => {
      assert.ok(error instanceof GGUFCatalogSizeMismatch);
      assert.match(error.message, /expected 100 bytes, found 40/);
      return true;
    });
    const [model] = await f.manager.getModels();
    assert.equal(model.validate(), 'valid');
    assert.equal(f.gets(), 1);
  });

test('an interrupted response remains retryable and recovers', async t => {
  const f = fixture(t, [12, expectedBytes], expectedBytes);
  const name = await f.cacheManager.getNameFromURL(url);
  await assert.rejects(prepare(f.adapter), /Incomplete download: 12 of 100/);
  assert.equal(f.gets(), 1);
  assert.equal(await f.cacheManager.getSize(name), 12);
  assert.equal((await f.cacheManager.getMetadata(name)).originalURL, '');
  await prepare(f.adapter);
  const [model] = await f.manager.getModels();
  assert.equal(model.validate(), 'valid');
  assert.equal(model.size, expectedBytes);
  assert.equal(f.gets(), 2);
  assert.ok(f.disk.removed.includes(name));
  assert.equal(await f.disk.files.get('user-notes').text(), 'keep');
  assert.ok(!f.disk.removed.includes('user-notes'));
});

test('an invalid entry with partial bytes offers retry, not removal',
  async () => {
    const partial = {size: 60, files: [{name: 'partial', size: 12,
      metadata: {originalURL: url, originalSize: expectedBytes}}],
    validate: () => 'invalid'};
    let downloads = 0;
    const manager = {
      getModels: async () => [],
      downloadModel: async () => { downloads++; return partial; },
    };
    await assert.rejects(prepare(manager), error => {
      assert.equal(error.constructor, Error);
      assert.match(error.message, /incomplete.*Retry preparation/);
      return true;
    });
    assert.equal(downloads, 1);
  });

test('a missing shard remains retryable after download returns', async () => {
  const partial = {size: 40, files: [{name: 'shard', size: 40,
    metadata: {originalURL: url, originalSize: 40}}],
  validate: () => 'invalid'};
  let downloads = 0;
  const manager = {
    getModels: async () => [],
    downloadModel: async () => { downloads++; return partial; },
  };
  await assert.rejects(prepare(manager), error => {
    assert.equal(error.constructor, Error);
    assert.match(error.message, /incomplete.*Retry preparation/);
    return true;
  });
  assert.equal(downloads, 1);
});
