import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  classifyDiagnosticFailure, createDiagnosticStore, sanitizeDiagnosticReport,
  evaluateDiagnosticPreflight, DIAGNOSTIC_ERROR_CODES,
} from '../public/components/webnn-diagnostic-recovery.ts';
import {
  compareKV, runPinnedKV,
} from '../public/components/webnn-kv-probe.ts';

// --- failure classification: fixed codes only, never the raw message ---

test('classification maps abort, unsupported, OOM and runtime to fixed codes', () => {
  assert.deepEqual(classifyDiagnosticFailure(new Error('x'), {aborted: true}),
    {outcome: 'stopped', errorCode: 'cancelled'});
  assert.equal(classifyDiagnosticFailure(
    new DOMException('no', 'NotSupportedError')).errorCode, 'unsupported');
  assert.equal(classifyDiagnosticFailure(new Error(
    'failed to call OrtRun(). ERROR_CODE: 6, ERROR_MESSAGE: std::bad_alloc'))
    .errorCode, 'memory-allocation');
  assert.equal(classifyDiagnosticFailure(new Error(
    'WebNN is unavailable in this browser')).errorCode, 'webnn-unavailable');
  assert.equal(classifyDiagnosticFailure(new Error(
    'session exploded at secret/model/path')).errorCode,
    'runtime-error');
  for (const code of DIAGNOSTIC_ERROR_CODES) assert.match(code, /^[a-z-]+$/);
});

// --- sanitizer: fail-closed allowlist ---

const dirtyReport = {
  outcome: 'stopped', errorCode: 'cancelled',
  decision: 'insufficient measurements',
  lastStartedStage: 'resident:decode',
  completedArms: ['host', 'prompt', 'host'],
  order: ['host', 'resident'], valid: false, preset: 'k2-onnx',
  error: 'while running prompt "my private prompt" at /private/path',
  promptText: 'my private prompt', userAgent: 'SecretBrowser/1',
  deviceEvidence: 'npu on all observed dispatches; full graph placement unknown',
  host: {setupMs: 12, medianMs: 3, samples: [
    {ms: 3, past: 35, hostKVBytes: 8, hostLogitsBytes: 128,
     logitsLocation: 'cpu', kvLocations: {cpu: 1, evil: 2},
     dispatch: {calls: 1, callsWithDevices: 1, devices: ['npu', 'evil']}}],
    unsupported: {ms: 1, past: 0, hostKVBytes: 0, hostLogitsBytes: 0,
      logitsLocation: null, kvLocations: {}, dispatch: null}},
  resident: {samples: []},
  compare: [{past: 32, topIdMatches: true, maxAbsDiff: 0.001, violations: 0,
    note: 'leak'}],
  preflight: {firstFailingStage: null, estimatedBytes: 2048,
    stages: [{id: 'browser-support', status: 'pass', code: 'ok'}]},
};

test('sanitizer keeps measurements and stages, drops prompt/path/message text', () => {
  const clean = sanitizeDiagnosticReport(dirtyReport);
  const json = JSON.stringify(clean);
  assert.ok(!json.includes('private'), json);
  assert.ok(!json.includes('SecretBrowser'), json);
  assert.ok(!json.includes('evil'), json);
  assert.equal(clean.errorCode, 'cancelled');
  assert.equal(clean.lastStartedStage, 'resident:decode');
  assert.deepEqual(clean.completedArms, ['host']);
  assert.equal(clean.host.samples[0].kvLocations.cpu, 1);
  assert.deepEqual(clean.host.samples[0].dispatch.devices, ['npu']);
  assert.equal(clean.compare[0].note, undefined);
  assert.equal(sanitizeDiagnosticReport({lastStartedStage: 'x'.repeat(90)})
    .lastStartedStage, null);
  assert.equal(sanitizeDiagnosticReport({errorCode: 'made-up'}).errorCode,
    'runtime-error');
  assert.equal(sanitizeDiagnosticReport(null), null);
});

// --- store: persists across instances (reload), tolerates quota/corruption ---

function memoryStorage() {
  const map = new Map();
  return {getItem: k => map.get(k) ?? null,
    setItem: (k, v) => map.set(k, String(v)), removeItem: k => map.delete(k),
    map};
}

test('store round-trips a sanitized partial report into a fresh instance', () => {
  const storage = memoryStorage();
  const first = createDiagnosticStore(storage);
  assert.equal(first.save(dirtyReport), true);
  assert.ok(!storage.map.get([...storage.map.keys()][0]).includes('private'));
  const second = createDiagnosticStore(storage); // simulated reload
  const restored = second.load();
  assert.equal(restored.lastStartedStage, 'resident:decode');
  assert.deepEqual(restored.completedArms, ['host']);
  second.clear();
  assert.equal(second.load(), null);
});

test('store survives corrupt JSON and throwing storage', () => {
  const storage = memoryStorage();
  const store = createDiagnosticStore(storage);
  storage.map.set('webllm-webnn-diagnostic-v1', '{not json');
  assert.equal(store.load(), null);
  const throwing = createDiagnosticStore({
    getItem: () => null,
    setItem: () => { throw new Error('quota'); },
    removeItem: () => {},
  });
  assert.equal(throwing.save(dirtyReport), false);
});

// --- preflight evaluator: one checklist, first failing stage named ---

test('preflight names the first failing stage and estimates memory', () => {
  const ok = evaluateDiagnosticPreflight({
    ml: true, float16: true, context: 'pass', files: 'pass',
    runtime: 'pass', capacityTokens: 1024,
    stagingBytes: 1_900_000_000, kvBytes: 117_440_512,
  });
  assert.equal(ok.firstFailingStage, null);
  assert.equal(ok.estimatedBytes, 1_900_000_000 + 117_440_512);
  assert.ok(ok.stages.every(s => s.status === 'pass'));

  const noContext = evaluateDiagnosticPreflight({
    ml: true, float16: true, context: 'fail', files: 'pass',
    runtime: 'pass', capacityTokens: 1024, stagingBytes: 10, kvBytes: 10,
  });
  assert.equal(noContext.firstFailingStage, 'webnn-context');

  const noMl = evaluateDiagnosticPreflight({
    ml: false, float16: true, context: 'unknown', files: 'fail',
    runtime: 'unknown', capacityTokens: 8192, stagingBytes: 0, kvBytes: 0,
  });
  assert.equal(noMl.firstFailingStage, 'browser-support');
  assert.equal(noMl.stages.find(s => s.id === 'capacity-memory').status,
    'fail');

  const unknown = evaluateDiagnosticPreflight({
    ml: true, float16: true, context: 'unknown', files: 'pass',
    runtime: 'unknown', capacityTokens: 1024,
  });
  assert.equal(unknown.estimatedBytes, null);
  assert.equal(unknown.firstFailingStage, 'webnn-context');
});

// --- compareKV: stopped/OOM runs still yield an intelligible partial report ---

function kvFixture(fail) {
  const report = {}, lifecycle = [], live = new Set();
  const abort = new AbortController();
  function tensor(location, value) {
    const t = {location, value, get data() {
      assert.equal(location, 'cpu');
      return new Uint8Array(8);
    }, dispose() { assert.ok(live.delete(t)); }};
    live.add(t);
    return t;
  }
  const run = () => compareKV({report, reverse: false, signal: abort.signal,
    clock: () => 0, checkpoint: async () => {}, resetDispatch() {},
    reportDispatch: () => undefined,
    outputNames: ['present.k'], logitsView: t => t.value,
    makeInputs(tokens, past, previous) {
      return {tok: tensor('cpu', [tokens.slice(), past]),
        k: previous?.['present.k'] ?? tensor('cpu', [])};
    },
    async createSession(arm) {
      if (fail === 'oom' && arm === 'resident') {
        throw new Error('failed to call OrtRun(). ERROR_CODE: 6, ' +
          'ERROR_MESSAGE: std::bad_alloc');
      }
      lifecycle.push('start:' + arm);
      return {async run(feeds) {
        const [tokens, past] = feeds.tok.value;
        if (fail === 'abort' && arm === 'resident' && past === 34) {
          abort.abort();
        }
        const resident = arm === 'resident';
        return {logits: tensor('cpu', [2, 0]),
          'present.k': tensor(resident ? 'ml-tensor' : 'cpu', [])};
      }, release() {
        assert.equal(live.size, 0);
        lifecycle.push('end:' + arm);
      }};
    },
  });
  return {report, lifecycle, run, live};
}

test('abort in second arm keeps completed arm, stage, code; disposes all', async () => {
  const f = kvFixture('abort');
  await assert.rejects(f.run());
  assert.equal(f.report.decision, 'insufficient measurements');
  assert.equal(f.report.errorCode, 'cancelled');
  assert.equal(f.report.lastStartedStage, 'resident:decode');
  assert.deepEqual(f.report.completedArms, ['host']);
  assert.equal(f.report.host.samples.length, 4);
  assert.deepEqual(f.lifecycle, ['start:host', 'end:host',
    'start:resident', 'end:resident']);
  assert.equal(f.live.size, 0);
});

test('OOM creating second arm session is classified, first arm retained', async () => {
  const f = kvFixture('oom');
  await assert.rejects(f.run());
  assert.equal(f.report.errorCode, 'memory-allocation');
  assert.equal(f.report.lastStartedStage, 'resident:init');
  assert.deepEqual(f.report.completedArms, ['host']);
  assert.deepEqual(f.lifecycle, ['start:host', 'end:host']);
});

// --- runPinnedKV: context first, staging re-read and released per arm ---

test('pinned KV creates context before reading weights and loads per arm', async () => {
  const events = [], report = {};
  const abort = new AbortController();
  const tensor = (location, value = [2, 0]) =>
    ({location, value, data: new Uint8Array(8), dispose() {}});
  const readResponse = () => ({arrayBuffer: async () =>
    new Uint8Array([1, 2]).buffer});
  const harness = runPinnedKV({
    reverse: false, signal: abort.signal, report, clock: () => 0,
    checkpoint: async () => {}, outputNames: ['present.k'],
    logitsView: t => t.value,
    makeInputs(tokens, past, previous) {
      return {tok: tensor('cpu', [tokens.slice(), past]),
        k: previous?.['present.k'] ?? tensor('cpu', [])};
    },
  }, {
    files: [{path: 'model.model.layers.0.self_attn.q_proj.weight'}],
    runtime: {arrayBuffer: async () => new Uint8Array([9]).buffer},
    wasm: {},
    observe: () => undefined,
    read: path => { events.push('read:' + path); return readResponse(); },
    context: async () => { events.push('context'); return {destroy() {
      events.push('destroy');
    }}; },
    handoff: () => events.push('handoff'),
    compile: async (graph, weights, ctx, binding) => {
      events.push('compile:' + binding.preferredOutputLocation?.['present.k']);
      assert.ok(graph.length && weights.length === 1);
      const resident = Boolean(binding.preferredOutputLocation);
      return {async run(feeds) {
        const [tokens, past] = feeds.tok.value;
        return {logits: tensor('cpu'),
          'present.k': tensor(resident ? 'ml-tensor' : 'cpu', [])};
      }, async release() {}};
    },
  });
  const result = await harness;
  assert.equal(result.valid, true);
  assert.equal(events[0], 'context');
  assert.equal(events.filter(e => e === 'destroy').length, 1);
  // Graph+weights are staged once per arm, not retained across both arms.
  assert.equal(events.filter(e => e === 'read:model.onnx').length, 2);
  assert.equal(events.filter(e =>
    e.startsWith('read:model.model.layers.0.')).length, 2);
  assert.equal(events.filter(e => e.startsWith('compile:')).length, 2);
});
