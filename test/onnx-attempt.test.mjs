import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PreparationRun } from '../public/components/model-preparation.ts';
import { prepareGGUF } from '../public/components/prepare-gguf.ts';
import { recordONNXAttempt } from '../public/components/onnx-attempt.ts';
import { RuntimeDiagnostics } from '../public/components/runtime-diagnostics.ts';

// These follow app.js: a Wllama run (prepare, then beginRequest, loaded,
// inference), then the ONNX submit branch, which exits the engine first.
const url = 'https://models.test/k2-Q8.gguf';
const quota = () => new DOMException('No space available', 'QuotaExceededError');

async function failedPrepare(recorder) {
  const manager = {
    async getModels() { return []; },
    async downloadModel() { throw quota(); },
  };
  const run = new PreparationRun({ model: 'K2 Horizon 0.9B Q8',
    runtime: 'cpu', source: 'Hugging Face' }, 'Checking saved GGUF files');
  await assert.rejects(prepareGGUF(manager, url, new AbortController().signal,
    run, recorder), /No space available/);
}

function succeededWllamaRun(recorder) {
  recorder.startPreparation();
  recorder.cached('K2 Horizon 0.9B Q8');
  recorder.beginRequest();
  recorder.loaded('K2 Horizon 0.9B Q8');
  recorder.backend({ selected: 'gpu', loaded: 'gpu' });
  recorder.inferenceStarted();
  recorder.inferenceFinished();
  recorder.enter('ready');
}

test('an ONNX run after a failed Wllama run starts a clean attempt',
  async () => {
    const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
    const chat = diagnostics.chat;
    const view = () => diagnostics.snapshot().owners.chat;
    await failedPrepare(chat);
    assert.equal(view().errorClass, 'QuotaExceeded');
    let during;
    await recordONNXAttempt(chat, 'onnx-cpu', async onLoaded => {
      onLoaded();
      during = view();
    });
    assert.equal(during.errorClass, undefined);
    assert.equal(during.failedDuring, undefined);
    assert.equal(during.phase, 'inference');
    const after = view();
    assert.equal(after.provider, 'onnx-runtime');
    assert.equal(after.phase, 'ready');
    assert.equal(after.errorClass, undefined);
  });

test('ONNX does not read Saved, not loaded while generating after Wllama',
  async () => {
    const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
    const chat = diagnostics.chat;
    const view = () => diagnostics.snapshot().owners.chat;
    succeededWllamaRun(chat);
    assert.equal(view().loadedModel, 'K2 Horizon 0.9B Q8');
    let during;
    await recordONNXAttempt(chat, 'onnx-cpu', async onLoaded => {
      onLoaded();
      during = view();
    });
    assert.equal(during.phase, 'inference');
    assert.equal(during.loadedModel, undefined);
    assert.equal(view().phase, 'ready');
  });

test('ONNX inference timing excludes the time spent loading', async () => {
  let now = 0;
  const diagnostics = new RuntimeDiagnostics({ now: () => now });
  await recordONNXAttempt(diagnostics.chat, 'onnx-cpu', async onLoaded => {
    assert.equal(diagnostics.snapshot().owners.chat.phase, 'loading');
    now += 750;
    onLoaded();
    now += 25;
  });
  assert.equal(diagnostics.snapshot().owners.chat.timingsMs.inference, 25);
});

test('a failed ONNX run is left to the caller to fail() and keeps its phase',
  async () => {
    const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
    const chat = diagnostics.chat;
    const view = () => diagnostics.snapshot().owners.chat;
    const boom = new Error('onnx died');
    await assert.rejects(recordONNXAttempt(chat, 'onnx-cpu', async onLoaded => {
      onLoaded();
      throw boom;
    }), boom);
    chat.fail(boom);
    const failed = view();
    assert.equal(failed.phase, 'failed');
    assert.equal(failed.failedDuring, 'inference');
    assert.equal(failed.provider, 'onnx-runtime');
  });

// app.js cannot be imported without a DOM, so its wiring is checked in source.
import { readFileSync } from 'node:fs';
const app = readFileSync(new URL('../public/app.js', import.meta.url), 'utf8');

test('app.js records the ONNX run through recordONNXAttempt', () => {
  assert.match(app, /recordONNXAttempt\(runtimeDiagnostics\.chat, device,/);
  assert.match(app, /onnx\.generateONNX\(/);
});

test('app.js records ONNX failures too', () => {
  assert.match(app, /runtimeDiagnostics\.chat\.fail\(error\)/);
  assert.doesNotMatch(app, /if \(!isONNX\(device\)\) runtimeDiagnostics/);
});
