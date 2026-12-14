// Pure helpers for the Phase A guided device probe: substantive
// single-engine FP16 projection fixture + float64 reference, frozen
// V-projection tolerance comparison, attribution/control classification,
// provisional record builder, and opSupportLimits sanitizer.
// No browser or ORT dependency, so these rules are unit-testable in Node
// and shared verbatim with the browser probe (tools/device-probe/probe.mjs).
//
// Attribution discipline (director-approved, brief §3/§4):
// - requested deviceType and browser-observed devices are recorded
//   separately; neither grants attribution on its own;
// - graph.devices alone NEVER closes the physical-device gate, and
//   neither does attaching an external trace file: a run with
//   observed devices + attached trace + substantive pass + detected
//   negative control is COLLECTED (honest collected-evidence status).
//   This Phase A classifier NEVER emits ATTRIBUTED or CONTROL: there
//   is no validator here, and JSON-supplied candidate fields
//   (correlationEvidence, disabledValidation — including fabricated
//   validated:true payloads) are preserved raw as untrusted evidence
//   only, never promoted by a boolean toggle. Independent target
//   validation is a later gate, not a JSON field;
// - disabled-engine and corrupted-control arms are CONTROL_UNVERIFIED
//   in Phase A (attempted controls establish nothing and never
//   collect or attribute);
// - Phase A performs NO cross-engine computation: hybridClaim and
//   crossEngine are always false in records built here.

export const SCHEMA_PROVISIONAL = 'device-probe-phaseA/v0-provisional';
// Envelope mapping to the approved measure contract draft
// (evidence/measure/contract-draft.md, schema tabrun-measure/v1).
// This export is a Phase A single-engine capability collection, NOT a
// campaign report: campaign blocks (placement, workloads, runs,
// analysis, verdicts) are absent by design and listed as such below.
export const MEASURE_CONTRACT_REF = 'tabrun-measure/v1 (contract-draft, evidence/measure/contract-draft.md)';

// Contract §4 observed-engine vocabulary. Browser-reported strings are
// kept raw in observedDevices; this maps them conservatively: a single
// recognised device maps to itself, generic 'gpu' never becomes
// 'igpu', anything empty/conflicting/unrecognised is 'unknown'.
export function mapObservedEngine(observedDevices) {
  if (!Array.isArray(observedDevices) || observedDevices.length === 0) return 'unknown';
  const recognised = observedDevices.filter(d => ['cpu', 'igpu', 'npu', 'gpu'].includes(d));
  if (recognised.length === 1 && observedDevices.length === 1) return recognised[0];
  return 'unknown';
}

// Frozen V-projection tolerances (tools/vprobe/COMPARISON-RULES.md),
// retained verbatim. Full-block and logits tolerances are NOT approved
// by analogy and are intentionally absent here.
export const PROJECTION_TOLERANCE = Object.freeze({atol: 0.004, rtol: 0.01});

// Production layer-0 V-projection shape: one hidden row through the
// V weight. Input [1536], weight [1536, 512] (k x n, row-major),
// output [512].
export const PROJECTION_SHAPE = Object.freeze({rows: 1, in: 1536, out: 512});

const ARRAY_CAP = 128;
const DEPTH_CAP = 6;

// Deterministic LCG (same family as tools/vprobe/reference.mjs seeded
// inputs: values in (-0.8, 0.8)). Identical in Node and Chrome because
// fixture generation is plain JS arithmetic on the same seed.
function makeRng(seed) {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return (s / 0xffffffff) * 1.6 - 0.8;
  };
}

// y[n] = sum_k x[k] * W[k, n], float64 accumulation. This is the
// independent reference the device output is judged against.
export function projectionExpectedF64(inputF64, weightF64) {
  const {in: K, out: N} = PROJECTION_SHAPE;
  const y = new Float64Array(N);
  for (let n = 0; n < N; n++) {
    let acc = 0;
    for (let k = 0; k < K; k++) acc += inputF64[k] * weightF64[k * N + n];
    y[n] = acc;
  }
  return y;
}

export function makeProjectionFixture() {
  const {in: K, out: N} = PROJECTION_SHAPE;
  const rng = makeRng(987654321);
  const inputF64 = new Float64Array(K);
  for (let i = 0; i < K; i++) inputF64[i] = rng();
  const weightF64 = new Float64Array(K * N);
  for (let i = 0; i < weightF64.length; i++) weightF64[i] = rng();
  const inputF16 = new Float16Array(inputF64);
  const weightF16 = new Float16Array(weightF64);
  // The device consumes the FP16-rounded tensors, so the reference
  // must be float64 end-to-end from those exact FP16 values (as in
  // tools/vprobe/reference.mjs); using the pre-rounding float64
  // inputs instead injects ~0.01 of quantization noise at K=1536.
  return {
    inputF64,
    inputF16,
    weightF64,
    weightF16,
    expectedF64: projectionExpectedF64(
      Float64Array.from(inputF16), Float64Array.from(weightF16)),
  };
}

// Negative control: copy the fixture with a material perturbation of
// the first input element. A device honestly computing the corrupted
// input must then FAIL comparison against the clean expected output;
// if it passes, detection has failed and no verdict is trusted.
export function corruptProjectionInput(fx) {
  const inputF64 = new Float64Array(fx.inputF64);
  inputF64[0] += 2;
  return {...fx, inputF64, inputF16: new Float16Array(inputF64)};
}

// Every element must satisfy |actual - ref| <= atol + rtol * |ref|
// under the frozen tolerance. Returns diagnostics either way;
// maxRatio <= 1 is a pass, but ONLY when every element is finite:
// NaN/Infinity in actual or expected is an explicit failure
// (nonfiniteCount > 0), never a silent maxRatio-0 pass.
export function compareProjection(actual, expected, tol = PROJECTION_TOLERANCE) {
  const result = {
    pass: false, maxAbs: null, maxRatio: null, firstViolation: null, nonfiniteCount: 0,
  };
  if (!actual || expected.length !== actual.length) {
    result.error = `length mismatch: actual ${actual?.length} vs expected ${expected.length}`;
    return result;
  }
  let maxAbs = 0;
  let maxRatio = 0;
  for (let i = 0; i < expected.length; i++) {
    const a = Number(actual[i]);
    const e = expected[i];
    if (!Number.isFinite(a) || !Number.isFinite(e)) {
      result.nonfiniteCount += 1;
      if (!result.firstViolation) {
        result.firstViolation = {index: i, actual: a, expected: e, nonfinite: true};
      }
      continue;
    }
    const err = Math.abs(a - e);
    const ratio = err / (tol.atol + tol.rtol * Math.abs(e));
    if (err > maxAbs) maxAbs = err;
    if (ratio > maxRatio) maxRatio = ratio;
    if (ratio > 1 && !result.firstViolation) {
      result.firstViolation = {index: i, actual: a, expected: e};
    }
  }
  result.maxAbs = maxAbs;
  result.maxRatio = maxRatio;
  result.pass = result.nonfiniteCount === 0 && maxRatio <= 1;
  return result;
}

// Classify ONE single-engine Phase A run. See header for the rules.
// `observedDevices` is whatever the browser reported (graph.devices /
// dispatch wrappers); `externalTrace` describes trace attachment
// collected OUTSIDE this probe (e.g. a Chrome/Perfetto export whose
// sha256 the runner recorded) — the probe never fabricates it.
export function classifyEngineRun(run) {
  const reasons = [];
  const done = (verdict, attributed) => ({
    verdict, attributed, hybridClaim: false, reasons,
  });
  if (run.controlKind === 'corrupted-control') {
    reasons.push('corrupted-control arm cannot collect or attribute in Phase A');
    return done('CONTROL_UNVERIFIED', false);
  }
  if (run.controlKind === 'disabled-engine-control') {
    // Clean cutover (review C4): labelling a cpu-context run "disabled"
    // establishes nothing, and JSON-supplied disabledValidation fields
    // (validated/engineAbsentVerified/positiveMatchedRunId/traceSha256)
    // are untrusted candidate evidence preserved raw in the record —
    // a fabricated validated:true must NEVER promote this verdict.
    // Phase A emits CONTROL_UNVERIFIED unconditionally here; actual
    // engine-absence validation paired with a positive run is a later
    // independent gate, not a field in this input.
    reasons.push(
      'disabled-engine control attempted/unverified: cpu-context labelling alone ' +
      'does not establish disabling; JSON-supplied validation candidates are ' +
      'preserved untrusted and never promote a Phase A verdict');
    return done('CONTROL_UNVERIFIED', false);
  }
  if (!run.substantivePass) {
    reasons.push('substantive FP16 projection did not match float64 reference under frozen tolerance');
    return done('FAIL', false);
  }
  if (!run.negativeControlDetected) {
    reasons.push('corrupted-input negative control was not detected; run invalid');
    return done('INVALID', false);
  }
  if (!Array.isArray(run.observedDevices) || run.observedDevices.length === 0) {
    reasons.push('browser reported no observed devices; placement unknown');
    return done('UNKNOWN', false);
  }
  const observedEngine = mapObservedEngine(run.observedDevices);
  if (observedEngine === 'unknown') {
    reasons.push(
      'observed devices unrecognised/conflicting (' +
      run.observedDevices.join(', ') + '); no engine can be credited');
    return done('UNKNOWN', false);
  }
  if (!run.externalTrace?.attached) {
    reasons.push('graph.devices alone is insufficient: no external device trace attached');
    return done('UNKNOWN', false);
  }
  // Clean cutover (review C4): trace ATTACHMENT is never attribution,
  // and this classifier NEVER emits ATTRIBUTED. Any JSON-supplied
  // correlationEvidence (validated/runId/engine/op/trace-sha) is
  // untrusted candidate evidence preserved raw in the record; a
  // fabricated validated:true — matching or not — changes nothing.
  // Independent target validation is a later gate outside Phase A.
  reasons.push(
    'evidence collected (observed engine + trace attached + substantive pass + ' +
    'negative control detected); Phase A never attributes — independent ' +
    'correlation validation is a later gate, not a JSON-supplied boolean');
  return done('COLLECTED', false);
}

// Dispatch observation for BOTH entry points the probe can use
// (review P1): makeApi prefers ctx.dispatch and falls back to
// graph.dispatch, so wrapping only the context made fallback
// dispatches invisible (0 calls). These pure helpers wrap whichever
// entry point exists, count per form in sink.byForm, and record the
// graph's reported devices — truthfully, for the form actually used.
// sink shape: {calls, callsWithDevices, devices:Set, byForm:{...}}.
function noteObservedDispatch(sink, form, graph) {
  sink.calls++;
  if (sink.byForm) sink.byForm[form] = (sink.byForm[form] ?? 0) + 1;
  const devices = graph?.devices ? [...graph.devices].map(String) : [];
  if (devices.length) sink.callsWithDevices++;
  for (const d of devices) sink.devices.add(d);
}

export function observeContextDispatch(ctx, sink) {
  const dispatch = ctx?.dispatch;
  if (typeof dispatch !== 'function') return false;
  try {
    Object.defineProperty(ctx, 'dispatch', {configurable: true, writable: true,
      value(graph, inputs, outputs) {
        const result = dispatch.call(this, graph, inputs, outputs);
        noteObservedDispatch(sink, 'context.dispatch', graph);
        return result;
      }});
    return true;
  } catch { return false; }
}

export function observeGraphDispatch(graph, sink) {
  const dispatch = graph?.dispatch;
  if (typeof dispatch !== 'function') return false;
  try {
    Object.defineProperty(graph, 'dispatch', {configurable: true, writable: true,
      value(inputs, outputs) {
        const result = dispatch.call(this, inputs, outputs);
        noteObservedDispatch(sink, 'graph.dispatch', graph);
        return result;
      }});
    return true;
  } catch { return false; }
}

export const TRACE_MARKER = 'device-probe-phaseA';

// Rolling-tail substring scan: a marker split across stream chunks is
// still detected (only marker.length-1 chars of tail are retained, so
// memory stays bounded regardless of trace size).
export function makeMarkerScanner(marker = TRACE_MARKER) {
  let tail = '';
  let found = false;
  return {
    push(text) {
      if (!text) return found;
      const haystack = tail + text;
      if (haystack.includes(marker)) found = true;
      tail = haystack.slice(-Math.max(0, marker.length - 1));
      return found;
    },
    get found() { return found; },
  };
}

// Sequential chunk pump with backpressure (runner CDP ReturnAsStream
// path): chunks are read one at a time and written verbatim in order
// (preserving Chrome's native flat trace JSON), `onChunk` runs per
// chunk BEFORE writing (hash/marker scan while streaming), and when
// `write` returns false the pump awaits `drain` before reading more
// — at most one chunk is ever queued beyond the writer. Errors from
// read/write/drain/onChunk propagate to the caller (late stream
// errors are handled there, never swallowed here).
export async function pumpChunks(read, write, drain, onChunk) {
  for (;;) {
    const {data, eof} = await read();
    if (data) {
      onChunk?.(data);
      if (!write(data)) await drain();
    }
    if (eof) return;
  }
}

// Provisional Phase A record with an explicit mapping envelope to the
// measure contract (tabrun-measure/v1 draft, contract §§3-5). This is
// a capability collection, NOT a campaign report: it carries raw
// requested-vs-observed provenance per run and states which campaign
// blocks it does not collect, so no consumer mistakes it for one.
// pendingMeasureContract stays true until measure freezes v1 fields;
// the mapping already uses the draft's vocabulary where it exists.
export function buildPhaseARecord({host = {}, runs = [], externalTrace = null, recordedAt = null} = {}) {
  const trace = externalTrace ?? {attached: false, kind: null};
  const classified = runs.map(run => {
    const observedDevices = run.observedDevices ?? null;
    const evidenceKinds = [];
    if (Array.isArray(observedDevices) && observedDevices.length > 0) {
      evidenceKinds.push('graph-device-telemetry');
    }
    if (trace.attached) evidenceKinds.push('trace');
    return {
      label: run.label ?? null,
      runId: run.runId ?? null,
      // Contract §4 vocabulary (raw browser strings kept alongside).
      requestedEngine: run.requestedDeviceType ?? 'unknown',
      observedEngine: mapObservedEngine(observedDevices),
      // Raw per-run provenance, preserved verbatim — never replaced
      // by the mapped vocabulary above.
      requested: run.requested ?? null,
      requestedDeviceType: run.requestedDeviceType ?? null,
      observedDevices,
      graphDevices: run.graphDevices ?? null,
      dispatchDevices: run.dispatchDevices ?? null,
      dispatchCalls: run.dispatchCalls ?? null,
      dispatchForm: run.dispatchForm ?? null,
      dispatchCountsByForm: run.dispatchCountsByForm ?? null,
      errors: {
        run: run.error ?? null,
        lastFormError: run.lastFormError ?? null,
      },
      controlKind: run.controlKind ?? 'substantive',
      correlationEvidence: run.correlationEvidence ?? null,
      disabledValidation: run.disabledValidation ?? null,
      op: {stage: 'capability-projection', kind: 'matmul', substantive: true},
      evidence: {
        kinds: evidenceKinds,
        refId: trace.attached ? (trace.sha256 ?? null) : null,
      },
      substantive: run.substantive ?? null,
      negativeControl: run.negativeControl ?? null,
      opSupportLimits: run.opSupportLimits ?? null,
      classification: classifyEngineRun(run),
      ...(run.error ? {error: run.error} : {}),
    };
  });
  const counts = {};
  for (const r of classified) counts[r.classification.verdict] = (counts[r.classification.verdict] ?? 0) + 1;
  const controlRuns = classified.filter(r => r.controlKind === 'disabled-engine-control');
  const substantiveRuns = classified.filter(r => r.controlKind === 'substantive');
  return {
    schema: SCHEMA_PROVISIONAL,
    pendingMeasureContract: true,
    measureContract: {
      ref: MEASURE_CONTRACT_REF,
      schema: 'tabrun-measure/v1',
      mapping: 'device-probe-phaseA/v0-provisional -> tabrun-measure/v1 capability collection (Phase A single-engine only)',
      campaignReport: false,
      blocksNotCollected: ['model', 'placement', 'workloads', 'design', 'memory', 'runs', 'analysis', 'verdictsClaimed'],
    },
    phase: 'A',
    hybridClaim: false,
    crossEngine: false,
    // host.class is operator-asserted verbatim (review P2): preserved
    // as supplied, but provenance is marked explicitly — it is never
    // automatic target proof, whatever value the operator entered.
    host: {
      ...host,
      class: host.class ?? 'unknown',
      classProvenance: 'operator-asserted-no-auto-proof',
      label: host.label ?? null,
    },
    provenance: {
      recordedAt,
      collector: 'ember-device',
      rawRefs: trace.attached
        ? [{
            kind: trace.kind ?? 'trace',
            sha256: trace.sha256 ?? null,
            bytes: trace.bytes ?? null,
            markerFound: trace.markerFound === true,
          }]
        : [],
    },
    // Contract §5 control statuses, Phase A scope only. Clean cutover:
    // Phase A never verifies a disabled-engine control, so an attempted
    // cpu-context run exports 'attempted-unverified' and establishes
    // nothing; 'executed' is not emitted from JSON-supplied candidates.
    // Campaign-level counter pairing (positiveRefId/zeroedRefId)
    // belongs to a future campaign report / independent gate.
    controls: {
      disabledEngine: {
        status: controlRuns.length ? 'attempted-unverified' : 'missing',
        runs: controlRuns.length,
      },
      corruptedInput: {
        status: substantiveRuns.length > 0 &&
            substantiveRuns.every(r => r.negativeControl?.detected === true)
          ? 'detected' : 'undetected',
      },
    },
    externalTrace: trace,
    runs: classified,
    summary: {total: classified.length, byVerdict: counts},
  };
}

// opSupportLimits() returns host objects; normalize to plain JSON-safe
// data (primitives, capped arrays, capped depth, functions dropped).
export function sanitizeLimits(value) {
  const walk = (v, depth) => {
    if (v === null || v === undefined) return null;
    if (typeof v === 'string' || typeof v === 'boolean') return v;
    if (typeof v === 'number') return Number.isFinite(v) ? v : String(v);
    if (depth >= DEPTH_CAP) return '<truncated>';
    if (Array.isArray(v)) return v.slice(0, ARRAY_CAP).map(x => walk(x, depth + 1));
    if (typeof v === 'object') {
      const out = {};
      for (const key of Object.keys(v)) {
        const sv = walk(v[key], depth + 1);
        if (sv !== undefined) out[key] = sv;
      }
      return out;
    }
    return undefined;
  };
  return walk(value, 0);
}
