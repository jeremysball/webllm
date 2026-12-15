// Versioned capability metadata and bounded sweep planner for the
// inference developer interface. Pure data and validation only: this
// module exposes no execution, network, download, profiling or
// arbitrary-prompt capability, and grants stay default-off in the
// CLI/desktop layer that consumes a parsed plan.
//
// Every variant field maps to a real upstream Wllama knob (typings in
// @wllama/wllama esm/types/types.d.ts and oai-compat.d.ts):
//   threads     -> LoadModelParams.n_threads        (load-time)
//   context     -> LoadModelParams.n_ctx            (load-time)
//   batch       -> LoadModelParams.n_batch          (load-time)
//   temperature -> ChatCompletionParams.temperature (per-request)
//   topP        -> ChatCompletionParams.top_p       (per-request)
//   seed        -> SamplingParams.seed              (per-request)
//   maxTokens   -> ChatCompletionParams.max_tokens  (per-request)
//   thinking    -> per-request chat_template_kwargs, pinned model only
// Upstream also types knobs this contract deliberately does not expose
// (n_gpu_layers, cache_type_k/v, offload_kqv, spec_*): the inventory
// lists them as unsupported here with reasons rather than faking them.

const VARIANT_FIELDS = [
  'threads', 'context', 'batch', 'temperature', 'topP', 'seed',
  'maxTokens', 'thinking',
];

const TOP_KEYS = ['version', 'fixture', 'variants', 'repetitions', 'orderSeed'];
const THINKING_VALUES = ['off', 'on', 'default'];
const DEFAULTS = {
  threads: 2, context: 4096, batch: 64, temperature: 0, topP: 0.9,
  seed: 42, maxTokens: 96, thinking: 'off',
};
const INTEGER_RANGES = {
  threads: [1, 4],
  context: [512, 4096],
  batch: [1, 128],
  seed: [0, 2147483647],
  maxTokens: [1, 96],
};

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

const inferenceInventory = deepFreeze({
  version: 1,
  backend: {
    engine: 'wllama-wasm',
    device: 'cpu',
    runtime: '@wllama/wllama',
    runtimeVersion: '4.0.0',
  },
  // Load-time fixed model data: the only model this contract pins.
  // No raw URL is carried; revision and hashes are the fingerprint.
  model: {
    id: '0.9B/1B-Q4_K_M',
    name: 'K2 Horizon 0.9B Q4',
    bytes: 666184064,
    quantization: 'Q4_K_M',
    revision: '8055ef2dc1d1577663e03b64f0aaa06ac036d8ef',
    artifactSha256:
      '78bff592aeba235c767c93a0bda5870d5a4a8dca21c2a2d502930dd3078c79f2',
    templateSha256:
      'f6e3cd6dbf0f95016fff531f41f921dee541025733c14580a881cf5a5f9fa750',
    fixed: true,
    configurable: false,
  },
  limits: {
    maxVariants: 2, maxRepetitions: 3, maxRuns: 6, maxTokensPerRun: 96,
    maxContext: 4096, maxThreads: 4, maxBatch: 128,
  },
  defaults: {...DEFAULTS, repetitions: 1, orderSeed: 0},
  fields: {
    threads: {
      scope: 'load-time', native: 'n_threads', type: 'integer',
      min: 1, max: 4, default: 2, restartRequired: true,
    },
    context: {
      scope: 'load-time', native: 'n_ctx', type: 'integer',
      min: 512, max: 4096, default: 4096, restartRequired: true,
    },
    batch: {
      scope: 'load-time', native: 'n_batch', type: 'integer',
      min: 1, max: 128, default: 64, restartRequired: true,
    },
    temperature: {
      scope: 'per-request', native: 'temperature', type: 'number',
      min: 0, max: 2, default: 0, restartRequired: false,
    },
    topP: {
      scope: 'per-request', native: 'top_p', type: 'number',
      min: 0, minExclusive: true, max: 1, default: 0.9,
      restartRequired: false,
    },
    seed: {
      scope: 'per-request', native: 'seed', type: 'integer',
      min: 0, max: 2147483647, default: 42, restartRequired: false,
    },
    maxTokens: {
      scope: 'per-request', native: 'max_tokens', type: 'integer',
      min: 1, max: 96, default: 96, restartRequired: false,
    },
    thinking: {
      scope: 'per-request', native: 'chat_template_kwargs', type: 'enum',
      values: [...THINKING_VALUES], default: 'off',
      restartRequired: false, modelId: '0.9B/1B-Q4_K_M',
    },
  },
  fixtures: {
    arithmetic: {targetNormalizedAnswer: '4'},
    sequence: {description: 'count from 1 to 60, comma separated'},
    'omp-tool': {description:'Compare the Browser OMP provider’s JSON and SSE tool calls without executing a tool',
      variants:1,repetitions:1,context:16384,maxTokensPerCompletion:64,overrides:false},
  },
  ordering: {
    method: 'seeded-ab-ba',
    algorithm: 'mulberry32-v1',
    defaultOrderSeed: 0,
    description:
      'One mulberry32 draw per repetition; draw below 2^31 runs variant 0 first, otherwise variant 1 first.',
  },
  // Requested values are never evidence of what ran. Executors report
  // observed values from these sources, or unavailable when absent.
  evidence: {
    threads:
      'observed via getNumThreads() on the loaded engine, never inferred from the requested count',
    context:
      'observed via loaded context info (n_ctx and n_batch) after load, never inferred from the requested values',
    sampling:
      'requested sampling echoed from the applied request; with no echo the applied value is unavailable, not inferred',
    thinking:
      'sent as chat_template_kwargs on the pinned model; only emitted reasoning is observed',
  },
  unsupported: [
    {
      key: 'webnn',
      reason: 'This contract pins the CPU Wllama WASM backend; WebNN/ONNX runtimes are separate backends outside this planner.',
    },
    {
      key: 'webgpu',
      reason: 'This contract pins CPU execution; no GPU device placement is exposed, requested or faked.',
    },
    {
      key: 'kvCachePlacement',
      reason: 'KV placement and offload stay at the CPU Wllama load defaults; upstream offload knobs are outside this bounded contract.',
    },
    {
      key: 'kvCachePrecision',
      reason: 'KV cache precision (upstream cache_type_k/cache_type_v) is not exposed; no precision is claimed beyond engine defaults.',
    },
    {
      key: 'devicePlacement',
      reason: 'Device placement is fixed to CPU by the pinned backend; layer or device placement controls (for example n_gpu_layers) are unsupported here.',
    },
    {
      key: 'graphOptions',
      reason: 'No graph or compile options are exposed; Wllama WASM execution is opaque to this contract.',
    },
    {
      key: 'speculativeDecoding',
      reason: 'Speculative decoding is unsupported: upstream draft options exist, but no draft model or speculative setting is allowed in this bounded CPU sweep.',
    },
    {
      key: 'transferSettings',
      reason: 'Transfer and copy settings are unsupported; model bytes move only through the existing cache path, never a planner-controlled transfer.',
    },
    {key:'download',reason:'Tests open existing local cache entries only. Prepare weights locally in Tabrun.'},
    {key:'profiling',reason:'Only passive runtime timing is reported. Expensive profiling cannot be requested.'},
    {key:'screenshots',reason:'Screen capture is not a testing operation.'},
    {
      key: 'arbitraryPrompts',
      reason: 'Prompts are fixed public fixtures; callers cannot supply prompt text, scripts, shell commands or URLs through a plan.',
    },
  ],
});

const fixtureText = Object.freeze({
  'omp-tool':'Call record_color with color blue.',
  arithmetic:
    'What is 2 + 2? Answer with only the final number, with no words or punctuation.',
  sequence:
    'Count from 1 to 60 in order, separated by commas, with no words, ' +
    'punctuation other than commas, or line breaks. Start with 1 and stop at 60.',
});

function isPlainObject(value) {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertPlainObject(value, label) {
  if (!isPlainObject(value)) {
    throw new TypeError(`${label} must be a plain object.`);
  }
  if (Object.getOwnPropertySymbols(value).some((symbol) =>
    Object.prototype.propertyIsEnumerable.call(value, symbol))) {
    throw new TypeError(`${label} must not carry symbol keys.`);
  }
}

function assertOnlyKeys(value, allowed, label) {
  for (const key of Object.keys(value)) {
    if (!allowed.includes(key)) {
      throw new TypeError(`${label}.${key} is not an allowed field.`);
    }
  }
}

const runErrors = ['model-not-cached','cache-failed','load-failed','generation-failed','omp-parity-failed'];
const operationErrors = ['busy-or-model-resident','device-memory-floor','worker-failed'];
const reportKeys = ['version','kind','plan','model','runtime','runs','unavailable','contention','pairs','summary'];
const runKeys = ['variant','requested','configured','cache','warmth','error','applied','placement',
  'timing','parity','fallbacks','reasoningObserved','tokens','stop','reference'];
const equivalent = (a,b) => isPlainObject(a) && Object.keys(a).length === Object.keys(b).length &&
  Object.entries(b).every(([key,value]) => a[key] === value);

function isInferenceReceipt(report, expected) {
  try {
    assertPlainObject(report,'report');
    if (report.version !== 1) return false;
    if (Object.hasOwn(report,'error')) {
      assertOnlyKeys(report,['version','error'],'report');
      return operationErrors.includes(report.error);
    }
    assertOnlyKeys(report,reportKeys,'report');
    const {steps,...plan} = parseInferencePlan(report.plan);
    const {steps:expectedSteps,...wanted} = expected;
    if (JSON.stringify(plan) !== JSON.stringify(wanted)) return false;
    const omp = plan.fixture === 'omp-tool';
    if (report.kind !== (omp ? 'cached-omp-inference' : 'cached-chat-inference') ||
        !Array.isArray(report.runs) || !report.runs.length || report.runs.length > expectedSteps.length) return false;
    const model = inferenceInventory.model;
    if (!equivalent(report.model,{id:model.id,revision:model.revision,format:'GGUF',
        quantization:model.quantization,pinSha256:model.artifactSha256,bytes:model.bytes})) return false;
    assertPlainObject(report.runtime,'runtime');
    assertOnlyKeys(report.runtime,['engine','libllama','build','runtimeHash','crossOriginIsolated'],'runtime');
    if (report.runtime.engine !== 'wllama' || !/^b[0-9]+-[a-f0-9]+$/.test(report.runtime.libllama) ||
        typeof report.runtime.crossOriginIsolated !== 'boolean' ||
        ![report.runtime.build,report.runtime.runtimeHash].every(hash => hash === null || /^[a-f0-9]{64}$/.test(hash))) return false;
    return report.runs.every((run,i) => {
      assertPlainObject(run,'run');
      assertOnlyKeys(run,runKeys,'run');
      const step = steps[i];
      if (run.variant !== step.variant || !equivalent(run.requested,step.requested) ||
          !equivalent(run.configured,step.config) || run.warmth !== 'fresh-engine' ||
          !['unchecked','unavailable','hit-size-checked'].includes(run.cache)) return false;
      if (Object.hasOwn(run,'error'))
        return i === report.runs.length - 1 && runErrors.includes(run.error);
      if (i === report.runs.length - 1 && report.runs.length !== steps.length) return false;
      if (run.cache !== 'hit-size-checked' || !isPlainObject(run.applied) ||
          !Number.isSafeInteger(run.applied.threads) || !Number.isSafeInteger(run.applied.context) ||
          !Number.isSafeInteger(run.applied.batch) || !Number.isFinite(run.timing?.modelLoadMs)) return false;
      return omp ? run.parity?.parity === true : Number.isSafeInteger(run.tokens?.generated) &&
        (plan.fixture !== 'arithmetic' || typeof run.reference?.matches === 'boolean');
    });
  } catch { return false; }
}

function checkInteger(label, value, min, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number.`);
  }
  if (!Number.isInteger(value)) {
    throw new TypeError(`${label} must be an integer.`);
  }
  if (value < min || value > max) {
    throw new RangeError(`${label} must be between ${min} and ${max}.`);
  }
  return value;
}

function checkNumber(label, value, min, minExclusive, max) {
  if (typeof value !== 'number' || !Number.isFinite(value)) {
    throw new TypeError(`${label} must be a finite number.`);
  }
  if (value < min || (minExclusive && value === min) || value > max) {
    throw new RangeError(
      `${label} must be ${minExclusive ? 'greater than' : 'at least'} ${min} and at most ${max}.`);
  }
  return value;
}

function checkVariantValue(label, field, value) {
  if (field === 'thinking') {
    if (typeof value !== 'string' || !THINKING_VALUES.includes(value)) {
      throw new TypeError(
        `${label} must be one of ${THINKING_VALUES.join(', ')}.`);
    }
    return value;
  }
  if (field === 'temperature') return checkNumber(label, value, 0, false, 2);
  if (field === 'topP') return checkNumber(label, value, 0, true, 1);
  const [min, max] = INTEGER_RANGES[field];
  return checkInteger(label, value, min, max);
}

// mulberry32-v1: one uint32 draw per repetition drives AB/BA order.
function nextDraw(state) {
  const next = (state.value + 0x6D2B79F5) >>> 0;
  state.value = next;
  let t = Math.imul(next ^ (next >>> 15), next | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return (t ^ (t >>> 14)) >>> 0;
}

function parseInferencePlan(value) {
  assertPlainObject(value, 'plan');
  assertOnlyKeys(value, TOP_KEYS, 'plan');
  if (value.version !== 1) {
    throw new TypeError('plan.version must be 1.');
  }
  if (typeof value.fixture !== 'string' || !Object.hasOwn(fixtureText,value.fixture)) {
    throw new TypeError('Unknown public inference fixture.');
  }
  if (!Array.isArray(value.variants) ||
    value.variants.length < 1 || value.variants.length > 2) {
    throw new TypeError('plan.variants must contain 1 or 2 variants.');
  }
  const repetitions = Object.hasOwn(value, 'repetitions')
    ? checkInteger('plan.repetitions', value.repetitions, 1, 3)
    : 1;
  if (repetitions !== 1 && repetitions !== 2 && repetitions !== 3) {
    throw new TypeError('plan.repetitions must be 1, 2 or 3.');
  }
  const orderSeed = Object.hasOwn(value, 'orderSeed')
    ? checkInteger('plan.orderSeed', value.orderSeed, 0, 4294967295)
    : 0;

  const variants = [];
  const configs = [];
  value.variants.forEach((variant, index) => {
    const label = `plan.variants[${index}]`;
    assertPlainObject(variant, label);
    assertOnlyKeys(variant, VARIANT_FIELDS, label);
    const requested = {};
    for (const field of VARIANT_FIELDS) {
      if (Object.hasOwn(variant, field)) {
        requested[field] =
          checkVariantValue(`${label}.${field}`, field, variant[field]);
      }
    }
    variants.push(requested);
    configs.push({...DEFAULTS, ...requested});
  });

  if (value.fixture === 'omp-tool') {
    if (repetitions !== 1 || variants.length !== 1 || Object.keys(variants[0]).length)
      throw new TypeError('The OMP tool fixture accepts one unmodified variant.');
    return {version:1,fixture:value.fixture,repetitions,orderSeed,variants,
      steps:[{variant:0,requested:{},config:{threads:2,context:16384,maxTokens:64}}]};
  }

  const steps = [];
  const state = {value: orderSeed >>> 0};
  for (let rep = 0; rep < repetitions; rep += 1) {
    const order = variants.length === 1 ? [0]
      : nextDraw(state) < 0x80000000 ? [0, 1] : [1, 0];
    for (const variantIndex of order) {
      steps.push({
        variant: variantIndex,
        requested: {...variants[variantIndex]},
        config: {...configs[variantIndex]},
      });
    }
  }

  return {
    version: 1,
    fixture: value.fixture,
    repetitions,
    orderSeed,
    variants: variants.map((variant) => ({...variant})),
    steps,
  };
}

const SUMMARY_METRICS = ['outputTokens', 'tokensPerSecond', 'ttftMs', 'decodeMs'];

// Descriptive only: counts and ranges over executor-reported runs.
// No pass/fail verdict and no correctness claim is made here.
function summarizeInferenceRuns(runs) {
  if (!Array.isArray(runs)) {
    throw new TypeError('runs must be an array.');
  }
  const byVariant = new Map();
  for (const run of runs) {
    if (run === null || typeof run !== 'object' || Array.isArray(run)) {
      throw new TypeError('each run must be an object.');
    }
    let variant = 0;
    if (Object.hasOwn(run, 'variant')) {
      if (!Number.isInteger(run.variant) || run.variant < 0) {
        throw new TypeError('run.variant must be a non-negative integer.');
      }
      variant = run.variant;
    }
    let entry = byVariant.get(variant);
    if (entry === undefined) {
      entry = {variant, runs: 0, metrics: new Map()};
      byVariant.set(variant, entry);
    }
    entry.runs += 1;
    for (const metric of SUMMARY_METRICS) {
      const metricValue = run[metric];
      if (typeof metricValue === 'number' && Number.isFinite(metricValue)) {
        let bucket = entry.metrics.get(metric);
        if (bucket === undefined) {
          bucket = {count: 0, total: 0, min: metricValue, max: metricValue};
          entry.metrics.set(metric, bucket);
        }
        bucket.count += 1;
        bucket.total += metricValue;
        bucket.min = Math.min(bucket.min, metricValue);
        bucket.max = Math.max(bucket.max, metricValue);
      }
    }
  }
  const summary = [...byVariant.values()]
    .sort((a, b) => a.variant - b.variant)
    .map((entry) => {
      const out = {variant: entry.variant, runs: entry.runs};
      for (const metric of SUMMARY_METRICS) {
        const bucket = entry.metrics.get(metric);
        if (bucket !== undefined) {
          out[metric] = {
            count: bucket.count, total: bucket.total,
            min: bucket.min, max: bucket.max,
            mean: bucket.total / bucket.count,
          };
        }
      }
      return out;
    });
  return {totalRuns: runs.length, byVariant: summary};
}

export {fixtureText, inferenceInventory, isInferenceReceipt, parseInferencePlan, summarizeInferenceRuns};
