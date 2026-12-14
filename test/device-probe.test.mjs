import assert from 'node:assert/strict';
import test from 'node:test';
import {spawnSync} from 'node:child_process';
import {linkSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';

test('F5: runner rejects report and trace paths that name the same file', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'device-output-'));
  try {
    writeFileSync(join(cwd, 'result.json'), 'keep these bytes');
    linkSync(join(cwd, 'result.json'), join(cwd, 'hardlink.json'));
    symlinkSync('result.json', join(cwd, 'symlink.json'));
    symlinkSync('future.json', join(cwd, 'dangling.json'));
    const runner = fileURLToPath(new URL('../tools/device-probe/runner.mjs', import.meta.url));
    for (const [report, trace] of [
      ['result.json', 'result.json'], ['result.json', './result.json'],
      ['result.json', 'hardlink.json'], ['result.json', 'symlink.json'],
      ['future.json', 'dangling.json'],
    ]) {
      const result = spawnSync(process.execPath, [runner, report, trace], {cwd, encoding: 'utf8'});
      assert.equal(result.status, 1, result.stderr);
      assert.match(result.stderr, /report and trace output paths must be distinct/i);
      assert.equal(readFileSync(join(cwd, 'result.json'), 'utf8'), 'keep these bytes');
    }
  } finally {
    rmSync(cwd, {recursive: true, force: true});
  }
});
import {
  SCHEMA_PROVISIONAL,
  PROJECTION_TOLERANCE,
  PROJECTION_SHAPE,
  makeProjectionFixture,
  corruptProjectionInput,
  compareProjection,
  classifyEngineRun,
  buildPhaseARecord,
  mapObservedEngine,
  sanitizeLimits,
  observeContextDispatch,
  observeGraphDispatch,
  makeMarkerScanner,
  pumpChunks,
} from '../tools/device-probe/core.mjs';
import {createHash} from 'node:crypto';

// Phase A attribution/control rules (director-approved scope):
// - substantive single-engine FP16 projection vs independent float64 ref,
//   frozen V-projection tolerances retained (atol 0.004 / rtol 0.01);
// - graph.devices alone NEVER closes the physical-device gate: correlated
//   external device trace attachment is additionally required;
// - a disabled-engine control can never be classified as attributed, and
//   Phase A never claims hybrid (no cross-engine computation exists here).

const trace = {attached: true, kind: 'perfetto-trace', sha256: 'a'.repeat(64), bytes: 12345};
const noTrace = {attached: false, kind: null};

function baseRun(overrides = {}) {
  return {
    runId: 'run-npu-1',
    requestedDeviceType: 'npu',
    controlKind: 'substantive',
    substantivePass: true,
    negativeControlDetected: true,
    observedDevices: ['npu'],
    externalTrace: trace,
    ...overrides,
  };
}

const goodCorrelation = {
  validated: true,
  runId: 'run-npu-1',
  engine: 'npu',
  opKind: 'matmul',
  traceSha256: trace.sha256,
};

test('fixture is deterministic and fp16-rounded reference passes frozen tolerance', () => {
  const a = makeProjectionFixture();
  const b = makeProjectionFixture();
  assert.deepEqual([...a.inputF16], [...b.inputF16]);
  assert.deepEqual([...a.weightF16.slice(0, 64)], [...b.weightF16.slice(0, 64)]);
  assert.equal(a.inputF16.length, PROJECTION_SHAPE.in);
  assert.equal(a.weightF16.length, PROJECTION_SHAPE.in * PROJECTION_SHAPE.out);
  assert.equal(a.expectedF64.length, PROJECTION_SHAPE.out);
  // Positive case first: the correctly rounded reference passes.
  const rounded = new Float32Array(a.expectedF64.length);
  const asF16 = new Float16Array(a.expectedF64);
  for (let i = 0; i < rounded.length; i++) rounded[i] = asF16[i];
  const ok = compareProjection(rounded, a.expectedF64, PROJECTION_TOLERANCE);
  assert.equal(ok.pass, true, JSON.stringify(ok));
  assert.ok(ok.maxRatio <= 1);
  // Frozen V-projection tolerance is retained verbatim, not re-derived.
  assert.deepEqual(PROJECTION_TOLERANCE, {atol: 0.004, rtol: 0.01});
});

test('wrong projection output fails comparison (positive/negative pair)', () => {
  const fx = makeProjectionFixture();
  const wrong = new Float32Array(fx.expectedF64).fill(0);
  const res = compareProjection(wrong, fx.expectedF64, PROJECTION_TOLERANCE);
  assert.equal(res.pass, false);
  assert.ok(res.maxRatio > 1);
});

test('nonfinite actual/expected values always fail comparison (NaN, +Inf, -Inf)', () => {
  const fx = makeProjectionFixture();
  const nanOut = new Float32Array(fx.expectedF64);
  nanOut[7] = NaN;
  const nanV = compareProjection(nanOut, fx.expectedF64);
  assert.equal(nanV.pass, false, 'NaN actual must not pass as maxRatio 0');
  assert.ok(nanV.nonfiniteCount >= 1);
  const infOut = new Float32Array(fx.expectedF64);
  infOut[3] = Infinity;
  assert.equal(compareProjection(infOut, fx.expectedF64).pass, false);
  const ninfOut = new Float32Array(fx.expectedF64);
  ninfOut[3] = -Infinity;
  assert.equal(compareProjection(ninfOut, fx.expectedF64).pass, false);
  const badRef = new Float64Array(fx.expectedF64);
  badRef[5] = NaN;
  const refV = compareProjection(new Float32Array(fx.expectedF64), badRef);
  assert.equal(refV.pass, false, 'nonfinite expected must not pass');
  assert.ok(refV.nonfiniteCount >= 1);
});

test('corrupted-input control is detected: corrupted result fails clean reference', () => {
  const fx = makeProjectionFixture();
  const corrupted = corruptProjectionInput(fx);
  assert.notDeepEqual([...corrupted.inputF64.slice(0, 8)], [...fx.inputF64.slice(0, 8)]);
  // Simulate the device computing the corrupted input honestly, then
  // compare against the CLEAN expected: must fail (detection is the point).
  const corruptedF16 = new Float16Array(corrupted.inputF64);
  assert.notEqual(Number(corruptedF16[0]), Number(fx.inputF16[0]));
  const simulated = new Float32Array(fx.expectedF64.length);
  for (let n = 0; n < PROJECTION_SHAPE.out; n++) {
    let acc = 0;
    for (let k = 0; k < PROJECTION_SHAPE.in; k++) {
      acc += corrupted.inputF64[k] * corrupted.weightF64[k * PROJECTION_SHAPE.out + n];
    }
    simulated[n] = acc;
  }
  const res = compareProjection(simulated, fx.expectedF64, PROJECTION_TOLERANCE);
  assert.equal(res.pass, false, 'corrupted control must not pass clean reference');
});

test('only a finite numeric mismatch detects the negative control after trace attachment', async t => {
  const clean = new Float16Array(makeProjectionFixture().expectedF64);
  const mismatch = clean.slice();
  mismatch[0] += 2;
  const nan = mismatch.slice();
  nan[1] = NaN;
  const infinity = mismatch.slice();
  infinity[1] = Infinity;
  const outputs = [mismatch, clean.slice(1), nan, infinity, clean];
  const window = {};
  const navigatorDescriptor = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  globalThis.window = window;
  t.after(() => {
    delete globalThis.window;
    delete globalThis.MLGraphBuilder;
    if (navigatorDescriptor) Object.defineProperty(globalThis, 'navigator', navigatorDescriptor);
    else delete globalThis.navigator;
  });
  globalThis.MLGraphBuilder = class {
    input() {}
    constant() {}
    matmul() {}
    build() { return {devices: ['npu']}; }
  };
  Object.defineProperty(globalThis, 'navigator', {configurable: true, value: {ml: {
    createContext() {
      let firstRead = true;
      const corrupted = outputs.shift();
      return {
        createTensor: () => ({}),
        writeTensor() {},
        dispatch() {},
        readTensor() {
          const output = firstRead ? clean : corrupted;
          firstRead = false;
          return output.buffer;
        },
      };
    },
  }}});
  t.mock.method(console, 'info', () => {});
  await import('../tools/device-probe/probe.mjs');
  const labels = ['mismatch', 'short', 'nan', 'infinity', 'unchanged'];
  await window.runDeviceProbe({runs: labels.map(label => ({
    label, request: {deviceType: 'npu'}, controlKind: 'substantive',
  }))});
  const record = window.attachDeviceTrace({...trace, markerFound: true});
  assert.deepEqual(record.runs.map(run => [
    run.label, run.substantive.pass, run.negativeControl.detected, run.classification.verdict,
  ]), [
    ['mismatch', true, true, 'COLLECTED'],
    ['short', true, false, 'INVALID'],
    ['nan', true, false, 'INVALID'],
    ['infinity', true, false, 'INVALID'],
    ['unchanged', true, false, 'INVALID'],
  ]);
});

test('attachment alone never attributes: devices + trace + pass + control => COLLECTED pending correlation validation', () => {
  const v = classifyEngineRun(baseRun());
  assert.equal(v.verdict, 'COLLECTED');
  assert.equal(v.attributed, false);
  assert.equal(v.hybridClaim, false, 'Phase A must never claim hybrid');
});

test('JSON-supplied correlation booleans NEVER promote to ATTRIBUTED (Phase A emits COLLECTED)', () => {
  // Independent review C4: a fabricated validated:true in JSON input
  // must not manufacture attribution. Phase A has no validator; the
  // candidate fields are preserved raw/untrusted only (record test).
  const v = classifyEngineRun(baseRun({correlationEvidence: goodCorrelation}));
  assert.equal(v.verdict, 'COLLECTED');
  assert.equal(v.attributed, false);
  assert.equal(v.hybridClaim, false);
});

test('mismatched correlation candidates are ignored untrusted evidence, still COLLECTED', () => {
  for (const bad of [
    {...goodCorrelation, runId: 'other-run'},
    {...goodCorrelation, engine: 'gpu'},
    {...goodCorrelation, opKind: 'identity'},
    {...goodCorrelation, traceSha256: 'b'.repeat(64)},
  ]) {
    const v = classifyEngineRun(baseRun({correlationEvidence: bad}));
    assert.equal(v.verdict, 'COLLECTED', JSON.stringify(bad));
    assert.equal(v.attributed, false);
  }
});

test('arbitrary trace + unrecognised observed device strings => UNKNOWN', () => {
  const v = classifyEngineRun(baseRun({observedDevices: ['mystery-device']}));
  assert.equal(v.verdict, 'UNKNOWN');
  assert.equal(v.attributed, false);
});

test('no preexisting trace input required: run without any externalTrace field => UNKNOWN, no throw', () => {
  const run = baseRun();
  delete run.externalTrace;
  const v = classifyEngineRun(run);
  assert.equal(v.verdict, 'UNKNOWN');
  assert.equal(v.attributed, false);
});

test('post-capture CDP trace with run marker preserved in provenance; still COLLECTED not ATTRIBUTED', () => {
  const cdpTrace = {...trace, kind: 'cdp-tracing', markerFound: true};
  const rec = buildPhaseARecord({
    host: {},
    runs: [baseRun({label: 'npu-request', externalTrace: cdpTrace})],
    externalTrace: cdpTrace,
  });
  assert.equal(rec.runs[0].classification.verdict, 'COLLECTED');
  assert.equal(rec.runs[0].classification.attributed, false);
  assert.equal(rec.externalTrace.markerFound, true);
  assert.equal(rec.provenance.rawRefs[0].markerFound, true);
  assert.equal(rec.provenance.rawRefs[0].kind, 'cdp-tracing');
});

test('graph.devices alone is insufficient: no external trace => UNKNOWN', () => {
  const v = classifyEngineRun(baseRun({externalTrace: noTrace}));
  assert.equal(v.verdict, 'UNKNOWN');
  assert.equal(v.attributed, false);
  assert.equal(v.hybridClaim, false);
});

test('empty observed devices => UNKNOWN even with trace attached', () => {
  for (const observedDevices of [[], null]) {
    const v = classifyEngineRun(baseRun({observedDevices}));
    assert.equal(v.verdict, 'UNKNOWN');
    assert.equal(v.attributed, false);
  }
});

test('undetected negative control invalidates the run => INVALID', () => {
  const v = classifyEngineRun(baseRun({negativeControlDetected: false}));
  assert.equal(v.verdict, 'INVALID');
  assert.equal(v.attributed, false);
});

test('failed substantive projection => FAIL', () => {
  const v = classifyEngineRun(baseRun({substantivePass: false}));
  assert.equal(v.verdict, 'FAIL');
  assert.equal(v.attributed, false);
});

test('disabled-engine control is attempted/unverified without validated absence+positive pairing', () => {
  // Labelling a cpu-context run "disabled" establishes nothing: the
  // control target engine may still be observed, and no counters pair
  // positive (engine on) against zeroed (engine off) runs.
  const v = classifyEngineRun(baseRun({
    controlKind: 'disabled-engine-control', requestedDeviceType: 'cpu',
    observedDevices: ['cpu']}));
  assert.equal(v.verdict, 'CONTROL_UNVERIFIED');
  assert.equal(v.attributed, false);
  assert.equal(v.hybridClaim, false);
  const stillThere = classifyEngineRun(baseRun({
    controlKind: 'disabled-engine-control', requestedDeviceType: 'cpu'}));
  assert.equal(stillThere.verdict, 'CONTROL_UNVERIFIED');
});

test('JSON-supplied disabledValidation booleans NEVER promote to CONTROL (always CONTROL_UNVERIFIED)', () => {
  // C4 cutover: no validator exists in Phase A, so even a fully
  // fabricated validated payload (absence + matched positive + trace
  // binding) is untrusted candidate evidence only.
  const v = classifyEngineRun(baseRun({
    runId: 'run-disabled-1',
    controlKind: 'disabled-engine-control',
    requestedDeviceType: 'cpu',
    observedDevices: ['cpu'],
    disabledValidation: {
      validated: true,
      targetEngine: 'npu',
      engineAbsentVerified: true,
      positiveMatchedRunId: 'run-npu-1',
      traceSha256: trace.sha256,
    },
  }));
  assert.equal(v.verdict, 'CONTROL_UNVERIFIED');
  assert.equal(v.attributed, false);
  assert.equal(v.hybridClaim, false);
});

test('corrupted-control arm never collects or attributes in Phase A', () => {
  const v = classifyEngineRun(baseRun({
    controlKind: 'corrupted-control', requestedDeviceType: 'cpu'}));
  assert.equal(v.verdict, 'CONTROL_UNVERIFIED');
  assert.equal(v.attributed, false);
  assert.equal(v.hybridClaim, false);
});

test('Phase A record is provisional pending measure contract and claims no hybrid/cross-engine', () => {
  const rec = buildPhaseARecord({
    host: {ua: 'test-agent', probeVersion: 'test'},
    runs: [baseRun({label: 'npu-request'})],
    externalTrace: trace,
  });
  assert.equal(rec.schema, SCHEMA_PROVISIONAL);
  assert.match(rec.schema, /provisional/);
  assert.equal(rec.pendingMeasureContract, true);
  assert.equal(rec.phase, 'A');
  assert.equal(rec.hybridClaim, false);
  assert.equal(rec.crossEngine, false);
  assert.equal(rec.runs.length, 1);
  assert.equal(rec.runs[0].classification.verdict, 'COLLECTED');
  assert.equal(rec.runs[0].requestedDeviceType, 'npu');
  assert.deepEqual(rec.runs[0].observedDevices, ['npu']);
  const [schemaPath, section] = rec.measureContract.ref.split('#');
  assert.equal(schemaPath, 'tools/device-probe/README.md');
  assert.equal(section, 'phase-a-report-schema');
  const schemaDoc = readFileSync(new URL(`../${schemaPath}`, import.meta.url), 'utf8');
  assert.match(schemaDoc, /^## Phase A report schema$/m);
  assert.ok(schemaDoc.includes(`\`${rec.schema}\``));
  // Raw provenance is preserved; campaign blocks are explicitly not collected.
  assert.equal(rec.measureContract.campaignReport, false);
  assert.ok(rec.measureContract.blocksNotCollected.includes('analysis'));
  assert.equal(rec.runs[0].requestedEngine, 'npu');
  assert.equal(rec.runs[0].observedEngine, 'npu');
  assert.deepEqual(rec.runs[0].evidence.kinds, ['graph-device-telemetry', 'trace']);
  assert.equal(rec.runs[0].evidence.refId, trace.sha256);
  assert.equal(rec.runs[0].op.substantive, true);
  assert.equal(rec.provenance.rawRefs[0].sha256, trace.sha256);
  assert.equal(rec.provenance.rawRefs[0].bytes, trace.bytes, 'trace byte count preserved');
  assert.equal(rec.externalTrace.bytes, trace.bytes);
  assert.equal(rec.controls.disabledEngine.status, 'missing');
  assert.equal(rec.controls.corruptedInput.status, 'undetected');
});

test('record preserves raw per-run fields verbatim (requested/graphDevices/dispatch/errors)', () => {
  const run = baseRun({
    label: 'npu-request',
    requested: {deviceType: 'npu', powerPreference: 'high-performance'},
    graphDevices: ['npu'],
    dispatchDevices: ['npu', 'cpu'],
    dispatchCalls: 3,
    dispatchForm: 'graph.dispatch',
    error: {name: 'AbortError', message: 'later arm failed'},
    lastFormError: {name: 'TypeError', message: 'legacy form', form: 'legacy'},
  });
  const rec = buildPhaseARecord({
    host: {}, runs: [run], externalTrace: trace});
  const r0 = rec.runs[0];
  assert.deepEqual(r0.requested, {deviceType: 'npu', powerPreference: 'high-performance'});
  assert.deepEqual(r0.graphDevices, ['npu']);
  assert.deepEqual(r0.dispatchDevices, ['npu', 'cpu']);
  assert.equal(r0.dispatchCalls, 3);
  assert.equal(r0.dispatchForm, 'graph.dispatch');
  assert.deepEqual(r0.errors.run, {name: 'AbortError', message: 'later arm failed'});
  assert.deepEqual(r0.errors.lastFormError,
    {name: 'TypeError', message: 'legacy form', form: 'legacy'});
  assert.equal(r0.runId, 'run-npu-1');
});

test('disabled control in record exports attempted-unverified when never validated', () => {
  const rec = buildPhaseARecord({
    host: {},
    runs: [baseRun({
      label: 'disabled-engine-control',
      controlKind: 'disabled-engine-control',
      requestedDeviceType: 'cpu',
      observedDevices: ['cpu'],
    })],
    externalTrace: trace,
  });
  assert.equal(rec.runs[0].classification.verdict, 'CONTROL_UNVERIFIED');
  assert.equal(rec.controls.disabledEngine.status, 'attempted-unverified');
  assert.equal(rec.controls.disabledEngine.runs, 1);
});

test('observed-engine mapping is conservative: generic gpu never becomes igpu', () => {
  assert.equal(mapObservedEngine(['gpu']), 'gpu');
  assert.equal(mapObservedEngine(['npu']), 'npu');
  assert.equal(mapObservedEngine(['cpu']), 'cpu');
  assert.equal(mapObservedEngine([]), 'unknown');
  assert.equal(mapObservedEngine(null), 'unknown');
  assert.equal(mapObservedEngine(['gpu', 'cpu']), 'unknown');
  assert.equal(mapObservedEngine(['mystery']), 'unknown');
});

test('dispatch observers count BOTH forms truthfully (fake context + fake graph)', async () => {
  const makeSink = () => ({
    calls: 0, callsWithDevices: 0, devices: new Set(),
    byForm: {'context.dispatch': 0, 'graph.dispatch': 0},
  });
  // context.dispatch form (legacy): wrapped ctx counts it.
  const sinkA = makeSink();
  const graphA = {devices: ['npu']};
  const ctxA = {dispatch(_g, _i, _o) { return Promise.resolve('ctx-ok'); }};
  assert.equal(observeContextDispatch(ctxA, sinkA), true);
  assert.equal(await ctxA.dispatch(graphA, {}, {}), 'ctx-ok');
  assert.equal(sinkA.calls, 1);
  assert.equal(sinkA.byForm['context.dispatch'], 1);
  assert.equal(sinkA.byForm['graph.dispatch'], 0);
  assert.deepEqual([...sinkA.devices], ['npu']);
  // graph.dispatch form (modern, makeApi fallback): previously the
  // observer wrapped only ctx.dispatch, so fallback dispatches were
  // invisible (0 calls). The graph observer must count them.
  const sinkB = makeSink();
  const graphB = {
    devices: ['gpu'],
    dispatch(_i, _o) { return Promise.resolve('graph-ok'); },
  };
  assert.equal(observeGraphDispatch(graphB, sinkB), true);
  assert.equal(await graphB.dispatch({}, {}), 'graph-ok');
  assert.equal(sinkB.calls, 1);
  assert.equal(sinkB.byForm['graph.dispatch'], 1);
  assert.equal(sinkB.byForm['context.dispatch'], 0);
  assert.deepEqual([...sinkB.devices], ['gpu']);
});

test('host class is marked operator-asserted (no automatic target proof)', () => {
  const rec = buildPhaseARecord({
    host: {class: 'target-265u'}, runs: [baseRun()], externalTrace: trace});
  assert.equal(rec.host.class, 'target-265u', 'operator value preserved verbatim');
  assert.match(rec.host.classProvenance, /operator-asserted/);
});

test('trace pump assembles FLAT Chrome JSON, split marker found, backpressure awaited, hash matches', async () => {
  const raw = '{"traceEvents":[' +
    '{"name":"device-probe-phaseA:start","cat":"blink.user_timing"},' +
    '{"name":"x","args":{"data":"héllo"}}]}';
  // Split inside the marker string and inside an event object.
  const at = [raw.indexOf('device-probe-pha') + 8, raw.indexOf('héllo') + 1];
  const chunks = [raw.slice(0, at[0]), raw.slice(at[0], at[1]), raw.slice(at[1])];
  let reads = 0, writes = 0, drains = 0;
  const parts = [];
  const scanner = makeMarkerScanner();
  const hash = createHash('sha256');
  await pumpChunks(
    async () => (reads++ < chunks.length
      ? {data: chunks[reads - 1], eof: false} : {data: '', eof: true}),
    chunk => { parts.push(chunk); return ++writes !== 2; }, // false once: backpressure
    async () => { drains++; await new Promise(r => setTimeout(r, 1)); },
    chunk => { scanner.push(chunk); hash.update(chunk, 'utf8'); });
  const assembled = parts.join('');
  assert.equal(assembled, raw, 'chunks written verbatim, in order');
  assert.equal(hash.digest('hex'), createHash('sha256').update(raw, 'utf8').digest('hex'));
  assert.equal(scanner.found, true, 'marker split across chunks still detected');
  assert.equal(drains, 1, 'drain awaited exactly when write returned false');
  const parsed = JSON.parse(assembled);
  assert.ok(Array.isArray(parsed.traceEvents));
  assert.ok(parsed.traceEvents.length >= 2);
  for (const ev of parsed.traceEvents) {
    assert.equal(typeof ev, 'object');
    assert.ok(ev && !Array.isArray(ev), 'flat event objects, never nested arrays');
  }
  assert.ok(parsed.traceEvents.some(e => String(e.name).includes('device-probe-phaseA')));
});

test('late trace-stream read error propagates after earlier chunks written', async () => {
  const parts = [];
  let calls = 0;
  await assert.rejects(pumpChunks(
    async () => {
      if (++calls === 1) return {data: '{"traceEvents":[', eof: false};
      throw new Error('io-read-boom');
    },
    chunk => { parts.push(chunk); return true; },
    async () => {},
    () => {}),
  /io-read-boom/);
  assert.deepEqual(parts, ['{"traceEvents":[']);
});

test('sanitizeLimits keeps plain data and drops functions / caps arrays', () => {
  const out = sanitizeLimits({
    input: {dataTypes: ['float16', 'float32'], fn: () => 1},
    long: Array.from({length: 500}, (_, i) => i),
    nested: {ok: true, n: 3},
    nothing: null,
  });
  assert.deepEqual(out.input.dataTypes, ['float16', 'float32']);
  assert.equal('fn' in out.input, false);
  assert.equal(out.long.length, 128);
  assert.deepEqual(out.nested, {ok: true, n: 3});
  assert.equal(out.nothing, null);
  assert.equal(sanitizeLimits(null), null);
  assert.equal(sanitizeLimits(undefined), null);
});
