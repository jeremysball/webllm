// Windows Chrome page for the layer-0 V-projection probe (bundled by
// esbuild into checked.js for the guarded runner). Runs the shared
// matrix.mjs on the requested backend: 'wasm' (Chrome WASM CPU) or
// 'webnn' (context requested exactly as the original layer0.mjs:
// deviceType 'npu', basic graph optimization, ml-tensor preferred
// outputs read back via context.readTensor). test laptop has no NPU; the
// requested type and any dispatch device labels are recorded, and
// placement is labelled unknown unless the browser reports devices.
//
// window.run(params): {backend, repeat, kinds: 'seeded,fp16deq,int4',
//                      timing: bool, ortLabel: 'stable'|'dev'|undefined}
// With ortLabel set, the runtime-reported ORT version must equal the
// frozen label version or the whole page run is BLOCKED before any
// arm (JS/WASM pairing gate). Requested-WebNN arms with zero
// MLContext dispatches or non-ml-tensor outputs are blocked as
// silent fallback, never judged as passes (ort-ab.mjs).
import * as ort from 'onnxruntime-web/all';
import {buildRefs, firstDivergent, runArm, TAP_ORDER} from './matrix.mjs';
import {
  expectedOrtVersion, runtimeVersionOk, timingOrderForPair,
  TIMING_PROTOCOL, webnnFallbackBlock,
} from './ort-ab.mjs';
import {seededHiddenBits} from './reference.mjs';

const log = (kind, row) => console.info('TEST', kind, JSON.stringify(row));

function shortCmp(c) {
  return {
    max: c.maxAbs, mae: c.mae, pass: c.pass,
    fi: c.firstMismatch ? c.firstMismatch.index : -1,
    ...(c.firstMismatch ? {
      fa: c.firstMismatch.actual, fe: c.firstMismatch.expected,
    } : {}),
  };
}

if (typeof window !== 'undefined') window.run = async params => {
  const backend = params.backend ?? 'wasm';
  const repeat = params.repeat ?? 1;
  const kinds = (params.kinds ?? 'seeded,fp16deq,int4').split(',');
  const ortLabel = params.ortLabel ?? null;
  const runtimeOrtVersion = ort.env.versions?.web;
  let expectedOrt = null;
  let versionOk = null;
  if (ortLabel) {
    try {
      expectedOrt = expectedOrtVersion(ortLabel);
      versionOk = runtimeVersionOk(ortLabel, runtimeOrtVersion);
    } catch {
      versionOk = false;
    }
  }
  log('VPROBE_HOST', {
    ua: navigator.userAgent, ort: ort.env.versions,
    crossOriginIsolated, backend, repeat,
    ortLabel, expectedOrtVersion: expectedOrt,
    runtimeOrtVersion, versionOk,
  });
  if (ortLabel && !versionOk) {
    const reason = `runtime ort version ${runtimeOrtVersion} != expected ${expectedOrt} (${ortLabel})`;
    log('VPROBE_VERSION_MISMATCH', {backend, repeat, reason});
    return {status: 'blocked', blocked: [reason]};
  }
  ort.env.wasm.numThreads = TIMING_PROTOCOL.threads;
  ort.env.wasm.wasmPaths = {
    wasm: location.origin + '/runtime/ort-wasm-simd-threaded.jsep.wasm',
  };

  let context = null;
  const dispatchStats = {calls: 0, devices: []};
  if (backend === 'webnn') {
    context = await navigator.ml.createContext({deviceType: 'npu'});
    const seen = new Set();
    for (const name of ['dispatch', 'writeTensor', 'readTensor']) {
      const fn = context[name];
      if (!fn) continue;
      context[name] = function (...args) {
        if (name === 'dispatch') {
          dispatchStats.calls++;
          for (const d of args[0]?.devices ?? []) seen.add(String(d));
        }
        return fn.apply(this, args);
      };
    }
    dispatchStats.devicesSeen = seen;
    log('VPROBE_WEBNN', {
      requestedDeviceType: 'npu', contextCreated: true,
      hasMl: typeof navigator.ml !== 'undefined',
    });
  }

  const cache = new Map();
  async function loadGraph(name) {
    if (!cache.has(name)) {
      const response = await fetch('/graph/' + name);
      if (!response.ok) throw new Error(`${name} fetch ${response.status}`);
      cache.set(name, new Uint8Array(await response.arrayBuffer()));
    }
    return cache.get(name);
  }
  async function loadAux(name) {
    const response = await fetch('/graph/' + name);
    if (!response.ok) throw new Error(`${name} fetch ${response.status}`);
    return new Uint8Array(await response.arrayBuffer());
  }

  async function readAllHost(result) {
    const out = {};
    const outputLocations = [];
    for (const [name, tensor] of Object.entries(result)) {
      outputLocations.push(tensor.location);
      if (tensor.location === 'ml-tensor' && tensor.mlTensor) {
        const buf = await context.readTensor(tensor.mlTensor);
        const bits = new Uint16Array(buf.slice(0));
        out[name] = {data: bits, dims: tensor.dims};
        tensor.dispose();
      } else {
        out[name] = tensor;
      }
    }
    const block = webnnFallbackBlock({
      backend, dispatchCalls: dispatchStats.calls, outputLocations,
    });
    if (block) throw new Error(block);
    return out;
  }

  async function createSession(bytes) {
    const opts = backend === 'webnn' ? {
      graphOptimizationLevel: 'basic',
      executionProviders: [{name: 'webnn', context}],
      preferredOutputLocation: {
        normed: 'ml-tensor', v_pre: 'ml-tensor', v_new: 'ml-tensor',
        present_value: 'ml-tensor', y: 'ml-tensor',
      },
    } : {
      graphOptimizationLevel: 'basic', executionProviders: ['wasm'],
    };
    const session = await ort.InferenceSession.create(bytes, opts);
    if (backend !== 'webnn') return session;
    return {
      run: async feeds => readAllHost(await session.run(feeds)),
      release: () => session.release(),
    };
  }

  const hooks = {
    loadGraph,
    createSession,
    tensor: (dims, bits) =>
      new ort.Tensor('float16', new Uint16Array(bits), dims),
  };

  const refs = buildRefs({
    packedV: await loadAux('packed_v.q4'),
    seededV: await loadAux('seeded_v_weight.fp16.bin'),
    seededNorm: await loadAux('seeded_norm.fp16.bin'),
    prodNorm: await loadAux('norm_prod.fp16.bin'),
  });

  // Prefetch every graph before the lock: the runner blocks all
  // network after window.lock() (as in the original layer0 probe).
  for (const kind of kinds) {
    for (const rows of [1, 32]) {
      for (const variant of ['raw', 'norm']) {
        await loadGraph(`${kind}_rows${rows}_${variant}.onnx`);
      }
    }
  }
  if (params.timing && backend === 'wasm') {
    for (const rows of [1, 32]) {
      for (const kind of ['fp16deq', 'int4']) {
        await loadGraph(`timing_${kind}_rows${rows}.onnx`);
      }
    }
  }

  // Warm the ORT runtime (wasm/jsep binary fetch happens at first
  // session creation) before the lock blocks network, like the
  // original probe creating sessions before locking.
  try {
    const warm = await createSession(
      await loadGraph(`${kinds[0]}_rows1_raw.onnx`));
    const out = await warm.run({
      hidden: hooks.tensor([1, 1536], new Uint16Array(1536)),
      past_value: hooks.tensor([8, 128, 64], new Uint16Array(8 * 128 * 64)),
    });
    for (const t of Object.values(out)) t.dispose?.();
    await warm.release();
    log('VPROBE_WARMUP', {backend, ok: true});
  } catch (error) {
    log('VPROBE_WARMUP', {backend, ok: false,
      error: String(error).slice(0, 200)});
  }

  // All local fetches and session-independent setup done; arm the
  // runner network lock before the timed/recorded runs.
  await window.lock();

  const blocked = [];
  try {
    for (const kind of kinds) {
      for (const variant of ['raw', 'norm']) {
        let records;
        const dispBefore = dispatchStats.calls;
        try {
          records = await runArm(hooks, refs, {
            backend, kind, variant, repeat,
          });
        } catch (error) {
          blocked.push(`${kind}/${variant}: ${String(error).slice(0, 160)}`);
          log('VPROBE_ARM_ERROR', {
            backend, kind, variant, repeat, error: String(error).slice(0, 200),
          });
          continue;
        }
        for (const rec of records) {
          log('VPROBE_TAP', {
            backend: rec.backend, kind: rec.kind, variant: rec.variant,
            repeat: rec.repeat, tap: rec.tap,
            exact: rec.exact.exact, exactDiff: rec.exact.diff,
            exactMax: rec.exact.maxAbs, exactMae: rec.exact.mae,
            exactFi: rec.exact.firstMismatch
              ? rec.exact.firstMismatch.index : -1,
            sb: shortCmp(rec.serialVsBatch),
            sr: shortCmp(rec.serialVsRef),
            br: shortCmp(rec.batchVsRef),
          });
        }
        log('VPROBE_SUMMARY', {
          backend, kind, variant, repeat,
          firstDivergentSerial: firstDivergent(records, 'serial'),
          firstDivergentBatch: firstDivergent(records, 'batch'),
          taps: TAP_ORDER.join(','),
          dispatchCalls: dispatchStats.calls,
          dispatchDelta: dispatchStats.calls - dispBefore,
        });
      }
    }

    if (params.timing && backend === 'wasm') {
      const hiddenBits = seededHiddenBits();
      for (const rows of [1, 32]) {
        const feedsFor = () => ({
          hidden: hooks.tensor([rows, 1536],
            rows === 1 ? hiddenBits.subarray(0, 1536) : hiddenBits),
        });
        const sessions = {};
        for (const kind of ['fp16deq', 'int4']) {
          sessions[kind] = await ort.InferenceSession.create(
            await loadGraph(`timing_${kind}_rows${rows}.onnx`),
            {executionProviders: ['wasm'],
             graphOptimizationLevel: 'basic'});
        }
        try {
          const {warmups, minPairs: pairs} = TIMING_PROTOCOL;
          const samples = {fp16deq: [], int4: []};
          const pairFirst = [];
          for (const kind of ['fp16deq', 'int4']) {
            for (let w = 0; w < warmups; w++) {
              const out = await sessions[kind].run(feedsFor());
              out.y.dispose();
            }
          }
          for (let pair = 0; pair < pairs; pair++) {
            const order = timingOrderForPair(pair);
            pairFirst.push(order[0]);
            for (const kind of order) {
              const start = performance.now();
              const out = await sessions[kind].run(feedsFor());
              void out.y.data[0]; // host tensor: ready on await
              samples[kind].push(performance.now() - start);
              out.y.dispose();
            }
          }
          log('VPROBE_TIMING', {
            backend, repeat, rows, threads: ort.env.wasm.numThreads, warmups, pairs,
            pairFirst, fp16deqMs: samples.fp16deq, int4Ms: samples.int4,
          });
        } finally {
          await sessions.fp16deq.release();
          await sessions.int4.release();
        }
      }
    }
  } catch (error) {
    blocked.push(`fatal: ${String(error).slice(0, 200)}`);
    log('VPROBE_FATAL', {error: String(error).slice(0, 250)});
  }
  log('VPROBE_DONE', {
    backend, repeat, blocked,
    dispatchCalls: dispatchStats.calls,
    dispatchDevices: dispatchStats.devicesSeen
      ? [...dispatchStats.devicesSeen] : [],
    placement: backend === 'webnn'
      ? (dispatchStats.devicesSeen?.size ? 'reported' : 'unknown')
      : 'wasm-cpu',
  });
  return {status: blocked.length ? 'partial' : 'complete', blocked};
};
