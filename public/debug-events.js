// An allowlist, not a redactor: no free-form strings cross the diagnostic link.
const legacy = new Set(['connected', 'page-error', 'rejection', 'prepare',
  'staging', 'cached', 'loading', 'ready', 'cancelled', 'prepare-failed',
  'update-check', 'update-ready']);
const routes = new Set(['cpu', 'gpu', 'webnn', 'onnx-cpu']);
const devices = new Set(['cpu', 'gpu', 'npu', 'mixed', 'unknown']);
const errors = new Set(['NoSpace', 'QuotaExceeded', 'StorageLocked', 'NetworkError',
  'IntegrityError', 'AbortError', 'MissingEngine', 'RequestFailed', 'ResponseTooLarge',
  'Unknown', 'memory-allocation', 'webnn-unavailable']);
const appWarnings = new Set(['install-prompt', 'thread-benchmark']);
const operations = new Set(['chat', 'prepare', 'benchmark']);
const phases = new Set(['start', 'cache-check', 'cache-hit', 'cache-miss', 'download',
  'import', 'load', 'prefill', 'first-token', 'decode', 'done', 'failed', 'cancelled']);
const models = new Set(['fp16', 'int4', 'gguf']);
export const validRelease = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const int = (value, max, min = 0) => Number.isSafeInteger(value) && value >= min && value <= max;
const duration = value => int(value, 86_400_000);
const base = {release: validRelease, code: value => typeof value === 'string', ms: duration};
const run = {...base, run: value => int(value, 1_000_000_000, 1),
  operation: value => operations.has(value), phase: value => phases.has(value),
  model: value => models.has(value), requested: value => routes.has(value)};
const summary = {
  observed: value => devices.has(value), tokens: value => int(value, 131_072),
  tokensPerSec: value => int(value, 1_000_000), decodeMs: duration,
  prefillMs: duration, firstTokenMs: duration, threads: value => int(value, 1024, 1),
  hostDecodeMs: duration, residentDecodeMs: duration,
};
const device = { cores: value => int(value, 1024, 1),
  memoryGiB: value => [0.25, 0.5, 1, 2, 4, 8, 16, 32, 64].includes(value) };

export function validDebugEvent(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  if (legacy.has(value.code)) return fields(value, base);
  if (value.code === 'app-console') return fields(value, {...base, warning: code => appWarnings.has(code)});
  if (value.code === 'device') return fields(value, base, device);
  if (value.code !== 'runtime') return false;
  if (value.phase === 'failed') return fields(value, {...run, error: code => errors.has(code)}, {observed: summary.observed});
  if (value.phase === 'done') return fields(value, {...run, observed: summary.observed}, summary);
  return fields(value, run);
}

function fields(value, required, optional = {}) {
  return Object.keys(required).every(key => Object.hasOwn(value, key) && required[key](value[key])) &&
    Object.keys(value).every(key => Object.hasOwn(required, key) ||
      (Object.hasOwn(optional, key) && optional[key](value[key])));
}

export function deviceFacts({hardwareConcurrency, deviceMemory}) {
  const facts = {};
  if (device.cores(hardwareConcurrency)) facts.cores = hardwareConcurrency;
  if (device.memoryGiB(deviceMemory)) facts.memoryGiB = deviceMemory;
  return facts;
}
