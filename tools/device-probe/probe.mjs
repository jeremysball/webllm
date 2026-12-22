// Standalone Phase A guided capability probe for Tabrun.
//
// Opt-in only: nothing runs unless a person (or the guarded local
// runner, tools/device-probe/runner.mjs) calls
// window.runDeviceProbe(params). This probe performs SEPARATE
// single-engine runs only — there is no cross-engine computation, no
// boundary, and no hybrid claim anywhere in it (Phases B/C/E are
// stopped while target-device evidence is absent).
//
// Per requested context ({deviceType:'npu'|'gpu'|'cpu'} or {}):
//   - context creation + opSupportLimits() recorded verbatim (sanitized);
//   - ONE substantive FP16 projection at production shape
//     ([1,1536] x [1536,512]) compared against an independent float64
//     reference under the frozen V-projection tolerances
//     (tools/vprobe/COMPARISON-RULES.md, retained verbatim in core.mjs);
//   - a corrupted-input negative control on the same graph, which must
//     produce a well-formed finite result outside tolerance against
//     the clean reference or the run is INVALID;
//   - requested deviceType and browser-observed devices
//     (graph.devices / dispatch wrapper) recorded separately.
// Attribution (core.mjs classifyEngineRun): graph.devices alone never
// closes the physical-device gate, and neither does trace attachment —
// devices + attached trace + pass + detected negative control yields
// COLLECTED, pending independent correlation validation binding
// runId/op/engine/trace-sha256 (this probe never validates its own
// correlation). This probe ingests NO trace input: runs start
// unattached, and the only attachment path is window.attachDeviceTrace
// called by the runner AFTER same-run CDP capture is hashed — which
// still yields at most COLLECTED. The disabled-engine control run
// (cpu context) is attempted/unverified by construction here:
// labelling alone never establishes disabling, and it can never
// classify as attributed.
//
// Raw records are logged as `TEST DEVICE_RUN {...}` lines, returned,
// and exported by the runner as sanitized JSON. Schema is
// device-probe-phaseA/v0-provisional pending the measure contract.
import {
  PROJECTION_SHAPE, makeProjectionFixture, corruptProjectionInput,
  compareProjection, buildPhaseARecord, sanitizeLimits,
  observeContextDispatch, observeGraphDispatch,
} from './core.mjs';

const log = (kind, row) => console.info('TEST', kind, JSON.stringify(row));
const errText = e => ({
  name: e?.name ?? 'Error',
  message: String(e?.message ?? e).slice(0, 300),
});
const namesOf = obj => {
  if (!obj) return [];
  const own = Object.getOwnPropertyNames(obj);
  const proto = obj.constructor?.prototype
    ? Object.getOwnPropertyNames(obj.constructor.prototype) : [];
  return [...new Set([...own, ...proto])].sort();
};

// Dispatch observation lives in core.mjs (observeContextDispatch /
// observeGraphDispatch) so BOTH entry points makeApi can use —
// ctx.dispatch and the graph.dispatch fallback — are counted
// truthfully per form (review P1). A tensor handle and the physical
// device reported by its compiled graph are distinct observations;
// both are recorded, neither tuned.

// Descriptor/dispatch shapes changed across spec revisions (modern
// {type, dimensions} + graph.dispatch vs older {dataType, shape} +
// MLContext.dispatch). Detect empirically per browser, as in
// tools/interop-probe/probe.mjs, instead of assuming either.
function makeApi(form) {
  const tensorDesc = dims => (form === 'modern'
    ? {type: 'float16', dimensions: dims, writable: true, readable: true}
    : {dataType: 'float16', shape: dims, writable: true, readable: true});
  const constDesc = dims => (form === 'modern'
    ? {type: 'float16', dimensions: dims}
    : {dataType: 'float16', shape: dims});
  return {
    tensorDesc, constDesc,
    async dispatch(ctx, graph, inputs, outputs) {
      let promise = null;
      let dispatchForm = 'none';
      if (typeof ctx.dispatch === 'function') {
        dispatchForm = 'context.dispatch';
        promise = ctx.dispatch(graph, inputs, outputs) ?? null;
      } else if (typeof graph.dispatch === 'function') {
        dispatchForm = 'graph.dispatch';
        promise = graph.dispatch(inputs, outputs) ?? null;
      } else {
        throw new TypeError('no dispatch entry point on context or graph');
      }
      if (promise && typeof promise.then === 'function') await promise;
      return dispatchForm;
    },
  };
}

async function runProjectionOnce(ctx, api, graph, inputF16) {
  const {in: K, out: N} = PROJECTION_SHAPE;
  const input = await ctx.createTensor(api.tensorDesc([1, K]));
  const output = await ctx.createTensor(api.tensorDesc([1, N]));
  try {
    ctx.writeTensor(input, inputF16);
    const dispatchForm = await api.dispatch(ctx, graph, {x: input}, {y: output});
    const buf = await ctx.readTensor(output);
    return {values: new Float16Array(buf.slice(0)), dispatchForm};
  } finally {
    try { input.destroy?.(); } catch {}
    try { output.destroy?.(); } catch {}
  }
}

async function runSingleEngine(spec, fx, externalTrace, sessionId = 'local') {
  const run = {
    label: spec.label,
    runId: `phaseA-${sessionId}-${spec.label}`,
    requested: spec.request,
    requestedDeviceType: spec.requestedDeviceType,
    controlKind: spec.controlKind,
    opSupportLimits: null,
    observedDevices: null,
    graphDevices: null,
    dispatchDevices: null,
    dispatchCalls: null,
    dispatchForm: null,
    substantive: null,
    negativeControl: null,
    substantivePass: false,
    negativeControlDetected: false,
  };
  let ctx = null;
  try {
    if (typeof navigator === 'undefined' || !navigator.ml ||
        typeof navigator.ml.createContext !== 'function') {
      throw new TypeError('navigator.ml.createContext unavailable');
    }
    if (typeof MLGraphBuilder === 'undefined') {
      throw new TypeError('MLGraphBuilder unavailable');
    }
    ctx = await navigator.ml.createContext(spec.request);
    try {
      run.opSupportLimits = sanitizeLimits(
        typeof ctx.opSupportLimits === 'function' ? ctx.opSupportLimits() : null);
    } catch (e) {
      run.opSupportLimits = {error: errText(e)};
    }
    const sink = {
      calls: 0, callsWithDevices: 0, devices: new Set(),
      byForm: {'context.dispatch': 0, 'graph.dispatch': 0},
    };
    observeContextDispatch(ctx, sink);

    for (const form of ['modern', 'legacy']) {
      try {
        const api = makeApi(form);
        const {in: K, out: N} = PROJECTION_SHAPE;
        const builder = new MLGraphBuilder(ctx);
        const input = builder.input('x', api.tensorDesc([1, K]));
        const weight = builder.constant(api.constDesc([K, N]), fx.weightF16);
        const output = builder.matmul(input, weight);
        const graph = await builder.build({y: output});
        // Wrap the graph-form entry point too, before any dispatch:
        // if makeApi falls back to graph.dispatch, those calls count.
        observeGraphDispatch(graph, sink);
        run.graphDevices = graph?.devices
          ? [...graph.devices].map(v => String(v).slice(0, 160)).slice(0, 8) : null;

        const clean = await runProjectionOnce(ctx, api, graph, fx.inputF16);
        run.dispatchForm = clean.dispatchForm;
        run.substantive = compareProjection(clean.values, fx.expectedF64);
        run.substantivePass = run.substantive.pass;

        const corrupted = corruptProjectionInput(fx);
        const corruptRun = await runProjectionOnce(ctx, api, graph, corrupted.inputF16);
        const corruptCompare = compareProjection(corruptRun.values, fx.expectedF64);
        const detected = !corruptCompare.error && corruptCompare.nonfiniteCount === 0 &&
          Number.isFinite(corruptCompare.maxRatio) && corruptCompare.maxRatio > 1;
        run.negativeControl = {...corruptCompare, detected};
        run.negativeControlDetected = detected;
        break;
      } catch (e) {
        run.lastFormError = {...errText(e), form};
      }
    }
    if (!run.substantive) {
      throw new TypeError(`projection graph failed: ${JSON.stringify(run.lastFormError)}`);
    }
    run.dispatchCalls = sink.calls;
    run.dispatchCountsByForm = {...sink.byForm};
    run.dispatchDevices = [...sink.devices];
    // Observed = union of what the browser actually reported, kept
    // raw and separate from the request. Empty stays empty (-> UNKNOWN).
    const observed = [...new Set([
      ...(run.graphDevices ?? []), ...run.dispatchDevices,
    ])];
    run.observedDevices = observed.length ? observed : (run.graphDevices ?? []);
    run.externalTrace = externalTrace;
  } catch (e) {
    run.error = errText(e);
  } finally {
    try { ctx?.destroy?.(); } catch {}
  }
  return run;
}

const DEFAULT_RUNS = [
  {label: 'npu-request', request: {deviceType: 'npu'}, requestedDeviceType: 'npu', controlKind: 'substantive'},
  {label: 'gpu-request', request: {deviceType: 'gpu'}, requestedDeviceType: 'gpu', controlKind: 'substantive'},
  {label: 'cpu-request', request: {deviceType: 'cpu'}, requestedDeviceType: 'cpu', controlKind: 'substantive'},
  {label: 'default-request', request: {}, requestedDeviceType: null, controlKind: 'substantive'},
  // Disabled-engine control ATTEMPT: a cpu-context run collected again
  // under an explicit control label. Classifies CONTROL_UNVERIFIED
  // (core.mjs) — labelling establishes nothing about disabling; only
  // independently validated absence counters paired with a matched
  // positive run could verify it, which this probe never claims.
  {label: 'disabled-engine-control', request: {deviceType: 'cpu'}, requestedDeviceType: 'cpu', controlKind: 'disabled-engine-control'},
];

let lastProbeState = null;

window.runDeviceProbe = async function runDeviceProbe(params = {}) {
  const fx = makeProjectionFixture();
  // No trace input is accepted here (clean cutover): runs start
  // unattached. Attachment happens only via attachDeviceTrace below,
  // after the runner's same-run CDP capture has been hashed.
  const externalTrace = {attached: false, kind: null};
  const sessionId = typeof params?.sessionRunId === 'string'
    ? params.sessionRunId.replace(/[^A-Za-z0-9_-]/g, '').slice(0, 64) || 'local'
    : 'local';
  const host = {
    // Operator-asserted host class (contract §3: target-265u only on
    // the actual 265U). Default unknown — never guessed from the UA.
    class: params?.hostClass ?? 'unknown',
    label: params?.hostLabel ?? null,
    ua: navigator.userAgent,
    crossOriginIsolated: globalThis.crossOriginIsolated ?? null,
    hasMl: typeof navigator.ml !== 'undefined',
    hasMlGraphBuilder: typeof MLGraphBuilder !== 'undefined',
    hasGpu: typeof navigator.gpu !== 'undefined',
    mlContextProtoProps: typeof MLContext !== 'undefined'
      ? Object.getOwnPropertyNames(MLContext.prototype).sort() : [],
    instancePropsSample: namesOf(navigator.ml),
    projectionShape: PROJECTION_SHAPE,
  };
  const runs = [];
  for (const spec of params?.runs ?? DEFAULT_RUNS) {
    const run = await runSingleEngine(spec, fx, externalTrace, sessionId);
    runs.push(run);
    log('DEVICE_RUN', run);
  }
  const recordedAt = new Date().toISOString();
  const record = buildPhaseARecord({host, runs, externalTrace, recordedAt});
  lastProbeState = {host, runs, recordedAt};
  log('DEVICE_PHASEA', record.summary);
  return record;
};

// Post-capture attachment — the ONLY trace attachment path. The runner
// calls this after same-run CDP Tracing capture ends, the trace file is
// written, and its sha256/bytes/marker presence are computed outside
// the page. Attachment requires a well-formed sha256, positive byte
// count, and the run marker found inside the trace; anything less
// leaves runs unattached (UNKNOWN). Even a valid attachment yields at
// most COLLECTED: correlationEvidence stays null here (the probe never
// self-validates correlation), so no run can become ATTRIBUTED through
// this path. Path fields are never accepted or recorded; the sha256 is
// the sanitized reference.
window.attachDeviceTrace = function attachDeviceTrace(traceRef) {
  if (!lastProbeState) {
    throw new TypeError('attachDeviceTrace called before runDeviceProbe');
  }
  const sha = typeof traceRef?.sha256 === 'string'
    ? traceRef.sha256.toLowerCase() : null;
  const attached = Boolean(traceRef?.attached === true && sha &&
    /^[0-9a-f]{64}$/.test(sha) &&
    Number.isFinite(traceRef.bytes) && traceRef.bytes > 0 &&
    traceRef.markerFound === true);
  const externalTrace = attached
    ? {attached: true, kind: 'cdp-tracing', sha256: sha,
       bytes: traceRef.bytes, markerFound: true}
    : {attached: false, kind: 'cdp-tracing-unverified',
       ...(sha ? {sha256: sha} : {}),
       ...(Number.isFinite(traceRef?.bytes) ? {bytes: traceRef.bytes} : {}),
       markerFound: false};
  for (const run of lastProbeState.runs) run.externalTrace = externalTrace;
  return buildPhaseARecord({
    host: lastProbeState.host, runs: lastProbeState.runs,
    externalTrace, recordedAt: lastProbeState.recordedAt});
};
