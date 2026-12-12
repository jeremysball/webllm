import assert from 'node:assert/strict';
import { test } from 'node:test';
import { prepareGGUF } from '../public/components/prepare-gguf.ts';

const url = 'https://models.test/k2.gguf';

function model(validate) {
  return {
    url, mmprojUrl: undefined, draftUrl: undefined, loraUrls: [],
    size: 1000, files: [{}], validate,
  };
}

function runStub() {
  const calls = [];
  return {
    calls,
    from(text) { calls.push(['from', text]); },
    phase(text) { calls.push(['phase', text]); },
    measure() {},
    progress() {},
  };
}

test('an invalid same-URL cache entry is re-downloaded, not trusted',
  async () => {
    let downloads = 0;
    const fresh = model(() => 'valid');
    const manager = {
      getModels: async () => [model(() => 'incomplete')],
      downloadModel: async () => {
        downloads++;
        return fresh;
      },
    };
    const run = runStub();
    await prepareGGUF(manager, url, new AbortController().signal, run);
    assert.equal(downloads, 1);
    assert.ok(!run.calls.some(([kind, text]) =>
      kind === 'from' && text.startsWith('Browser cache')));
  });

test('a valid cache entry is trusted without downloading', async () => {
  let downloads = 0;
  const manager = {
    getModels: async () => [model(() => 'valid')],
    downloadModel: async () => {
      downloads++;
      return model(() => 'valid');
    },
  };
  const run = runStub();
  await prepareGGUF(manager, url, new AbortController().signal, run);
  assert.equal(downloads, 0);
  assert.ok(run.calls.some(([kind, text]) =>
    kind === 'from' && text.startsWith('Browser cache')));
});

test('a still-invalid download fails instead of passing as cached',
  async () => {
    const manager = {
      getModels: async () => [model(() => 'incomplete')],
      downloadModel: async () => model(() => 'incomplete'),
    };
    await assert.rejects(
      prepareGGUF(manager, url, new AbortController().signal, runStub()),
      /incomplete/);
  });
