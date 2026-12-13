// Versioned JSON contract for the local benchmark loop. Transport carries
// structured metrics and fixed diagnostic codes only: unknown fields are
// rejected, oversized payloads are rejected, and prompt/token/path/UA/
// credential material has no field to travel in.

export const SCHEMA = 'webllm-benchmark-loop-v1';
export const PRESET_IDS = ['ping', 'synthetic-roundtrip', 'fixed-benchmark'];
export const ERROR_CODES = [
  'webnn-unavailable', 'unsupported-device-route', 'invalid-output',
  'timeout', 'cancelled', 'runner-error', 'insufficient-measurements',
];
export const RESULT_STATUSES = ['complete', 'failed', 'unsupported'];
export const ALLOWED_SIZES = [16, 64, 256, 1024];
export const MAX_JOB_BYTES = 8192;
export const MAX_RESULT_BYTES = 65536;
export const RETRYABLE_ERROR_CODES = ['timeout', 'runner-error'];

const JOB_FIELDS = new Set(['schema', 'presetId', 'params']);
const RESULT_FIELDS = new Set(['schema', 'resultId', 'jobId', 'presetId', 'status',
  'startedAt', 'finishedAt', 'metrics', 'errorCode', 'attempt', 'leaseId']);
const METRIC_KEY = /^[a-zA-Z][a-zA-Z0-9_.-]{0,63}$/;
const FORBIDDEN_METRIC_KEYS = new Set([
  'useragent', 'prompt', 'prompts', 'token', 'tokens', 'tokenid', 'tokenids',
  'text', 'outputtext', 'filepath', 'path', 'url', 'href', 'password', 'secret',
  'apikey', 'credential', 'credentials', 'deviceid', 'serial', 'rawlog', 'log',
  'logs', 'message', 'stack', 'headers', 'authorization', 'cookie',
]);

const PARAM_FIELDS = {
  ping: new Set([]),
  'synthetic-roundtrip': new Set(['sizes', 'repetitions', 'warmup', 'iterations', 'timeoutMs']),
  'fixed-benchmark': new Set(['repetitions', 'warmup', 'timeoutMs']),
};

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
function byteLength(value) {
  return new TextEncoder().encode(JSON.stringify(value)).byteLength;
}
function intInRange(value, min, max) {
  return Number.isInteger(value) && value >= min && value <= max;
}

function validateParams(presetId, params) {
  if (!isPlainObject(params)) return {ok: false, code: 'invalid-params', field: 'params'};
  const allowed = PARAM_FIELDS[presetId];
  for (const key of Object.keys(params)) {
    if (!allowed.has(key)) return {ok: false, code: 'invalid-params', field: key};
  }
  if (presetId === 'synthetic-roundtrip') {
    if (params.sizes !== undefined) {
      if (!Array.isArray(params.sizes) || params.sizes.length < 1 ||
          params.sizes.length > ALLOWED_SIZES.length ||
          params.sizes.some((size) => !ALLOWED_SIZES.includes(size))) {
        return {ok: false, code: 'invalid-params', field: 'sizes'};
      }
    }
    if (params.iterations !== undefined && !intInRange(params.iterations, 1, 64)) {
      return {ok: false, code: 'invalid-params', field: 'iterations'};
    }
  }
  if (params.repetitions !== undefined && !intInRange(params.repetitions, 1, 10)) {
    return {ok: false, code: 'invalid-params', field: 'repetitions'};
  }
  if (params.warmup !== undefined && !intInRange(params.warmup, 0, 3)) {
    return {ok: false, code: 'invalid-params', field: 'warmup'};
  }
  if (params.timeoutMs !== undefined && !intInRange(params.timeoutMs, 100, 120000)) {
    return {ok: false, code: 'invalid-params', field: 'timeoutMs'};
  }
  return {ok: true};
}

export function validateJobRequest(request) {
  if (!isPlainObject(request)) return {ok: false, code: 'invalid-job', field: 'body'};
  if (byteLength(request) > MAX_JOB_BYTES) {
    return {ok: false, code: 'job-too-large', field: 'body'};
  }
  for (const key of Object.keys(request)) {
    if (!JOB_FIELDS.has(key)) return {ok: false, code: 'unknown-field', field: key};
  }
  if (request.schema !== SCHEMA) return {ok: false, code: 'invalid-schema', field: 'schema'};
  if (!PRESET_IDS.includes(request.presetId)) {
    return {ok: false, code: 'unknown-preset', field: 'presetId'};
  }
  const params = validateParams(request.presetId, request.params ?? {});
  if (!params.ok) return params;
  return {ok: true, value: {schema: SCHEMA, presetId: request.presetId,
    params: structuredClone(request.params ?? {})}};
}

function validateMetricValue(value, depth, state) {
  if (depth > 4) return false;
  if (value === null || typeof value === 'boolean') return true;
  if (typeof value === 'number') return Number.isFinite(value);
  if (Array.isArray(value)) {
    if (value.length > 64) return false;
    return value.every((entry) => typeof entry === 'number' && Number.isFinite(entry));
  }
  if (isPlainObject(value)) {
    for (const [key, entry] of Object.entries(value)) {
      if (!METRIC_KEY.test(key)) return false;
      if (FORBIDDEN_METRIC_KEYS.has(key.toLowerCase())) return false;
      state.keys++;
      if (state.keys > 200) return false;
      if (!validateMetricValue(entry, depth + 1, state)) return false;
    }
    return true;
  }
  return false;
}

export function validateResult(result) {
  if (!isPlainObject(result)) return {ok: false, code: 'invalid-result', field: 'body'};
  if (byteLength(result) > MAX_RESULT_BYTES) {
    return {ok: false, code: 'result-too-large', field: 'body'};
  }
  for (const key of Object.keys(result)) {
    if (!RESULT_FIELDS.has(key)) return {ok: false, code: 'unknown-field', field: key};
  }
  if (result.schema !== SCHEMA) return {ok: false, code: 'invalid-schema', field: 'schema'};
  if (typeof result.resultId !== 'string' || !result.resultId ||
      result.resultId.length > 128) {
    return {ok: false, code: 'invalid-result', field: 'resultId'};
  }
  if (typeof result.jobId !== 'string' || !result.jobId || result.jobId.length > 128) {
    return {ok: false, code: 'invalid-result', field: 'jobId'};
  }
  if (result.leaseId !== undefined &&
      (typeof result.leaseId !== 'string' || !result.leaseId ||
       result.leaseId.length > 128)) {
    return {ok: false, code: 'invalid-result', field: 'leaseId'};
  }
  if (!PRESET_IDS.includes(result.presetId)) {
    return {ok: false, code: 'unknown-preset', field: 'presetId'};
  }
  if (!RESULT_STATUSES.includes(result.status)) {
    return {ok: false, code: 'invalid-result', field: 'status'};
  }
  if (result.errorCode !== undefined && !ERROR_CODES.includes(result.errorCode)) {
    return {ok: false, code: 'invalid-result', field: 'errorCode'};
  }
  for (const key of ['startedAt', 'finishedAt']) {
    if (result[key] !== undefined && !Number.isFinite(result[key])) {
      return {ok: false, code: 'invalid-result', field: key};
    }
  }
  if (Number.isFinite(result.startedAt) && Number.isFinite(result.finishedAt) &&
      result.finishedAt < result.startedAt) {
    return {ok: false, code: 'invalid-result', field: 'finishedAt'};
  }
  if (result.attempt !== undefined &&
      (!Number.isInteger(result.attempt) || result.attempt < 0)) {
    return {ok: false, code: 'invalid-result', field: 'attempt'};
  }
  if (!isPlainObject(result.metrics) ||
      !validateMetricValue(result.metrics, 0, {keys: 0})) {
    return {ok: false, code: 'invalid-metrics', field: 'metrics'};
  }
  return {ok: true, value: result};
}
