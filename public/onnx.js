import * as ort from 'onnxruntime-web/all';
import { Tokenizer } from '@huggingface/tokenizers';
import { selectedONNXSource, onnxCacheKey, sourceManifest } from './onnx-source.js';
import { stageONNX } from './onnx-stage.js';
import { inputCheckpoint, paintCheckpoint } from './ui-checkpoint.js';
import { observeDispatch } from './webnn-dispatch.js';
import { createDecodeTimings } from './webnn-timing.js';
import { createInt4Model } from './onnx-int4.js';
import { cachedInt4 } from './onnx-int4-source.js';
import {runPinnedKV} from './components/webnn-kv-probe.ts';
import {evaluateDiagnosticPreflight}
  from './components/webnn-diagnostic-recovery.ts';
import {createBenchmarkCounters, classifyTensorPurpose}
  from './webnn-instrumentation.js';

// Opt-in benchmark counters are disabled unless a benchmark run supplies
// enabled counters; the shared disabled instance records nothing.
const DISABLED_COUNTERS = createBenchmarkCounters();

const modelFiles = __ONNX_FILES__;
const contextLimit = 4096;
const cacheNames = Array.from({ length: 28 }, (_, layer) => [
  layer + '.key', layer + '.value',
]).flat();

let model;
let int4;
let tokenizer;
let context;
let dispatches;
let modelSource;

export function hasResidentONNX() {
  return Boolean(model || int4);
}

export async function releaseONNX() {
  const session = int4 ?? model;
  int4 = undefined;
  const oldContext = context;
  model = undefined;
  tokenizer = undefined;
  modelSource = undefined;
  context = undefined;
  dispatches = undefined;
  try {
    await session?.release();
  } finally {
    oldContext?.destroy?.();
  }
}

async function loadONNX(onStatus, onProgress, signal, id, onRun, prepared, backend = 'webnn', note) {
  signal.throwIfAborted();
  const source = prepared?.source ?? selectedONNXSource();
  const cpu = backend === 'onnx-cpu';
  if (cpu && id !== 'k2-onnx') throw new Error('ONNX CPU supports FP16 only.');
  const key = JSON.stringify([source.id, id, backend]);
  const prepareStart = performance.now();
  let saved;
  note?.('cache-check');
  if (id === 'k2-onnx-int4' && !prepared) {
    onStatus('Checking saved INT4 model files…');
    saved = await cachedInt4(source, modelFiles, signal);
    note?.(saved ? 'cache-hit' : 'cache-miss');
    if (!saved) throw new Error('INT4 files are missing for the selected source. Choose Prepare model in Models before sending.');
  }
  if (cpu && !prepared) {
    saved = await cachedFP16(source, signal);
    note?.(saved ? 'cache-hit' : 'cache-miss');
    if (!saved) throw new Error(
      'FP16 files are missing. Use Models → Prepare model before sending.');
  }
  if ((int4 || model) && modelSource === key) {
    note?.('cache-hit');
    return true;
  }
  await releaseONNX();
  if (typeof Float16Array === 'undefined') throw new Error('FP16 tensors require a newer browser.');
  if (!cpu && !navigator.ml) throw new Error(
    'WebNN is unavailable in this browser. Use the WebNN NPU check below.');
  onStatus('Checking K2 ONNX model files…');
  const read = prepared?.read ?? saved ?? await stageONNX(source, id, onStatus, onProgress, signal, note);
  onRun?.({stage:'Saved files ready', ms:performance.now()-prepareStart, setup:true});
  note?.('load');
  const initializeStart = performance.now();
  try {
    signal.throwIfAborted();
    if (!cpu) {
      onStatus('Requesting a WebNN NPU context…');
      await paintCheckpoint(signal);
      context = await navigator.ml.createContext({ deviceType: 'npu' });
      dispatches = observeDispatch(context);
    }
    signal.throwIfAborted();
    ort.env.wasm.wasmPaths = { wasm: wasmURL() };
    if (prepared) ort.env.wasm.wasmBinary = prepared.wasm;
    async function cachedResponse(path) {
      signal.throwIfAborted();
      const response = await read(path);
      if (!response) throw new Error(`${path} was removed from browser storage. Prepare the model and retry.`);
      return response;
    }
    const [vocab, config] = await Promise.all([
      cachedResponse('tokenizer.json').then((response) => response.json()),
      cachedResponse('tokenizer_config.json').then((response) => response.json()),
    ]);
    tokenizer = new Tokenizer(vocab, config);
    if (id === 'k2-onnx-int4') {
      int4 = createInt4Model(context, read, onStatus);
      modelSource = key;
      onRun?.({stage:'WebNN context and tokenizer', ms:performance.now()-initializeStart, setup:true});
      return;
    }
    onStatus('Loading cached weights and initializing ONNX…');
    const graph = new Uint8Array(await (await cachedResponse('model.onnx')).arrayBuffer());
    const externalData = [];
    const checkpoint = inputCheckpoint(signal);
    for (const { path } of (await fp16Files(source, signal) ?? modelFiles)) {
      if (!path.endsWith('.weight')) continue;
      const data = new Uint8Array(await (await cachedResponse(path)).arrayBuffer());
      externalData.push({ path, data });
      await checkpoint();
    }
    signal.throwIfAborted();
    onStatus(cpu ? 'Initializing K2 FP16 on ONNX CPU…' :
      'Compiling K2 FP16 on WebNN…');
    await paintCheckpoint(signal);
    const previousBinary = ort.env.wasm.wasmBinary;
    try {
      if (cpu && !prepared) ort.env.wasm.wasmBinary = await loadWasm(signal);
      const executionProviders = cpu ? ['wasm'] :
        [{name: 'webnn', deviceType: 'npu', context}];
      model = await ort.InferenceSession.create(graph, {
        externalData, executionProviders, graphOptimizationLevel: 'disabled'
      });
    } finally {
      ort.env.wasm.wasmBinary = previousBinary;
    }
    signal.throwIfAborted();
    modelSource = key;
    onRun?.({stage:'FP16 session initialization', ms:performance.now()-initializeStart, setup:true});
  } catch (error) {
    await releaseONNX().catch(() => {});
    throw error;
  }
}

function makeInputs(tokens, pastLength, cache) {
  const length = tokens.length;
  const total = pastLength + length;
  const mask = new Uint16Array(length * total);
  for (let row = 0; row < length; row++) {
    // IEEE binary16 encoding of -65504, the mask used by the exporter.
    mask.fill(0xfbff, row * total + pastLength + row + 1, (row + 1) * total);
  }

  const feeds = {
    input_ids: new ort.Tensor('int64', BigInt64Array.from(tokens, BigInt), [1, length]),
    position_ids: new ort.Tensor('int64', BigInt64Array.from(tokens, (_, i) => BigInt(pastLength + i)), [1, length]),
    attention_mask: new ort.Tensor('float16', mask, [1, 1, length, total]),
  };
  for (const name of cacheNames) {
    feeds['past.' + name] = cache?.['present.' + name]
      ?? new ort.Tensor('float16', new Uint16Array(0), [1, 8, 0, 64]);
  }
  return feeds;
}

const encode = value => tokenizer.encode(value, { add_special_tokens: false }).ids;
const decode = ids => tokenizer.decode(ids, { skip_special_tokens: false });

export function classifyONNXFailure(error) {
  const message = error instanceof Error ? error.message : '';
  const code = /ERROR_CODE:\s*(\d+)/.exec(message)?.[1];
  const failure = /bad_alloc|out of memory|memory allocation/i.test(message)
    ? 'allocation' : 'runtime';
  return {failure, ...(code ? {ortErrorCode:Number(code)} : {})};
}


async function generate(tokens, limit, onStatus, onToken, signal, preset, synthetic = false, preparedTurn, backend = 'webnn', counters = DISABLED_COUNTERS) {
  signal.throwIfAborted();

  const promptLength = tokens.length;
  const initStart = performance.now();
  const turn = preparedTurn ?? await int4?.begin(promptLength + limit, signal, onStatus);
  const cpu = backend === 'onnx-cpu';
  counters.setRequestedDevice(cpu ? 'cpu' : 'npu');
  const contextInfo = { preset,
    requestedDevice: cpu ? 'cpu' : 'npu',
    executionProvider: cpu ? 'wasm' : 'webnn',
    wasmConfiguredThreads: ort.env.wasm.numThreads,
    promptTokens: promptLength,
    requestedSlots: preparedTurn ? int4Slots : promptLength + limit, capacity: turn?.capacity ?? null };
  if (turn && !preparedTurn) onToken({run:{...contextInfo,stage:turn.rebuilt?'INT4 compiling and preparing KV':'INT4 preparing KV',ms:performance.now()-initStart,setup:true}});
  const timing = createDecodeTimings();
  onToken({ prompt: { total: promptLength, processed: 0 }, tokens: 0 });
  onStatus(cpu ? 'Processing prompt on ONNX CPU…' :
    'Processing prompt on WebNN…');
  dispatches?.watchKV(turn?.capacity ?? 0);
  let pastLength = 0;
  let cache, failed = false;
  const generated = [];
  let finishReason = 'length';
  try {
    for (let i = 0; i < limit; i++) {
      signal.throwIfAborted();
      dispatches?.reset();
      const runStart = performance.now();
      const stage = i === 0 ? 'Prefill' : 'Decode';
      const run = { ...contextInfo, stage, pastTokens: pastLength };
      let logits;
      try {
        if (turn) {
          logits = (await counters.timed(
            stage === 'Prefill' ? 'prefill' : 'decode',
            () => stage === 'Prefill'
              ? turn.prefill(tokens, signal, processed => onToken({
                  prompt: { total: promptLength, processed }, tokens: 0,
                }))
              : turn.step(tokens[0], true, signal))).value;
          run.deviceCacheBytes = turn.deviceCacheBytes;
          Object.assign(run, turn.cost());
        } else {
          const feeds = makeInputs(tokens, pastLength, cache);
          let next;
          try {
            const timedRun = await counters.timed(
              stage === 'Prefill' ? 'prefill' : 'decode', () => model.run(feeds));
            next = timedRun.value;
            if (timedRun.completionMs !== null) {
              run.sessionMs = timedRun.completionMs;
              run.submitMs = timedRun.submitMs;
              run.waitMs = timedRun.waitMs;
            }
          }
          finally {
            Object.values(feeds).forEach(tensor => tensor.dispose());
            cache = undefined;
          }
          logits = next.logits;
          delete next.logits;
          cache = next;
          run.hostCacheBytes = Object.values(cache).reduce((bytes, tensor) =>
            bytes + (tensor.location === 'cpu' ? tensor.data.byteLength : 0), 0);
          if (counters.enabled) {
            counters.observeDevices(dispatches?.report().devices);
            for (const [name, tensor] of Object.entries(cache)) {
              counters.recordCall(tensor.location === 'cpu' ? 'read' : 'dispatch',
                classifyTensorPurpose(name, tensor),
                tensor.location === 'cpu' ? tensor.data.byteLength : 0);
            }
          }
        }
      } catch (error) {
        failed = true;
        onToken({run:{...run, stage:stage+' failed',
          ms:performance.now()-runStart, ...dispatches?.report(),
          ...classifyONNXFailure(error)}});
        throw error;
      }
      const dispatchReport = dispatches?.report();
      Object.assign(run, {ms:performance.now() - runStart}, dispatchReport);
      if (counters.enabled) {
        counters.observeDevices(dispatchReport?.devices);
        if (stage === 'Prefill') counters.noteWarmFirstToken(run.ms);
      }
      if (cpu) {
        run.devices = ['cpu'];
        run.placementBasis = 'wasm-only-session';
      }
      const values = new Float16Array(logits.data.buffer, logits.data.byteOffset, logits.data.length);
      const best = (await counters.timed('sampling', () => {
        let found = 0;
        for (let j = 1; j < values.length; j++) if (values[j] > values[found]) found = j;
        return found;
      })).value;
      logits.dispose();
      if (stage==='Decode') {
        const decodeMs = performance.now() - runStart;
        counters.noteDecode(decodeMs);
        run.steady = (!synthetic && (best === 1 || best === 64019)) ?
          timing.report() : timing.add(decodeMs);
      }
      signal.throwIfAborted();
      if (synthetic) {
        if (stage === 'Decode') run.steady = timing.report();
        pastLength += tokens.length;
        tokens = [100 + i];
        onToken({ run, tokens: i + 1 });
        continue;
      }
      if (best === 1 || best === 64019) { // <|endoftext|> or <|ifm|im_end|>
        onToken({ run });
        finishReason = 'stop';
        break;
      }
      generated.push(best);
      const raw = decode(generated);
      const boundary = '</ifm|think_faster>';
      const end = raw.indexOf(boundary);
      // The prompt opens the reasoning block. Do not show the close tag (including partial
      // streamed delimiters) or answer text after it as reasoning.
      const reasoning = (end < 0 ? raw.replace(/<[^>]*$/, '') : raw.slice(0, end)).replace(/^\s+/, '');
      const visible = end < 0 ? '' : raw.slice(end + boundary.length).trimStart();
      onToken({ run, prompt: { total: promptLength, processed: promptLength }, tokens: generated.length,
        phase: visible ? 'Writing answer' : end < 0 && reasoning ? 'Thinking' : 'Generating', text: visible, reasoning });
      pastLength += tokens.length;
      tokens = [best];
    }
  } finally {
    if (cache) Object.values(cache).forEach((tensor) => tensor.dispose());
    if (!preparedTurn) turn?.dispose();
    if (failed || (cpu && signal.aborted)) {
      await releaseONNX().catch(() => {});
    }
  }
  return { generated, finishReason };
}

export async function generateONNX(messages, onStatus, onProgress, onToken, signal, id, backend, note) {
  await loadONNX(onStatus, onProgress, signal, id, run=>onToken({run}), undefined, backend, note);
  const chat = '<|begin_of_text|>' + messages.map(({ role, content }) =>
    '<|ifm|im_start|>' + role + '\n' + content + '<|ifm|im_end|>'
  ).join('') + '<|ifm|im_start|>assistant\n<ifm|think_faster>\n';
  const tokens = encode(chat);
  const limit = 512;
  if (tokens.length > contextLimit - limit) throw new Error('Shorten the prompt to fit the 4,096-token demo limit.');
  const { generated, finishReason } = await generate(tokens, limit, onStatus, onToken, signal, id, false, undefined, backend);
  const text = decode(generated);
  const boundary = '</ifm|think_faster>';
  if (!text.includes(boundary)) throw new Error('The model ended before producing an answer.');
  const answer = text.slice(text.indexOf(boundary) + boundary.length).trim();
  if (!answer) throw new Error('The model ended before producing an answer.');
  onToken({ text: answer, stopReason: finishReason });
  return finishReason === 'length' ? 'Generation reached the output limit.' : 'Generation complete.';
}

const fixedPrompt = Array.from({length:32}, (_,i)=>1000+i);
const fixedOutput = 9; // prefill emits first logits; then eight measured steps
const int4Slots = 544; // short Chat uses 32 prompt tokens + 512 output slots, rounded to 1,024

// File list for FP16 weight loading: build catalog when present, else
// derived from the selected source (folder/mirror) exactly as staging
// and the cache check derive it.
async function fp16Files(source, signal) {
  return sourceManifest(source, modelFiles, signal).catch(() => undefined);
}

async function cachedFP16(source, signal) {
  // Empty catalog (build without the FP16 export): derive the file
  // list from the selected source (same derivation staging used), so
  // folder/mirror-prepared files are found in cache. A public source
  // or unreachable mirror derives nothing -> "not cached" and callers
  // show their Prepare-model recovery error.
  const files = await fp16Files(source, signal);
  if (!files?.length) return undefined;
  const cache = await globalThis.caches.open('k2-onnx-export-v1');
  const saved = new Map();
  for (const file of files) {
    signal.throwIfAborted();
    const response = await cache.match(onnxCacheKey(source.id, file));
    if (!response) return;
    saved.set(file.path, response);
  }
  return path=>saved.get(path);
}

function wasmURL() {
  return new URL('./runtime/ort-wasm-simd-threaded.jsep.wasm',
    document.baseURI).href;
}

async function loadWasm(signal) {
  const bytes = await fetch(wasmURL(), {
    signal, credentials:'same-origin'
  });
  if (!bytes.ok) throw new Error(
    'ONNX runtime is not saved. Reconnect and reopen this build, then retry.');
  return bytes.arrayBuffer();
}

export async function preflightWebNNBenchmark(id, signal, onStatus, event, backend = 'webnn') {
  signal.throwIfAborted();
  const cpu = backend === 'onnx-cpu';
  if ((!cpu && !navigator.ml) || typeof Float16Array === 'undefined') {
    throw new Error('The selected backend requires browser FP16 support.');
  }
  if (cpu && id !== 'k2-onnx') throw new Error('ONNX CPU supports FP16 only.');
  if (!['k2-onnx', 'k2-onnx-int4'].includes(id)) throw new Error('Choose a supported WebNN preset.');
  const source = selectedONNXSource();
  const quantized = id === 'k2-onnx-int4';
  const label = quantized ? 'INT4' : 'FP16';
  const read = await (quantized ? cachedInt4(source, modelFiles, signal) : cachedFP16(source, signal));
  if (!read) throw new Error(label + ' files are missing for this source. Select this source in Models, then choose Prepare model before running diagnostics.');
  const runnerExists = Boolean((quantized ? int4 : model) && modelSource === JSON.stringify([source.id, id, backend]));
  let wasm;
  if (!runnerExists) wasm = await loadWasm(signal);
  signal.throwIfAborted();
  const previousBinary = ort.env.wasm.wasmBinary;
  let turn;
  try {
    const counters = createBenchmarkCounters({enabled:true});
    counters.setRequestedDevice(cpu ? 'cpu' : 'npu');
    const loadStart = performance.now();
    const reused = Boolean(await loadONNX(onStatus, () => {}, signal, id,
      run=>event({run}), {source, read, wasm}, backend));
    if (quantized) {
      const initStart = performance.now();
      turn = (await counters.timed('compile',
        () => int4.begin(int4Slots, signal, onStatus, {exactCapacity:true}))).value;
      event({run:{stage:turn.rebuilt?'INT4 compiling and preparing KV':'INT4 preparing KV',
        ms:performance.now()-initStart, setup:true, promptTokens: fixedPrompt.length,
        requestedSlots:int4Slots, capacity:turn.capacity}});
    }
    const setup = {
      runnerCache: (turn ? !turn.rebuilt : reused) ? 'reused' : 'initialized',
      requestedDevice: cpu ? 'cpu' : 'npu', preset:id, backend,
      wasmConfiguredThreads: ort.env.wasm.numThreads,
      crossOriginIsolated: globalThis.crossOriginIsolated === true,
      instrumentation: counters,
    };
    counters.noteColdLoad(reused && !turn?.rebuilt ? 0 :
      performance.now() - loadStart);
    return {setup, takeTurn:()=>turn, close(){const active=turn; turn=undefined; active?.dispose();}};
  } catch {
    turn?.dispose();
    signal.throwIfAborted();
    throw new Error(cpu
      ? 'ONNX CPU could not initialize this FP16 graph. The runtime may ' +
        'not support its operators or memory requirements. No fallback ran.'
      : 'WebNN could not initialize the prepared ' + label +
        ' model. Check the WebNN NPU check or browser console.');
  } finally {
    ort.env.wasm.wasmBinary = previousBinary;
  }
}

export async function runWebNNBenchmark(prepared, signal, onStatus, event) {
  const preset=prepared?.setup.preset, turn=prepared?.takeTurn();
  if (!(model && preset === 'k2-onnx') && !(int4 && turn && preset === 'k2-onnx-int4'))
    throw new Error('WebNN benchmark must complete local preflight before launch.');
  const counters = prepared.setup.instrumentation ??
    createBenchmarkCounters({enabled:true});
  counters.setRequestedDevice(prepared.setup.backend === 'onnx-cpu' ? 'cpu' : 'npu');
  await generate(fixedPrompt, fixedOutput, onStatus, event, signal, preset, true, turn,
    prepared.setup.backend, counters);
  prepared.setup.instrumentationSnapshot = counters.snapshot();
  return prepared.setup;
}

async function savedRuntime() {
  const url = new URL(wasmURL());
  const version = document.querySelector('meta[name="onnx-runtime-version"]');
  if (!version?.content) return null;
  url.searchParams.set('version', version.content);
  const scope = new URL('./', document.baseURI).pathname;
  const runtime = await caches.match(url, {
    cacheName:'k2-horizon-runtimes:' + scope,
  });
  return runtime?.ok ? runtime : null;
}

// One preflight for the paired FP16 KV diagnostic: browser support, a real
// WebNN context (probed and destroyed), saved files, the saved runtime, and
// a capacity/memory estimate — checked before any weights are staged, arms
// run sequentially. KV bytes are the 1024-slot baseline cache
// (28 layers × K+V × 8 heads × 1024 slots × 64 channels × 2 bytes).
export async function preflightFP16KV(signal) {
  const hasMl = Boolean(navigator.ml);
  const hasFloat16 = typeof Float16Array !== 'undefined';
  let files = 'unknown';
  try {
    files = await cachedFP16(selectedONNXSource(), signal) ? 'pass' : 'fail';
  } catch { files = 'fail'; }
  signal.throwIfAborted();
  let runtime = 'unknown';
  try {
    runtime = await savedRuntime() ? 'pass' : 'fail';
  } catch { runtime = 'fail'; }
  signal.throwIfAborted();
  let context = 'unknown';
  if (hasMl) {
    try {
      const probe = await navigator.ml.createContext({deviceType: 'npu'});
      probe?.destroy?.();
      context = 'pass';
    } catch { context = 'fail'; }
  }
  signal.throwIfAborted();
  const stagingBytes = modelFiles.reduce(
    (sum, file) => sum + (Number.isFinite(file.bytes) ? file.bytes : 0), 0);
  return evaluateDiagnosticPreflight({
    ml: hasMl, float16: hasFloat16, context, files, runtime,
    capacityTokens: 1024, stagingBytes,
    kvBytes: 28 * 2 * 8 * 1024 * 64 * 2,
  });
}

export async function runFP16KV(reverse, signal, progress, handoff, report) {
  if (!navigator.ml || typeof Float16Array === 'undefined') {
    throw new Error('FP16 WebNN is unavailable.');
  }
  const source = selectedONNXSource();
  const saved = await cachedFP16(source, signal);
  signal.throwIfAborted();
  if (!saved) throw new Error('Prepare this FP16 source before running.');
  // Fresh cache match per read: each arm stages its own copy, and a consumed
  // Response body cannot be read a second time.
  const cache = await caches.open('k2-onnx-export-v1');
  const read = async path => {
    signal.throwIfAborted();
    const file = modelFiles.find(entry => entry.path === path) ?? {path};
    const response = await cache.match(onnxCacheKey(source.id, file));
    if (!response) throw new Error('Prepare model and retry.');
    return response;
  };
  const runtime = await savedRuntime();
  if (!runtime) throw new Error('Saved WebNN runtime is missing.');
  signal.throwIfAborted();
  await releaseONNX();
  await paintCheckpoint(signal);
  return runPinnedKV({reverse, signal, report, makeInputs, progress,
    checkpoint:paintCheckpoint, outputNames:cacheNames.map(k => 'present.' + k),
    logitsView(t) {
      if (t.type !== 'float16') throw new Error('Expected FP16 logits');
      return new Float16Array(t.data.buffer, t.data.byteOffset, t.data.length);
    },
  }, {files:modelFiles, read, runtime, handoff, wasm:ort.env.wasm,
    observe:ctx => observeDispatch(ctx, {allReads:true}),
    context:() => navigator.ml.createContext({
      deviceType:'npu',
    }),
    compile:(graph, externalData, context, binding) =>
      ort.InferenceSession.create(graph, {externalData, ...binding,
        executionProviders:[{name:'webnn', deviceType:'npu', context}],
        graphOptimizationLevel:'disabled',
      }),
  });
}
