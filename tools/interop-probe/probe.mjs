// Standalone browser capability + synchronization probe for Tabrun.
//
// Opt-in only: nothing here runs unless a person (or the guarded local
// runner) calls window.runInterop(params). Arms, per payload:
//   shared       one MLContext, two chained graphs/sessions, tensor
//                stays resident between stage 1 and stage 2
//   host         same context, forced host read (readTensor) between
//                stages and a fresh host-bound tensor for stage 2
//   independent  a second MLContext for stage 2, host bridge between
// Families: 'raw' (MLGraphBuilder graphs dispatched directly) and
// 'ort' (ORT-Web WebNN sessions, the production Tabrun path).
// Every arm ends with the SAME common final read (readTensor on the
// stage-2 output) and a bit-exact comparison against the known payload.
// A corrupted-input negative control must be flagged by that comparison.
// Timing splits submission (synchronous call return) from completion
// (awaited dispatch/run resolution and awaited final read). 2 warmups,
// then >=5 alternating pairs (order reverses every pair). Raw per-run
// records are logged as `TEST INTEROP_RUN {...}` lines and returned.
//
// Placement: requested deviceType and anything the browser actually
// reports (graph.devices / dispatch devices) are recorded separately.
// If the browser reports nothing, observed placement is 'unknown' —
// a context created with deviceType 'npu' is never, by itself, evidence
// of NPU execution, and timing is never used to claim zero-copy either.
import * as ort from 'onnxruntime-web/all';
import {
  PAYLOADS, makePayload, corruptCopy, exactCompare,
  pairedDeltasMs, pairOrderFor, summarizeArm, validComparison,
} from './core.mjs';

const now = () => performance.now();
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
const staticsOf = ctor => (typeof ctor === 'function'
  ? Object.getOwnPropertyNames(ctor).sort() : []);
const graphDevices = graph => {
  try {
    const d = graph?.devices;
    if (!d) return null;
    return [...d].map(v => String(v).slice(0, 160)).slice(0, 8);
  } catch (e) { return [`<getter threw ${e?.name}>`]; }
};

// The WebNN tensor-descriptor and dispatch shapes changed across spec
// revisions (modern {type, dimensions} + graph.dispatch vs the older
// {dataType, shape} + MLContext.dispatch used elsewhere in this repo).
// Detect empirically per browser instead of assuming either.
function makeApi(ctx, descForm) {
  const desc = n => (descForm === 'modern'
    ? {type: 'float32', dimensions: [n], writable: true, readable: true}
    : {dataType: 'float32', shape: [n], writable: true, readable: true});
  return {
    desc,
    createTensor: (c, n) => c.createTensor(desc(n)),
    async dispatch(graph, inputs, outputs) {
      const t0 = now();
      let promise = null;
      let form = 'none';
      if (typeof ctx.dispatch === 'function') {
        form = 'context.dispatch';
        promise = ctx.dispatch(graph, inputs, outputs) ?? null;
      } else if (typeof graph.dispatch === 'function') {
        form = 'graph.dispatch';
        promise = graph.dispatch(inputs, outputs) ?? null;
      } else {
        throw new TypeError('no dispatch entry point on context or graph');
      }
      const submitMs = now() - t0;
      let waitMs = null;
      if (promise && typeof promise.then === 'function') {
        const tw = now();
        await promise;
        waitMs = now() - tw;
      }
      return {submitMs, waitMs, form};
    },
  };
}

async function buildIdentity(ctx, api, n, inName, outName) {
  const builder = new MLGraphBuilder(ctx);
  const input = builder.input(inName, api.desc(n));
  const output = builder.identity(input);
  const graph = await builder.build({[outName]: output});
  return graph;
}

async function capabilityPhase(requestedDeviceType) {
  const cap = {
    ua: navigator.userAgent,
    crossOriginIsolated,
    hasMlGraphBuilder: typeof MLGraphBuilder !== 'undefined',
    hasMLTensor: typeof MLTensor !== 'undefined',
    hasMLContext: typeof MLContext !== 'undefined',
    hasMl: typeof navigator.ml !== 'undefined',
    hasGpu: typeof navigator.gpu !== 'undefined',
    mlStatics: staticsOf(navigator.ml?.constructor),
    mlProtoProps: namesOf(navigator.ml),
    mlContextProtoProps: typeof MLContext !== 'undefined'
      ? Object.getOwnPropertyNames(MLContext.prototype).sort() : [],
    mlTensorProtoProps: typeof MLTensor !== 'undefined'
      ? Object.getOwnPropertyNames(MLTensor.prototype).sort() : [],
    mlTensorStatics: staticsOf(typeof MLTensor !== 'undefined' ? MLTensor : null),
    hasMLWebGPUInterop: typeof globalThis.MLWebGPUInterop !== 'undefined',
    contexts: {}, webgpu: {}, interop: {}, ownership: {},
    descForm: null, dispatchForms: [],
  };
  const contexts = {};
  if (cap.hasMl && typeof navigator.ml.createContext === 'function') {
    for (const req of [{deviceType: 'npu'}, {deviceType: 'gpu'},
      {deviceType: 'cpu'}, {}]) {
      const key = req.deviceType ?? 'default';
      const rec = {requested: req};
      try {
        const ctx = await navigator.ml.createContext(req);
        contexts[key] = ctx;
        rec.ok = true;
        rec.instanceProps = namesOf(ctx);
        if (cap.hasMlGraphBuilder) {
          for (const form of ['modern', 'legacy']) {
            try {
              const api = makeApi(ctx, form);
              const n = 4;
              const graph = await buildIdentity(ctx, api, n, 'x', 'y');
              const inp = await api.createTensor(ctx, n);
              const out = await api.createTensor(ctx, n);
              await ctx.writeTensor(inp, new Float32Array([1, 2, 3, 4]));
              const d = await api.dispatch(graph, {x: inp}, {y: out});
              cap.dispatchForms.push(d.form);
              const buf = await ctx.readTensor(out);
              const got = new Float32Array(buf.slice(0));
              rec.ping = {
                descForm: form, dispatchForm: d.form,
                exact: got[0] === 1 && got[1] === 2 && got[2] === 3 && got[3] === 4,
                graphDevices: graphDevices(graph),
                destroyType: typeof out.destroy,
              };
              if (!cap.descForm) cap.descForm = form;
              break;
            } catch (e) { rec.pingError = {...errText(e), descForm: form}; }
          }
        }
      } catch (e) { rec.ok = false; rec.error = errText(e); }
      cap.contexts[key] = rec;
    }
  }
  // WebGPU surface + interop feature detection (attempts only where a
  // named, shaped entry point exists; absence is recorded, not guessed).
  let gpuDevice = null;
  if (cap.hasGpu) {
    const wg = cap.webgpu;
    try {
      let adapter = null;
      try { adapter = await navigator.gpu.requestAdapter(); }
      catch (e) { wg.firstAdapterError = errText(e); }
      if (!adapter) {
        try {
          adapter = await navigator.gpu.requestAdapter(
            {powerPreference: 'high-performance'});
        } catch (e) { wg.secondAdapterError = errText(e); }
      }
      wg.adapterPresent = !!adapter;
      const info = adapter?.info;
      if (info) wg.adapterInfo = {
        vendor: info.vendor, architecture: info.architecture,
        device: info.device, description: info.description,
      };
      if (adapter) {
        const dev = await adapter.requestDevice();
        gpuDevice = dev;
        wg.deviceCreated = !!dev;
        wg.deviceFeatures = dev ? [...(dev.features ?? [])].slice(0, 32) : [];
      }
    } catch (e) { wg.error = errText(e); }
  }
  const interopNames = [...cap.mlTensorProtoProps, ...cap.mlTensorStatics,
    ...cap.mlContextProtoProps]
    .filter(n => /export|import|external|gpu/i.test(n));
  cap.interop = {
    candidateMethodNames: [...new Set(interopNames)],
    createContextWithGpuDevice: 'not-attempted',
  };
  if (gpuDevice && cap.hasMl) {
    try {
      const wctx = await navigator.ml.createContext({device: gpuDevice});
      cap.interop.createContextWithGpuDevice = {
        ok: true, instanceProps: namesOf(wctx),
      };
      contexts.webgpu = wctx;
    } catch (e) {
      cap.interop.createContextWithGpuDevice = {ok: false, error: errText(e)};
    }
  }
  // Ownership return: MLTensor.destroy where the platform offers it,
  // exercised on an already-consumed ping tensor; error is data.
  const primary = contexts[requestedDeviceType] ?? contexts.npu
    ?? contexts.gpu ?? contexts.cpu ?? contexts.default ?? null;
  if (primary && cap.descForm) {
    try {
      const api = makeApi(primary, cap.descForm);
      const t = await api.createTensor(primary, 4);
      cap.ownership.destroyType = typeof t.destroy;
      if (typeof t.destroy === 'function') {
        t.destroy();
        cap.ownership.destroyOnSpentTensor = 'returned';
      } else {
        cap.ownership.destroyOnSpentTensor = 'absent';
      }
    } catch (e) {
      cap.ownership.destroyOnSpentTensor = {error: errText(e)};
    }
  }
  // WebGPU export where the platform offers the shaped entry points
  // (MLContext.createExportableTensor + MLTensor.gpuDevice /
  // MLContext.exportToGPU in current Chrome). Attempted only when the
  // named methods exist; every outcome is recorded, never assumed.
  if (primary && cap.descForm && typeof primary.createExportableTensor === 'function') {
    const attempt = {};
    try {
      const api = makeApi(primary, cap.descForm);
      // Chrome's createExportableTensor requires 2 arguments; the
      // shaped candidates are (descriptor, gpuDevice) then
      // (descriptor, undefined). Each failure is recorded verbatim.
      const candidates = gpuDevice ? [gpuDevice, undefined] : [undefined];
      let t = null;
      const createErrors = [];
      for (const second of candidates) {
        try { t = await primary.createExportableTensor(api.desc(4), second); break; }
        catch (e) { createErrors.push(errText(e)); }
      }
      if (createErrors.length) attempt.createErrors = createErrors;
      if (!t) throw new TypeError('createExportableTensor rejected all candidates');
      attempt.created = true;
      attempt.tensorProps = namesOf(t);
      try {
        const gd = t.gpuDevice;
        attempt.gpuDeviceType = gd === null ? 'null'
          : (gd?.constructor?.name ?? typeof gd);
        attempt.gpuDeviceIsBufferLike = !!gd && typeof gd === 'object';
      } catch (e) { attempt.gpuDeviceError = errText(e); }
      if (typeof primary.exportToGPU === 'function') {
        try {
          const exported = await primary.exportToGPU(t);
          attempt.exportToGPU = {
            ok: true,
            resultType: exported?.constructor?.name ?? typeof exported,
          };
        } catch (e) { attempt.exportToGPU = {ok: false, error: errText(e)}; }
      }
      try { t.destroy?.(); attempt.destroyAfterExport = 'returned'; }
      catch (e) { attempt.destroyAfterExport = errText(e); }
    } catch (e) { attempt.error = errText(e); }
    cap.interop.exportAttempt = attempt;
  } else {
    cap.interop.exportAttempt = 'no createExportableTensor on primary context';
  }
  cap.requestedDeviceType = requestedDeviceType;
  cap.primaryContextKey = primary === contexts[requestedDeviceType]
    ? requestedDeviceType
    : (Object.keys(contexts).find(k => contexts[k] === primary) ?? null);
  return {cap, contexts, primary};
}

async function rawSetup(ctx, cap, elements) {
  const api = makeApi(ctx, cap.descForm);
  const g1 = await buildIdentity(ctx, api, elements, 'x', 'mid');
  const g2 = await buildIdentity(ctx, api, elements, 'mid', 'y');
  const mk = () => ctx.createTensor(api.desc(elements));
  const tensors = {
    input: await mk(), mid: await mk(), out: await mk(), bridge: await mk(),
  };
  return {
    api, g1, g2, tensors,
    devices: {g1: graphDevices(g1), g2: graphDevices(g2)},
  };
}

async function rawRun(setup, ctx, arm, data, expected) {
  const {api, g1, g2, tensors} = setup;
  const rec = {arm, totalMs: null, exactPass: null};
  const tAll = now();
  let p = ctx.writeTensor(tensors.input, data);
  rec.writeSubmitMs = now() - tAll;
  if (p?.then) await p;
  const d1 = await api.dispatch(g1, {x: tensors.input}, {mid: tensors.mid});
  rec.dispatch1SubmitMs = d1.submitMs;
  rec.dispatch1WaitMs = d1.waitMs;
  rec.dispatchForm = d1.form;
  // No dispatch promise on this platform form: runMs stays null rather
  // than a misleading 0; completion is proven by the awaited final read.
  rec.runMs = d1.waitMs;
  if (arm === 'shared') {
    const d2 = await api.dispatch(g2, {mid: tensors.mid}, {y: tensors.out});
    rec.dispatch2SubmitMs = d2.submitMs;
    rec.dispatch2WaitMs = d2.waitMs;
    rec.runMs = rec.runMs !== null && d2.waitMs !== null
      ? rec.runMs + d2.waitMs : null;
  } else {
    const tRead = now();
    const midBytes = await ctx.readTensor(tensors.mid);
    rec.hostReadMs = now() - tRead;
    const bridge = new Float32Array(midBytes.slice(0));
    const tW = now();
    p = ctx.writeTensor(tensors.bridge, bridge);
    rec.bridgeWriteSubmitMs = now() - tW;
    if (p?.then) await p;
    rec.bridgeWriteWaitMs = now() - tW - rec.bridgeWriteSubmitMs;
    const d2 = await api.dispatch(g2, {mid: tensors.bridge}, {y: tensors.out});
    rec.dispatch2SubmitMs = d2.submitMs;
    rec.dispatch2WaitMs = d2.waitMs;
    rec.runMs = rec.runMs !== null && d2.waitMs !== null
      ? rec.runMs + d2.waitMs : null;
  }
  const tFinal = now();
  const finalPromise = ctx.readTensor(tensors.out);
  rec.finalReadSubmitMs = now() - tFinal;
  const finalBuf = await finalPromise;
  rec.finalReadMs = now() - tFinal;
  const actual = new Float32Array(finalBuf.slice(0));
  const cmp = exactCompare(actual, expected);
  rec.exactPass = cmp.pass;
  rec.exactDiff = cmp.diff;
  rec.firstMismatch = cmp.firstMismatch;
  rec.totalMs = now() - tAll;
  rec.completionEvidence = rec.dispatch1WaitMs !== null
    ? 'dispatch-promise+final-read' : 'final-read';
  return rec;
}

function wrapContext(ctx) {
  const stats = {dispatchCalls: 0, devicesSeen: new Set()};
  for (const name of ['dispatch', 'writeTensor', 'readTensor']) {
    const fn = ctx[name];
    if (!fn) continue;
    ctx[name] = function (...args) {
      if (name === 'dispatch') {
        stats.dispatchCalls++;
        for (const d of args[0]?.devices ?? []) {
          stats.devicesSeen.add(String(d).slice(0, 160));
        }
      }
      return fn.apply(this, args);
    };
  }
  return stats;
}

async function fetchGraphBytes(elements) {
  const res = await fetch(`/graph/identity_${elements}.onnx`);
  if (!res.ok) throw new Error(`graph fetch ${res.status}`);
  return new Uint8Array(await res.arrayBuffer());
}

async function ortSetup(ctx, bytes, elements) {
  const session = await ort.InferenceSession.create(bytes, {
    graphOptimizationLevel: 'basic',
    executionProviders: [{name: 'webnn', context: ctx}],
    preferredOutputLocation: {y: 'ml-tensor'},
  });
  // ORT names the single output 'y' in our graphs; stage-2 sessions are
  // created by the caller with the same bytes, so output name matches.
  return session;
}

async function ortRun(sessions, ctxs, arm, data, expected, stats) {
  const {s1, s2shared, s2independent} = sessions;
  const s2 = arm === 'independent' ? s2independent : s2shared;
  // Stage 1 always runs on the shared context, so its output tensor can
  // only be read there; stage 2's output belongs to its own context.
  const ctxBridge = ctxs.shared;
  const ctxFinal = arm === 'independent' ? ctxs.independent : ctxs.shared;
  const rec = {arm, totalMs: null, exactPass: null};
  const dispatchesBefore = stats.shared.dispatchCalls
    + stats.independent.dispatchCalls;
  const tAll = now();
  const hostTensor = new ort.Tensor('float32', data, [data.length]);
  const tRun1 = now();
  const p1 = s1.run({x: hostTensor});
  rec.run1SubmitMs = now() - tRun1;
  const r1 = await p1;
  rec.run1Ms = now() - tRun1;
  rec.stage1OutputLocation = r1.y?.location ?? null;
  rec.stage1HasMlTensor = !!r1.y?.mlTensor;
  let run2Input = null;
  if (arm === 'shared') {
    run2Input = r1.y;
  } else {
    const tRead = now();
    const midBytes = await ctxBridge.readTensor(r1.y.mlTensor);
    rec.hostReadMs = now() - tRead;
    run2Input = new ort.Tensor('float32',
      new Float32Array(midBytes.slice(0)), r1.y.dims ?? [data.length]);
  }
  // Stage-2 graph input is named 'x' in the shared identity graph file;
  // both sessions consume named feeds, so feed by that name.
  const tRun2 = now();
  const p2 = s2.run({x: run2Input});
  rec.run2SubmitMs = now() - tRun2;
  const r2 = await p2;
  rec.run2Ms = now() - tRun2;
  rec.stage2OutputLocation = r2.y?.location ?? null;
  try { r1.y.dispose?.(); rec.stage1Dispose = 'returned'; }
  catch (e) { rec.stage1Dispose = errText(e); }
  const tFinal = now();
  const fp = ctxFinal.readTensor(r2.y.mlTensor);
  rec.finalReadSubmitMs = now() - tFinal;
  const finalBuf = await fp;
  rec.finalReadMs = now() - tFinal;
  const actual = new Float32Array(finalBuf.slice(0));
  const cmp = exactCompare(actual, expected);
  rec.exactPass = cmp.pass;
  rec.exactDiff = cmp.diff;
  rec.firstMismatch = cmp.firstMismatch;
  rec.runMs = rec.run1Ms + rec.run2Ms;
  rec.totalMs = now() - tAll;
  rec.dispatchCalls = (stats.shared.dispatchCalls
    + stats.independent.dispatchCalls) - dispatchesBefore;
  try { r2.y.dispose?.(); } catch { /* recorded on stage1 only */ }
  return rec;
}

if (typeof window !== 'undefined') window.runInterop = async params => {
  const deviceType = params?.deviceType ?? 'npu';
  const pairs = params?.pairs ?? 5;
  const warmups = params?.warmups ?? 2;
  const families = params?.families ?? ['raw', 'ort'];
  const payloadNames = params?.payloads ?? PAYLOADS.map(p => p.name);
  log('INTEROP_HOST', {ua: navigator.userAgent, ort: ort.env.versions});
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmPaths = {
    wasm: location.origin + '/runtime/ort-wasm-simd-threaded.jsep.wasm',
  };

  const {cap, contexts, primary} = await capabilityPhase(deviceType);
  log('INTEROP_CAPABILITY', cap);
  const results = [];
  const summaries = [];
  const negativeControls = [];
  const familyStatus = {};

  if (!primary) {
    log('INTEROP_DONE', {status: 'no-webnn-context', cap: 'see INTEROP_CAPABILITY'});
    return {status: 'no-webnn-context', capability: cap, results, summaries,
      negativeControls, familyStatus};
  }
  const sharedStats = wrapContext(primary);
  let independentCtx = null;
  let independentStats = {dispatchCalls: 0, devicesSeen: new Set()};
  try {
    independentCtx = await navigator.ml.createContext({deviceType});
    independentStats = wrapContext(independentCtx);
    familyStatus.independentContext = {ok: true, requestedDeviceType: deviceType};
  } catch (e) {
    familyStatus.independentContext = {ok: false, error: errText(e)};
  }

  // Setup phase (graph fetches + session creation) before the runner's
  // network lock; warmups/pairs/negative control are local-only.
  const setups = {}; // key: family:payloadName -> setup record
  for (const payload of PAYLOADS.filter(p => payloadNames.includes(p.name))) {
    if (families.includes('raw') && cap.descForm) {
      try {
        const shared = await rawSetup(primary, cap, payload.elements);
        const indep = independentCtx
          ? await rawSetup(independentCtx, cap, payload.elements) : null;
        setups[`raw:${payload.name}`] = {shared, independent: indep};
        familyStatus[`raw:${payload.name}`] = {
          ok: true, devices: shared.devices,
          independentDevices: indep?.devices ?? null,
        };
      } catch (e) {
        familyStatus[`raw:${payload.name}`] = {ok: false, error: errText(e)};
      }
    }
    if (families.includes('ort')) {
      try {
        const bytes = await fetchGraphBytes(payload.elements);
        const s1 = await ortSetup(primary, bytes, payload.elements);
        const s2shared = await ortSetup(primary, bytes, payload.elements);
        const s2independent = independentCtx
          ? await ortSetup(independentCtx, bytes, payload.elements) : null;
        setups[`ort:${payload.name}`] = {s1, s2shared, s2independent, bytes};
        familyStatus[`ort:${payload.name}`] = {ok: true};
      } catch (e) {
        familyStatus[`ort:${payload.name}`] = {ok: false, error: errText(e)};
      }
    }
  }

  if (typeof window.lock === 'function') await window.lock();

  const armNames = ['shared', 'host', 'independent'];
  async function invoke(family, payload, arm, data, expected) {
    const st = setups[`${family}:${payload.name}`];
    if (family === 'raw') {
      const setup = arm === 'independent' ? st.independent : st.shared;
      if (!setup) throw new TypeError('independent-context setup unavailable');
      // 'independent' takes the host-bridge path inside rawRun, on its
      // own context pair.
      return rawRun(setup, arm === 'independent' ? independentCtx : primary,
        arm, data, expected);
    }
    if (arm === 'independent' && !st.s2independent) {
      throw new TypeError('independent-context ORT setup unavailable');
    }
    return ortRun({s1: st.s1, s2shared: st.s2shared,
      s2independent: st.s2independent},
      {shared: primary, independent: independentCtx},
      arm, data, expected,
      {shared: sharedStats, independent: independentStats});
  }

  for (const payload of PAYLOADS.filter(p => payloadNames.includes(p.name))) {
    const expected = makePayload(payload.elements);
    for (const family of families) {
      const key = `${family}:${payload.name}`;
      if (!setups[key]) { summaries.push({family, payload: payload.name, status: 'setup-failed'}); continue; }
      const runArm = async (arm, phase, pairIndex, data, exp) => {
        const base = {family, payload: payload.name, bytes: payload.bytes,
          elements: payload.elements, arm, phase, pairIndex};
        try {
          const rec = await invoke(family, payload, arm, data, exp);
          const row = {...base, ...rec};
          results.push(row);
          log('INTEROP_RUN', row);
          return row;
        } catch (e) {
          const row = {...base, error: errText(e), exactPass: false};
          results.push(row);
          log('INTEROP_RUN', row);
          return row;
        }
      };
      // Warmups (correctness must pass before any timing is trusted).
      let warmupOk = true;
      for (let w = 0; w < warmups; w++) {
        for (const arm of armNames) {
          if (arm === 'independent' && !independentCtx) continue;
          const row = await runArm(arm, 'warmup', w, expected, expected);
          if (!row.exactPass) warmupOk = false;
        }
      }
      // Negative control: corrupted payload through the host bridge.
      {
        const corrupted = corruptCopy(expected);
        const row = await runArm('host', 'negative-control', 0, corrupted, expected);
        negativeControls.push({
          family, payload: payload.name, arm: 'host',
          detected: row.exactPass === false && (row.exactDiff ?? 0) > 0,
          exactPass: row.exactPass, exactDiff: row.exactDiff ?? null,
          error: row.error ?? null,
        });
      }
      if (!warmupOk) {
        summaries.push({family, payload: payload.name,
          status: 'warmup-exact-failed', warmupExactPass: false});
        continue;
      }
      const detected = negativeControls.at(-1)?.detected;
      if (!detected) {
        summaries.push({family, payload: payload.name, status: 'negative-control-failed'});
        continue;
      }
      const timedByArm = {shared: [], host: [], independent: []};
      for (let p = 0; p < pairs; p++) {
        for (const arm of pairOrderFor(p, armNames)) {
          if (arm === 'independent' && !independentCtx) continue;
          const row = await runArm(arm, 'timed', p, expected, expected);
          timedByArm[arm]?.push(row);
        }
      }
      if (!validComparison(detected, Object.values(timedByArm).flat())) {
        summaries.push({family, payload: payload.name, status: 'timed-exact-failed'});
        continue;
      }
      for (const arm of armNames) {
        const runs = timedByArm[arm] ?? [];
        if (!runs.length) continue;
        summaries.push({
          family, payload: payload.name, arm, status: 'timed',
          ...summarizeArm(runs),
          totalsMs: runs.map(r => r.totalMs),
          runMsValues: runs.map(r => r.runMs),
          exactPasses: runs.filter(r => r.exactPass).length,
          n: runs.length,
        });
      }
      const delta = (a, b) => pairedDeltasMs(
        (timedByArm[a] ?? []).map(r => r.totalMs),
        (timedByArm[b] ?? []).map(r => r.totalMs));
      summaries.push({
        family, payload: payload.name, arm: 'paired-deltas',
        sharedMinusHostTotalMs: delta('shared', 'host'),
        sharedMinusIndependentTotalMs: delta('shared', 'independent'),
      });
    }
  }

  const observed = {
    dispatchDevices: {
      shared: [...sharedStats.devicesSeen],
      independent: [...independentStats.devicesSeen],
    },
    dispatchCalls: {
      shared: sharedStats.dispatchCalls,
      independent: independentStats.dispatchCalls,
    },
  };
  const placement = observed.dispatchDevices.shared.length ||
    observed.dispatchDevices.independent.length
    ? 'reported-by-browser' : 'unknown';
  log('INTEROP_DONE', {status: 'complete', placement, observed});
  const out = {status: 'complete', capability: cap, placement, observed,
    familyStatus, results, summaries, negativeControls,
    requestedDeviceType: deviceType};
  const pre = document.getElementById('out');
  if (pre) pre.textContent = JSON.stringify(out, null, 1);
  return out;
};
