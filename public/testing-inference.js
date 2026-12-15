import {Wllama} from '@wllama/wllama';
import {completeChat} from './generation.js';
import {findPreparedGGUF} from './components/prepare-gguf.ts';
import {localModelLoadOptions} from './components/local-model-load.ts';
import {thinkingChatTemplateKwargs} from './components/thinking-options.ts';
import {models} from './model-catalog.js';
import {fixtureText,summarizeInferenceRuns} from './inference-contract.js';
import {ompK2LoadOptions} from './components/omp-provider/k2.ts';

const model = models.find(entry => entry.id === '0.9B/1B-Q4_K_M');
const publicModel = {id:model.id, revision:model.xet.revision, format:'GGUF',
  quantization:model.quantization, pinSha256:model.artifactSha256, bytes:model.bytes};
const ignore = () => {};
const quiet = {log:ignore,debug:ignore,warn:ignore,error:ignore};
const ms = n => Math.round(n * 100) / 100;
const measure = n => Number.isFinite(n) && n >= 0 ? ms(n) : null;
const sequence = Array.from({length:60},(_,i) => String(i + 1));

function reference(fixture,answer) {
  if (fixture === 'arithmetic') return {expected:'4',matches:answer === '4'};
  const values = answer.split(',').map(value => value.trim());
  let matchedPrefix = 0;
  while (matchedPrefix < sequence.length && sequence[matchedPrefix] === values[matchedPrefix])
    matchedPrefix++;
  return {expectedLength:sequence.length,matchedPrefix,matches:matchedPrefix === sequence.length &&
    values.length === sequence.length};
}
const unavailable = Object.freeze({tokenization:'Not separated by Wllama',
  fetch:'No model download; WASM fetch not attributed', compile:'Not separated from model load',
  warmup:'Not separated from model load', memory:'No per-engine memory API',
  transferCopies:'Not exposed by Wllama', kvGrowth:'Not exposed by Wllama',
  operatorTrace:'Not exposed by Wllama', gpuTiming:'CPU-only route'});

function latency(values) {
  if (!values.length) return null;
  values.sort((a,b) => a - b);
  const at = ratio => ms(values[Math.ceil(values.length * ratio) - 1]);
  return {samples:values.length,p50:at(0.5),p95:at(0.95)};
}

async function runStep(step, fixture, signal, newEngine) {
  const {config,requested,variant} = step;
  const base = {variant,requested,configured:config,cache:'unchecked',warmth:'fresh-engine'};
  const engine = newEngine({allowOffline:true, suppressNativeLog:true, logger:quiet});
  let stage = 'cache';
  try {
    const start = performance.now();
    const saved = await findPreparedGGUF(engine.modelManager,model.url,signal);
    if (!saved || saved.validate() !== 'valid' || saved.size !== model.bytes)
      return {...base,cache:'unavailable',error:'model-not-cached'};
    base.cache = 'hit-size-checked';
    const cacheMs = ms(performance.now() - start);
    stage = 'load';
    const loadStart = performance.now();
    const omp = fixture === 'omp-tool';
    const options = omp ? {...ompK2LoadOptions,n_threads:config.threads} :
      {...localModelLoadOptions(model,'cpu',0),n_ctx:config.context,
        n_batch:config.batch,n_ubatch:config.batch,n_threads:config.threads};
    await engine.loadModel(saved,{...options,n_gpu_layers:0,rpc_workers:0});
    signal.throwIfAborted();
    const modelLoadMs = ms(performance.now() - loadStart);
    const context = engine.getLoadedContextInfo();
    const applied = {threads:engine.getNumThreads(),context:context.n_ctx,batch:context.n_batch,
      microBatch:context.n_ubatch, multithread:engine.isMultithread()};
    const placement = {device:'cpu',evidence:'WASM CPU path; GPU layers and RPC explicitly disabled'};
    stage = 'generation';
    if (omp) {
      const {testOmpInference} = await import('./testing-omp-inference.js');
      const parity = await testOmpInference(engine,signal);
      return {...base,applied,placement,timing:{cacheMs,modelLoadMs},
        parity,...(!parity.parity && {error:'omp-parity-failed'})};
    }
    const fallbacks = Object.keys(applied).filter(key => key in config && applied[key] !== config[key]);
    const started = performance.now();
    let first, last, tokens = 0, native, lastDecode, prompt, reasoning = false;
    const intervals = [], nativeIntervals = [];
    const result = await completeChat(engine,{messages:[{role:'user',content:fixtureText[fixture]}],
      abortSignal:signal, max_tokens:config.maxTokens, seed:config.seed,
      temperature:config.temperature, top_p:config.topP,
      ...(config.thinking !== 'default' && {chat_template_kwargs:thinkingChatTemplateKwargs(model,config.thinking)})},
    update => {
      if (update.timing) native = update.timing;
      if (update.prompt) prompt = update.prompt;
      if (update.reasoningDelta) reasoning = true;
      if (!(update.tokens > tokens)) return;
      const now = performance.now();
      first ??= now;
      if (last !== undefined && update.tokens === tokens + 1) {
        intervals.push(now - last);
        if (lastDecode !== undefined && update.timing?.predicted_ms >= lastDecode)
          nativeIntervals.push(update.timing.predicted_ms - lastDecode);
      }
      lastDecode = update.timing?.predicted_ms;
      last = now;
      tokens = update.tokens;
    });
    signal.throwIfAborted();
    const answer = result.choices[0].message.content.trim();
    return {...base,applied,fallbacks,reasoningObserved:reasoning,
      placement,
      timing:{cacheMs,modelLoadMs, generationMs:ms(performance.now() - started),
        ttftMs:first === undefined ? null : ms(first - started),
        callbackLatencyMs:latency(intervals), nativeTokenDeltaMs:latency(nativeIntervals),
        decodeMs:measure(native?.predicted_ms),
        decodeTokensPerSecond:measure(native?.predicted_per_second),
        prefillMs:measure(native?.prompt_ms)},
      tokens:{generated:tokens, prompt:prompt?.total ?? native?.prompt_n ?? null,
        promptCached:prompt?.cache ?? native?.cache_n ?? null},
      stop:result.choices[0].finish_reason === 'length' ? 'length' : 'other',
      reference:reference(fixture,answer)};
  } catch {
    signal.throwIfAborted();
    return {...base,error:`${stage}-failed`};
  } finally {
    await engine.exit();
  }
}

export async function runInference(parsed, newEngine, build, runtimeHash) {
  const {steps,...plan} = parsed;
  const runs = [];
  const signal = AbortSignal.timeout(90_000);
  for (const step of steps) {
    signal.throwIfAborted();
    const result = await runStep(step,plan.fixture,signal,newEngine);
    runs.push(result);
    if (result.error) break;
  }
  const pairs = [];
  if (plan.variants.length === 2) for (let i = 0; i + 1 < runs.length; i += 2) {
    const pair = runs.slice(i,i + 2);
    if (!pair.every(run => run.timing)) break;
    const [a,b] = pair[0].variant === 0 ? pair : [pair[1],pair[0]];
    function delta(key) {
      const x = a.timing[key], y = b.timing[key];
      return x == null || y == null ? null : ms(y - x);
    }
    pairs.push({order:pair.map(run => run.variant),ttftDeltaMs:delta('ttftMs'),
      decodeRateDelta:delta('decodeTokensPerSecond')});
  }
  return {version:1,kind:plan.fixture === 'omp-tool' ? 'cached-omp-inference' : 'cached-chat-inference',
    plan,model:publicModel,
    runtime:{engine:'wllama',libllama:Wllama.getLibllamaVersion(),build,runtimeHash,crossOriginIsolated},
    runs,unavailable,pairs,summary:summarizeInferenceRuns(runs.map(run => ({
      variant:run.variant, outputTokens:run.tokens?.generated, ttftMs:run.timing?.ttftMs,
      decodeMs:run.timing?.decodeMs, tokensPerSecond:run.timing?.decodeTokensPerSecond,
    })))};
}
