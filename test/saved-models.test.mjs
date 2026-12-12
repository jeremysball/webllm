import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readSavedGGUF } from '../public/components/prepare-gguf.ts';
import { RuntimeDiagnostics } from '../public/components/runtime-diagnostics.ts';
import { models } from '../public/model-catalog.js';

const gguf = models.filter(({ url }) => url);
const [first, second] = gguf;

function saved(url, extra = {}) {
  return { url, mmprojUrl: undefined, draftUrl: undefined, loraUrls: [],
    size: 1, files: [{}], validate: () => 'valid', ...extra };
}

// Records every property the code looks up, so a download, remove or clear
// would be visible even if it were never called.
function guarded(found) {
  const touched = new Set();
  const manager = { async getModels() { return found; },
    async downloadModel() { throw new Error('downloaded'); },
    async clear() { throw new Error('cleared'); } };
  return { touched, manager: new Proxy(manager, { get(target, key) {
    touched.add(String(key));
    return Reflect.get(target, key);
  } }) };
}

test('saved catalog models are found by a read-only storage check', async () => {
  assert.ok(gguf.length >= 2);
  const { manager, touched } = guarded([saved(first.url), saved('https://x.test/other.gguf')]);
  const diagnostics = new RuntimeDiagnostics();
  const names = await readSavedGGUF(manager, gguf, diagnostics.chat);
  assert.deepEqual(names, [first.name]);
  assert.deepEqual(diagnostics.snapshot().owners.chat.savedModels,
    [first.name]);
  assert.deepEqual([...touched], ['getModels']);
  assert.equal(diagnostics.snapshot().owners.chat.phase, 'idle');
});

test('a model with sidecar files is not the catalog file', async () => {
  const { manager } = guarded([saved(second.url,
    { mmprojUrl: 'https://x.test/mmproj.gguf' })]);
  const diagnostics = new RuntimeDiagnostics();
  assert.deepEqual(await readSavedGGUF(manager, gguf, diagnostics.chat), []);
  assert.deepEqual(diagnostics.snapshot().owners.chat.savedModels, []);
});

test('a failing storage read leaves the state unchecked and rethrows',
  async () => {
    const diagnostics = new RuntimeDiagnostics();
    const manager = { async getModels() { throw new Error('opfs gone'); } };
    await assert.rejects(readSavedGGUF(manager, gguf, diagnostics.chat),
      /opfs gone/);
    assert.equal(diagnostics.snapshot().owners.chat.savedModels, undefined);
  });
