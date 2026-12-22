import assert from 'node:assert/strict';
import test from 'node:test';
import { PreparationRun } from '../public/components/model-preparation.ts';
import { prepareGGUF } from '../public/components/prepare-gguf.ts';

const selection = {
  model: 'Fixture GGUF', runtime: 'WebGPU', source: 'Selected provider',
};
const url = 'https://provider.example/model.gguf';

function receipt() {
  let now = 10;
  const run = new PreparationRun(selection, 'Checking saved files',
    () => now, () => 1_000);
  return { run, advance(ms) { now += ms; } };
}

test('progress bursts publish the latest sample and preserve measured phases', () => {
  const { run, advance } = receipt();
  assert.equal(run.read(true).elapsed, 0);
  advance(40);
  run.phase('Downloading and checking model files', 'weights');
  for (let i = 1; i <= 1_000; i++) run.measure('Received', i, 'bytes');
  run.phase('Downloading and checking model files', 'tokenizer');
  assert.equal(run.read(), undefined);
  advance(85);
  const latest = run.read();
  assert.equal(latest.measures.get('Received').value, 1_000);
  assert.equal(latest.file, 'tokenizer');
  assert.deepEqual(latest.phases, [
    { label: 'Checking saved files', started: 0, ended: 40 },
    { label: 'Downloading and checking model files', started: 40 },
  ]);
  assert.equal(latest.startedAt, 1_000);
  advance(875);
  assert.equal(run.read().elapsed, 1_000, 'elapsed updates with no progress');
});

test('Stop freezes late inputs; failure keeps the phase that actually failed', () => {
  const { run, advance } = receipt();
  run.phase('Importing and saving files');
  advance(430);
  run.stop();
  assert.equal(run.read(true).outcome, 'stopping');
  run.phase('Incorrect late phase');
  run.measure('Late bytes', 10, 'bytes');
  advance(20);
  run.finish('stopped');
  const stopped = run.read(true);
  assert.equal(stopped.outcome, 'stopped');
  assert.equal(stopped.elapsed, 450);
  assert.equal(stopped.phases.at(-1).label, 'Importing and saving files');
  assert.equal(stopped.measures.size, 0);
  advance(5_000);
  assert.equal(run.read(true).elapsed, 450);

  const retry = receipt().run;
  retry.phase('Checking the selected source');
  retry.finish('failed', 'HTTP 503');
  const failed = retry.read(true);
  assert.equal(failed.phases.at(-1).label, 'Checking the selected source');
  assert.equal(failed.error, 'HTTP 503');
  assert.equal(failed.selection, selection);
});

const model = { url, loraUrls: [], files: [{ size: 23 }], size: 23,
  validate: () => 'valid' };

test('GGUF reports a checked cache hit without calling the downloader', async () => {
  const { run } = receipt();
  await prepareGGUF({
    getModels: async () => [model],
    downloadModel: () => assert.fail('a complete saved model needs no request'),
  }, url, new AbortController().signal, run);
  const view = run.read(true);
  assert.match(view.origin, /browser cache/i);
  assert.equal(view.measures.get('Files size-checked').value, 1);
  assert.equal(view.measures.get('Bytes size-checked').value, 23);
  assert.equal(view.transfer, undefined);
});

test('GGUF separates resumable progress from checked sizes and omits unknown totals', async () => {
  const { run } = receipt();
  const signal = new AbortController().signal;
  await prepareGGUF({
    getModels: async () => [{ ...model, mmprojUrl: 'sidecar' }],
    downloadModel: async (source, options) => {
      assert.deepEqual(source, { url });
      assert.equal(options.signal, signal);
      options.progressCallback({ loaded: 13, total: 0 });
      let view = run.read(true);
      assert.equal(view.transfer, undefined);
      assert.equal(view.measures.get('Download progress (may include resumed bytes)').value, 13);
      assert.equal(view.measures.has('Bytes size-checked'), false);
      options.progressCallback({ loaded: 19, total: 23 });
      view = run.read(true);
      assert.deepEqual(view.transfer, { loaded: 19, total: 23 });
      return model;
    },
  }, url, signal, run);
  const completed = run.read(true);
  assert.match(completed.origin, /network source contacted/i);
  assert.equal(completed.measures.get('Bytes size-checked').value, 23);
});

test('GGUF never starts a download when stopped during the cache check', async () => {
  const { run } = receipt();
  const controller = new AbortController();
  await assert.rejects(prepareGGUF({
    getModels: async () => { controller.abort(); return []; },
    downloadModel: () => assert.fail('stopped before cache check settled'),
  }, url, controller.signal, run), { name: 'AbortError' });
});
