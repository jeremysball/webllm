import assert from 'node:assert/strict';
import { test } from 'node:test';
import { cacheGGUF } from '../public/components/prepare-gguf.ts';
import { RuntimeDiagnostics } from '../public/components/runtime-diagnostics.ts';

const url = 'https://models.test/k2-Q8.gguf';
const bytes = 1000;

// Mirrors wllama 4.0.0 ModelManager: getModelOrDownload reports a cache hit
// as one progress event with loaded === total (model-manager.ts:383).
function manager(saved) {
  const calls = [];
  const model = { url, mmprojUrl: undefined, draftUrl: undefined, loraUrls: [],
    size: bytes, files: [{}], validate: () => 'valid' };
  const self = {
    calls,
    async getModels() { calls.push('getModels'); return saved ? [model] : []; },
    async downloadModel(_source, { progressCallback }) {
      calls.push('downloadModel');
      progressCallback({ loaded: 400, total: bytes });
      progressCallback({ loaded: bytes, total: bytes });
      return model;
    },
    async getModelOrDownload(source, options) {
      calls.push('getModelOrDownload');
      const hit = (await self.getModels()).find(m => m.url === source.url);
      if (hit) {
        options.progressCallback?.({ loaded: hit.size, total: hit.size });
        return hit;
      }
      return self.downloadModel(source, options);
    },
  };
  return self;
}

function watch(diagnostics) {
  const seen = [];
  diagnostics.subscribe(owner => {
    if (owner !== 'chat') return;
    const { phase } = diagnostics.chat.state;
    if (seen.at(-1) !== phase) seen.push(phase);
  });
  return seen;
}

async function run(saved) {
  const diagnostics = new RuntimeDiagnostics();
  const seen = watch(diagnostics);
  const events = [];
  diagnostics.subscribe(() => {
    const name = diagnostics.chat.state.lastEvent?.name;
    if (name && events.at(-1) !== name) events.push(name);
  });
  const m = manager(saved);
  const progress = [];
  diagnostics.chat.startPreparation();
  const model = await cacheGGUF(m, { url, bytes },
    new AbortController().signal, diagnostics.chat,
    update => progress.push(update));
  diagnostics.chat.cached('K2 Horizon 0.9B Q8');
  return { diagnostics, seen, events, m, model, progress };
}

test('a saved model goes checking-cache then cached, never downloading',
  async () => {
    const { seen, events, m, progress } = await run(true);
    assert.deepEqual(seen, ['checking-cache', 'cached']);
    assert.ok(events.includes('cache-hit'));
    assert.ok(!events.includes('cache-miss'));
    assert.ok(!m.calls.includes('downloadModel'));
    assert.deepEqual(progress, []);
  });

test('a saved model never shows saved bytes as download progress',
  async () => {
    const { diagnostics } = await run(true);
    const view = diagnostics.snapshot().owners.chat;
    assert.equal(view.loadedBytes, undefined);
    assert.equal(view.phase, 'cached');
  });

test('a missing model downloads, then saves, then caches', async () => {
  const { seen, events, m, progress } = await run(false);
  assert.deepEqual(seen,
    ['checking-cache', 'downloading', 'saving', 'cached']);
  assert.ok(events.includes('cache-miss'));
  assert.ok(m.calls.includes('downloadModel'));
  assert.deepEqual(progress, [{ loaded: 400, total: bytes },
    { loaded: bytes, total: bytes }]);
});

test('preparing with the engine loaded keeps the loaded model', async () => {
  const { prepareGGUF } = await import('../public/components/prepare-gguf.ts');
  const { PreparationRun } = await import(
    '../public/components/model-preparation.ts');
  const diagnostics = new RuntimeDiagnostics();
  const { chat } = diagnostics;
  chat.loaded('K2 Horizon 0.9B Q8');
  chat.backend({ loaded: 'cpu' });
  const fresh = new PreparationRun({ model: 'K2 Horizon 0.9B Q4',
    runtime: 'cpu', source: 'Hugging Face' }, 'Checking saved GGUF files');
  await prepareGGUF(manager(true), url, new AbortController().signal, fresh,
    chat, { engineLoaded: true });
  chat.cached('K2 Horizon 0.9B Q4');
  const view = diagnostics.snapshot().owners.chat;
  assert.equal(view.loadedModel, 'K2 Horizon 0.9B Q8');
  assert.equal(view.loadedBackend, 'cpu');
  assert.equal(view.phase, 'ready');
});
