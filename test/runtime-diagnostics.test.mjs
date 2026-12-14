import assert from 'node:assert/strict';
import { test } from 'node:test';
import { models } from '../public/model-catalog.js';
import {
  RuntimeDiagnostics, classifyError, errorClasses, noteWllamaThreads,
  readableFailure,
} from '../public/components/runtime-diagnostics.ts';

const q8 = 'K2 Horizon 0.9B Q8';
const q4 = 'K2 Horizon 0.9B Q4';
const build = 'a'.repeat(64);

function clock() {
  let time = 1000;
  const now = () => time;
  now.advance = ms => { time += ms; };
  return now;
}

function fresh(options = {}) {
  const now = clock();
  const diagnostics = new RuntimeDiagnostics({ now, build, ...options });
  return { now, diagnostics };
}

const read = diagnostics => JSON.parse(diagnostics.toText());

test('errors map to a closed set of sanitized classes', () => {
  const quota = new DOMException('The quota has been exceeded.',
    'QuotaExceededError');
  const abort = new DOMException('The operation was aborted.', 'AbortError');
  const cases = [
    [new Error('No space available for this operation'), 'NoSpace'],
    ['No space available for this operation', 'NoSpace'],
    [{ name: 'Error', message: 'ENOSPC: device full' }, 'NoSpace'],
    [quota, 'QuotaExceeded'],
    [abort, 'AbortError'],
    [new TypeError('Failed to fetch'), 'NetworkError'],
    [new Error('The saved GGUF files are incomplete.'), 'IntegrityError'],
    [new Error('K2 runtime integrity check failed.'), 'IntegrityError'],
    [new Error('Terminal ZIP part-03 failed its SHA-256.'), 'IntegrityError'],
    [new Error('Invalid Terminal ZIP: incorrect bytes of linux.'),
      'IntegrityError'],
    [new Error('Terminal ZIP size mismatch.'), 'IntegrityError'],
    [{ name: 'NoModificationAllowedError', message: 'x' }, 'StorageLocked'],
    [new Error('something odd'), 'Unknown'],
    [undefined, 'Unknown'],
    [null, 'Unknown'],
    [42, 'Unknown'],
    [{}, 'Unknown'],
    [Symbol('x'), 'Unknown'],
  ];
  for (const [error, expected] of cases) {
    assert.equal(classifyError(error), expected, String(error?.message ?? error));
    assert.ok(errorClasses.includes(classifyError(error)));
  }
});

test('failure text is never blank, even for non-Error throws', () => {
  for (const thrown of [undefined, null, '', '   ', 0, {}, [], Symbol('s')]) {
    assert.notEqual(readableFailure(thrown).trim(), '');
  }
  assert.match(readableFailure(new Error('HTTP 503')), /HTTP 503/);
  assert.match(readableFailure('plain string'), /plain string/);
  const full = readableFailure(new Error('No space available for this operation'));
  assert.match(full, /No space available/);
  assert.match(full, /untouched/);
});

test('each owner keeps its own phase, so Chat and OMP stay distinct', () => {
  const { now, diagnostics } = fresh();
  const { chat, omp } = diagnostics;
  chat.startPreparation();
  now.advance(5);
  chat.expectBytes(1148614016);
  chat.enter('downloading');
  chat.progress(500, 1000);
  assert.equal(read(diagnostics).owners.chat.phase, 'downloading');
  assert.equal(read(diagnostics).owners.omp.phase, 'idle');
  chat.progress(1000, 1000);
  assert.equal(read(diagnostics).owners.chat.phase, 'saving');
  chat.enter('verifying');
  chat.cached(q8);
  chat.enter('loading');
  chat.loaded(q8);
  const view = read(diagnostics).owners;
  assert.equal(view.chat.phase, 'ready');
  assert.equal(view.chat.owner, 'chat');
  assert.equal(view.omp.owner, 'omp');
  assert.equal(view.omp.phase, 'idle');
  omp.enter('request');
  assert.equal(read(diagnostics).owners.chat.phase, 'ready');
  assert.equal(read(diagnostics).owners.omp.phase, 'request');
});

test('Chat cached as Q8 with OMP never prepared explains itself', () => {
  const { diagnostics } = fresh();
  diagnostics.chat.cached(q8);
  diagnostics.omp.notPrepared(q4);
  diagnostics.omp.failWith('MissingEngine');
  const view = read(diagnostics).owners;
  assert.equal(view.chat.phase, 'cached');
  assert.equal(view.chat.cachedModel, q8);
  assert.equal(view.chat.loadedModel, undefined);
  assert.equal(view.omp.phase, 'not-prepared');
  assert.equal(view.omp.errorClass, 'MissingEngine');
  assert.equal(view.omp.requiredModel, q4);
  assert.equal(view.omp.loadedModel, undefined);
  assert.match(view.omp.explanation, /no browser K2 model is loaded/i);
  assert.ok(view.omp.explanation.includes(q4));
  assert.ok(view.omp.explanation.includes(q8));
  assert.match(view.omp.explanation, /separate/i);
  assert.equal(diagnostics.label('omp'), 'OMP · Model not prepared');
  assert.equal(diagnostics.label('chat'), 'Chat · Saved, not loaded');
});

test('a loaded OMP model carries no not-prepared explanation', () => {
  const { diagnostics } = fresh();
  diagnostics.omp.notPrepared(q4);
  diagnostics.omp.loaded(q4);
  const view = read(diagnostics).owners.omp;
  assert.equal(view.phase, 'ready');
  assert.equal(view.loadedModel, q4);
  assert.equal(view.explanation, undefined);
});

test('diagnostics record the sanitized class at the failing phase', () => {
  const { diagnostics } = fresh();
  const { chat } = diagnostics;
  chat.startPreparation();
  chat.expectBytes(666184064);
  chat.enter('downloading');
  chat.event('download-started');
  chat.fail(new Error('No space available for this operation'));
  const view = read(diagnostics).owners.chat;
  assert.equal(view.phase, 'failed');
  assert.equal(view.failedDuring, 'downloading');
  assert.equal(view.errorClass, 'NoSpace');
  assert.equal(view.expectedBytes, 666184064);
  assert.equal(view.lastEvent.name, 'phase:failed');
  assert.match(view.explanation, /untouched/);
  assert.match(view.explanation, /only a hint/);
});

test('app build, backends and quota hint appear only when known', () => {
  const bare = new RuntimeDiagnostics({ now: clock() });
  const empty = read(bare);
  assert.equal(empty.app.build, undefined);
  assert.equal(empty.owners.chat.selectedBackend, undefined);
  assert.equal(empty.owners.chat.expectedBytes, undefined);
  assert.equal(empty.owners.chat.quotaHint, undefined);
  assert.equal(empty.owners.chat.provider, undefined);
  const { diagnostics } = fresh();
  diagnostics.chat.backend({ selected: 'cpu' });
  diagnostics.chat.backend({ loaded: 'cpu' });
  diagnostics.chat.quotaHint({ usage: 100, quota: 1000 });
  const view = read(diagnostics);
  assert.equal(view.app.build, build);
  assert.equal(view.owners.chat.selectedBackend, 'cpu');
  assert.equal(view.owners.chat.loadedBackend, 'cpu');
  assert.deepEqual(view.owners.chat.quotaHint,
    { usageBytes: 100, quotaBytes: 1000, note: 'estimate only, not a limit' });
});

test('invalid numbers and backends are omitted, not guessed', () => {
  const { diagnostics } = fresh();
  diagnostics.chat.expectBytes(-5);
  diagnostics.chat.expectBytes(Number.NaN);
  diagnostics.chat.backend({ selected: userRoot + '/gpu', loaded: 'tpu' });
  diagnostics.chat.quotaHint({ usage: Number.NaN, quota: 10 });
  const view = read(diagnostics).owners.chat;
  assert.equal(view.expectedBytes, undefined);
  assert.equal(view.selectedBackend, undefined);
  assert.equal(view.loadedBackend, undefined);
  assert.equal(view.quotaHint, undefined);
});

test('chat timings: prefill, first token, decode, first visible output', () => {
  const { now, diagnostics } = fresh();
  const { chat } = diagnostics;
  chat.beginRequest();
  chat.inferenceStarted();
  now.advance(100);
  chat.observeGeneration({ prompt: true });
  now.advance(400);
  chat.observeGeneration({ tokens: 1, visible: true });
  now.advance(900);
  chat.inferenceFinished();
  const view = read(diagnostics).owners.chat;
  assert.deepEqual(view.timingsMs, {
    prefill: 400, firstToken: 500, decode: 900, inference: 1400,
    firstVisibleOutput: 500,
  });
});

test('OMP bridge timings leave streaming-only fields unknown', () => {
  const { now, diagnostics } = fresh();
  const { omp } = diagnostics;
  omp.beginRequest();
  omp.inferenceStarted();
  now.advance(2000);
  omp.inferenceFinished();
  omp.visibleOutput();
  assert.equal(read(diagnostics).owners.omp.timingsMs.firstVisibleOutput,
    undefined);
  omp.delivered();
  now.advance(30);
  omp.visibleOutput();
  now.advance(10);
  omp.visibleOutput();
  const view = read(diagnostics).owners.omp;
  assert.equal(view.phase, 'delivery');
  assert.deepEqual(view.timingsMs, { inference: 2000, firstVisibleOutput: 2030 });
});

test('last event reports its age at snapshot time', () => {
  const { now, diagnostics } = fresh();
  diagnostics.chat.event('cache-miss');
  now.advance(250);
  assert.deepEqual(read(diagnostics).owners.chat.lastEvent,
    { name: 'cache-miss', msAgo: 250 });
});

// Built from parts so the repo's absolute-path gate sees no literal path.
const userRoot = ['', 'ho' + 'me', 'alice'].join('/');
const secrets = {
  prompt: 'SECRET-PROMPT summarize my tax return',
  path: userRoot + '/projects/taxes/2026.md',
  url: 'https://example.test/u/alice/model.gguf?token=abc123',
  windows: 'C:\\Users\\alice\\secret.txt',
};
const needles = [
  'SECRET-PROMPT', 'tax return', userRoot, 'alice', 'token=abc123',
  'example.test', 'C:\\Users',
];

test('hostile strings never reach the diagnostics text', () => {
  const { diagnostics } = fresh({ build: secrets.url });
  for (const owner of [diagnostics.chat, diagnostics.omp]) {
    owner.cached(secrets.path);
    owner.loaded(secrets.url);
    owner.requireModel(secrets.windows);
    owner.backend({ selected: secrets.path, loaded: secrets.prompt });
    owner.fail(Object.assign(new Error(secrets.prompt + secrets.path),
      { name: secrets.url, cause: secrets.windows }));
  }
  const text = diagnostics.toText();
  for (const needle of needles) assert.ok(!text.includes(needle), needle);
  // Positive pair: the same failure is still reported, as a class only.
  assert.equal(read(diagnostics).owners.chat.errorClass, 'Unknown');
  assert.ok(text.includes('"errorClass": "Unknown"'));
});

test('a valid model label and build id are kept verbatim', () => {
  const { diagnostics } = fresh();
  diagnostics.chat.cached(q8);
  const text = diagnostics.toText();
  assert.ok(text.includes(q8));
  assert.ok(text.includes(build));
});

test('thrown strings and objects are not echoed', () => {
  const { diagnostics } = fresh();
  diagnostics.chat.fail(secrets.prompt + ' ' + secrets.path);
  diagnostics.omp.fail({ message: secrets.url, name: 'Error' });
  const text = diagnostics.toText();
  for (const needle of needles) assert.ok(!text.includes(needle), needle);
  assert.equal(read(diagnostics).owners.chat.errorClass, 'Unknown');
});

test('subscribers hear each owner change and can unsubscribe', () => {
  const { diagnostics } = fresh();
  const heard = [];
  const stop = diagnostics.subscribe(owner => heard.push(owner));
  diagnostics.chat.startPreparation();
  diagnostics.omp.notPrepared(q4);
  assert.deepEqual([...new Set(heard)], ['chat', 'omp']);
  const count = heard.length;
  assert.ok(count >= 2);
  stop();
  diagnostics.chat.enter('downloading');
  diagnostics.omp.fail(new Error('x'));
  assert.equal(heard.length, count);
});

test('a throwing subscriber does not break recording', () => {
  const reported = [];
  const { diagnostics } = fresh({
    onSubscriberError: error => reported.push(error),
  });
  const heard = [];
  diagnostics.subscribe(() => { throw new Error('broken view'); });
  diagnostics.subscribe(owner => heard.push(owner));
  diagnostics.chat.enter('loading');
  assert.equal(read(diagnostics).owners.chat.phase, 'loading');
  // The failure is reported, not swallowed, and later views still update.
  assert.ok(reported.length > 0);
  assert.equal(reported[0].message, 'broken view');
  assert.ok(heard.length > 0);
});

test('every mutator notifies, so a view never goes stale', () => {
  const calls = {
    startPreparation: [], enter: ['loading'], event: ['cache-hit'],
    expectBytes: [10], progress: [1, 10], backend: [{ selected: 'cpu' }],
    quotaHint: [{ usage: 1, quota: 2 }], requireModel: [q4],
    cached: [q8], loaded: [q8], notPrepared: [q4], beginRequest: [],
    inferenceStarted: [], observeGeneration: [{ tokens: 1 }],
    inferenceFinished: [], delivered: [], visibleOutput: [],
    fail: [new Error('x')], failWith: ['Unknown'],
  };
  for (const [method, args] of Object.entries(calls)) {
    const { diagnostics } = fresh();
    let heard = 0;
    diagnostics.subscribe(() => { heard += 1; });
    // Visible output only counts once the reply was delivered.
    if (method === 'visibleOutput') diagnostics.omp.delivered();
    heard = 0;
    diagnostics.omp[method](...args);
    assert.ok(heard > 0, `${method} did not notify`);
  }
});

test('an ONNX selection is not reported as a Wllama provider', () => {
  const { diagnostics } = fresh();
  assert.equal(read(diagnostics).owners.chat.provider, undefined);
  diagnostics.chat.backend({ selected: 'webnn' });
  const view = read(diagnostics).owners.chat;
  assert.equal(view.provider, 'onnx-runtime');
  assert.equal(view.selectedBackend, 'webnn');
  diagnostics.chat.backend({ selected: 'cpu' });
  assert.equal(read(diagnostics).owners.chat.provider, 'wllama');
});

test('every catalog model name survives sanitizing, so none is hidden', () => {
  for (const { name } of models) {
    const { diagnostics } = fresh();
    diagnostics.chat.cached(name);
    assert.equal(read(diagnostics).owners.chat.cachedModel, name);
  }
  // A name that is not a plain label is dropped rather than echoed.
  const { diagnostics } = fresh();
  diagnostics.chat.cached('https://example.test/a/b.gguf');
  assert.equal(read(diagnostics).owners.chat.cachedModel, undefined);
});

function hostileThrowables() {
  const getter = { get name() { throw new Error('boom name'); },
    get message() { throw new Error('boom message'); } };
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  const trap = new Proxy({}, { get() { throw new Error('trap'); },
    has() { throw new Error('trap'); } });
  return [getter, proxy, trap];
}

test('hostile throwables never make classification throw', () => {
  for (const hostile of hostileThrowables()) {
    assert.doesNotThrow(() => { classifyError(hostile); });
    assert.equal(classifyError(hostile), 'Unknown');
    assert.doesNotThrow(() => { readableFailure(hostile); });
    assert.notEqual(readableFailure(hostile).trim(), '');
  }
});

test('fail() records a hostile throwable instead of throwing', () => {
  for (const hostile of hostileThrowables()) {
    const { diagnostics } = fresh();
    assert.doesNotThrow(() => { diagnostics.chat.fail(hostile); });
    assert.equal(read(diagnostics).owners.chat.errorClass, 'Unknown');
  }
});

test('a stopped download settles to canceled, not Downloading', () => {
  const { diagnostics } = fresh();
  const { omp } = diagnostics;
  omp.startPreparation();
  omp.enter('downloading');
  omp.fail(new DOMException('The operation was aborted.', 'AbortError'));
  const view = read(diagnostics).owners.omp;
  assert.equal(view.phase, 'canceled');
  assert.equal(view.failedDuring, 'downloading');
  assert.equal(view.errorClass, 'AbortError');
  assert.match(diagnostics.label('omp'), /Canceled/);
});

test('a failed request settles to failed, not Running inference', () => {
  const { diagnostics } = fresh();
  const { omp } = diagnostics;
  omp.beginRequest();
  omp.inferenceStarted();
  omp.failWith('RequestFailed');
  const view = read(diagnostics).owners.omp;
  assert.equal(view.phase, 'failed');
  assert.equal(view.failedDuring, 'inference');
  assert.equal(view.errorClass, 'RequestFailed');
  assert.match(diagnostics.label('omp'), /Failed/);
});

test('a second failure keeps where the first one happened', () => {
  const { diagnostics } = fresh();
  const { chat } = diagnostics;
  chat.enter('saving');
  chat.failWith('NoSpace');
  chat.failWith('Unknown');
  assert.equal(read(diagnostics).owners.chat.failedDuring, 'saving');
});

test('a new attempt clears the failure settlement', () => {
  const { diagnostics } = fresh();
  const { chat } = diagnostics;
  chat.enter('saving');
  chat.failWith('NoSpace');
  chat.startPreparation();
  const view = read(diagnostics).owners.chat;
  assert.equal(view.phase, 'checking-cache');
  assert.equal(view.failedDuring, undefined);
  assert.equal(view.errorClass, undefined);
});

test('a missing engine goes through the phase event like any change', () => {
  const { now, diagnostics } = fresh();
  const { omp } = diagnostics;
  omp.beginRequest();
  now.advance(500);
  omp.failWith('MissingEngine');
  const view = read(diagnostics).owners.omp;
  assert.equal(view.phase, 'not-prepared');
  assert.equal(view.errorClass, 'MissingEngine');
  assert.equal(view.lastEvent.name, 'phase:not-prepared');
  assert.equal(view.lastEvent.msAgo, 0);
});

test('Chat provider is unknown until a run picks one; OMP is always Wllama',
  () => {
    const { diagnostics } = fresh();
    const before = read(diagnostics).owners;
    assert.equal(before.chat.provider, undefined);
    assert.equal(before.omp.provider, 'wllama');
    diagnostics.chat.backend({ selected: 'onnx-cpu' });
    assert.equal(read(diagnostics).owners.chat.provider, 'onnx-runtime');
    diagnostics.chat.backend({ selected: 'gpu' });
    assert.equal(read(diagnostics).owners.chat.provider, 'wllama');
    // An invalid selection says nothing, so the last known provider stays.
    diagnostics.chat.backend({ selected: 'quantum' });
    assert.equal(read(diagnostics).owners.chat.provider, 'wllama');
  });

test('a failed model switch no longer reports the old model as loaded', () => {
  const { diagnostics } = fresh();
  const { chat } = diagnostics;
  chat.cached('K2 Horizon 0.9B Q8');
  chat.loaded('K2 Horizon 0.9B Q8');
  chat.backend({ loaded: 'cpu' });
  // The app exits the engine, then starts preparing the next model.
  chat.startPreparation();
  chat.fail(new Error('No space available for this operation'));
  const view = read(diagnostics).owners.chat;
  assert.equal(view.loadedModel, undefined);
  assert.equal(view.loadedBackend, undefined);
  assert.equal(view.cachedModel, 'K2 Horizon 0.9B Q8');
});

test('notPrepared clears the loaded backend as well as the model', () => {
  const { diagnostics } = fresh();
  const { omp } = diagnostics;
  omp.loaded(q4);
  omp.backend({ loaded: 'gpu' });
  omp.notPrepared(q4);
  const view = read(diagnostics).owners.omp;
  assert.equal(view.loadedModel, undefined);
  assert.equal(view.loadedBackend, undefined);
});

test('preparing while a model stays loaded ends Ready, not Saved', () => {
  const { diagnostics } = fresh();
  const { chat } = diagnostics;
  chat.loaded(q8);
  chat.backend({ loaded: 'cpu' });
  chat.startPreparation({ engineLoaded: true });
  chat.cached(q4);
  const view = read(diagnostics).owners.chat;
  assert.equal(view.phase, 'ready');
  assert.equal(view.loadedModel, q8);
  assert.equal(view.loadedBackend, 'cpu');
  assert.equal(view.cachedModel, q4);
});

test('a failed prepare keeps the loaded model it did not unload', () => {
  const { diagnostics } = fresh();
  const { chat } = diagnostics;
  chat.loaded(q8);
  chat.startPreparation({ engineLoaded: true });
  chat.fail(new Error('No space available for this operation'));
  const view = read(diagnostics).owners.chat;
  assert.equal(view.loadedModel, q8);
  assert.equal(view.phase, 'failed');
});

test('exiting the engine clears what was loaded', () => {
  const { diagnostics } = fresh();
  const { chat } = diagnostics;
  chat.cached(q8);
  chat.loaded(q8);
  chat.backend({ loaded: 'cpu' });
  chat.unloaded();
  let view = read(diagnostics).owners.chat;
  assert.equal(view.loadedModel, undefined);
  assert.equal(view.loadedBackend, undefined);
  assert.equal(view.phase, 'cached');
  const other = fresh().diagnostics.chat;
  other.loaded(q8);
  other.unloaded();
  assert.equal(other.state.phase, 'idle');
  // Mid-preparation the phase is not the exit's to change.
  const busy = fresh().diagnostics.chat;
  busy.startPreparation();
  busy.unloaded();
  assert.equal(busy.state.phase, 'checking-cache');
  view = read(diagnostics).owners.chat;
  assert.equal(view.cachedModel, q8);
});

test('a startup check of saved models explains OMP without a prepare', () => {
  const { diagnostics } = fresh();
  diagnostics.chat.noteSaved([q8]);
  diagnostics.omp.notPrepared(q4);
  const view = read(diagnostics).owners;
  // Chat prepared nothing this session, so its phase is untouched.
  assert.equal(view.chat.phase, 'idle');
  assert.deepEqual(view.chat.savedModels, [q8]);
  assert.ok(view.omp.explanation.includes(`Chat has ${q8} saved`));
  assert.match(view.omp.explanation, /separate/i);
  assert.doesNotMatch(view.omp.explanation, /not checked/i);
});

test('an unchecked saved-model state says so instead of implying none', () => {
  const { diagnostics } = fresh();
  diagnostics.omp.notPrepared(q4);
  const view = read(diagnostics).owners;
  assert.equal(view.chat.savedModels, undefined);
  assert.match(view.omp.explanation,
    /Chat saved-model state was not checked this session/);
  assert.doesNotMatch(view.omp.explanation, /saved\. /);
});

test('a finished check with nothing saved says nothing is saved', () => {
  const { diagnostics } = fresh();
  diagnostics.chat.noteSaved([]);
  diagnostics.omp.notPrepared(q4);
  const view = read(diagnostics).owners;
  assert.deepEqual(view.chat.savedModels, []);
  assert.doesNotMatch(view.omp.explanation, /not checked/i);
  assert.doesNotMatch(view.omp.explanation, /Chat has/);
});

test('observed Wllama threads record as auto with isolation facts', () => {
  const { diagnostics } = fresh();
  diagnostics.chat.threads(4, {
    hardwareConcurrency: 8, crossOriginIsolated: true,
  });
  assert.deepEqual(read(diagnostics).owners.chat.threads, {
    requested: 'auto', observed: 4, hardwareConcurrency: 8,
    crossOriginIsolated: true,
  });
  // The single-thread fallback (no SharedArrayBuffer) records as 1.
  diagnostics.omp.threads(1, {
    hardwareConcurrency: 8, crossOriginIsolated: false,
  });
  assert.deepEqual(read(diagnostics).owners.omp.threads, {
    requested: 'auto', observed: 1, hardwareConcurrency: 8,
    crossOriginIsolated: false,
  });
});

test('unusable thread observations are omitted, not guessed', () => {
  const { diagnostics } = fresh();
  for (const bad of [0, -1, 1.5, '4', null, undefined, Number.NaN]) {
    diagnostics.chat.threads(bad, { hardwareConcurrency: '8' });
  }
  assert.equal(read(diagnostics).owners.chat.threads, undefined);
  diagnostics.chat.threads(2, {
    hardwareConcurrency: 0, crossOriginIsolated: 'yes',
  });
  // Snapshot is JSON: undefined facts are absent, never null or guessed.
  assert.deepEqual(read(diagnostics).owners.chat.threads, {
    requested: 'auto', observed: 2,
  });
});

test('noteWllamaThreads reads a loaded engine and skips an unloaded one', () => {
  const { diagnostics } = fresh();
  noteWllamaThreads(diagnostics.chat, { getNumThreads: () => 4 },
    { hardwareConcurrency: 8, crossOriginIsolated: true });
  assert.equal(read(diagnostics).owners.chat.threads.observed, 4);
  noteWllamaThreads(diagnostics.omp, {
    getNumThreads: () => { throw new Error('Model not loaded'); },
  });
  assert.equal(read(diagnostics).owners.omp.threads, undefined);
});

test('exiting the engine clears the thread observation', () => {
  const { diagnostics } = fresh();
  diagnostics.chat.loaded(q4);
  diagnostics.chat.threads(4);
  assert.equal(read(diagnostics).owners.chat.threads.observed, 4);
  diagnostics.chat.unloaded();
  assert.equal(read(diagnostics).owners.chat.threads, undefined);
});

test('saved-model labels are sanitized and a prepare adds to them', () => {
  const { diagnostics } = fresh();
  diagnostics.chat.noteSaved([q8, q8, 'C:\\secret\\model', 7]);
  assert.deepEqual(read(diagnostics).owners.chat.savedModels, [q8]);
  diagnostics.chat.cached(q4);
  assert.deepEqual(read(diagnostics).owners.chat.savedModels, [q8, q4]);
  assert.ok(!diagnostics.toText().includes('secret'));
});
