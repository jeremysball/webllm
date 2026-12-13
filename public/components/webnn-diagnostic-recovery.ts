// Recovery state for interrupted WebNN diagnostics. A stopped, failed or
// reloaded run must still yield an intelligible report: the completed arms,
// the last started stage and a fixed error code survive a reload, while raw
// error messages, prompts, paths and user-agent text never enter storage or
// an export. Sanitizing is fail-closed construction from an allowlist, not
// scrubbing: unknown fields and string values are dropped, never passed
// through.

export const DIAGNOSTIC_ERROR_CODES = [
  'cancelled', 'unsupported', 'memory-allocation', 'webnn-unavailable',
  'invalid-output', 'runtime-error', 'insufficient-measurements',
] as const;
export type DiagnosticErrorCode = typeof DIAGNOSTIC_ERROR_CODES[number];

export type DiagnosticOutcome =
  'complete' | 'stopped' | 'failed' | 'unsupported' | 'running';

const errorCodeByName: Record<string, DiagnosticErrorCode> = {
  cancelled: 'cancelled', unsupported: 'unsupported',
  'memory-allocation': 'memory-allocation',
  'webnn-unavailable': 'webnn-unavailable',
  'invalid-output': 'invalid-output', 'runtime-error': 'runtime-error',
  'insufficient-measurements': 'insufficient-measurements',
};
const outcomeByName: Record<string, DiagnosticOutcome> = {
  complete: 'complete', stopped: 'stopped', failed: 'failed',
  unsupported: 'unsupported', running: 'running',
};
const decisions: ReadonlySet<string> = new Set([
  'insufficient measurements', 'unsupported output binding',
  'unsupported observed device route', 'reject: logits differ',
  'candidate: confirm in opposite order', 'no material decode gain',
]);
const knownDeviceEvidence =
  'npu on all observed dispatches; full graph placement unknown';
const unknownDeviceEvidence =
  'unknown or incomplete; requested NPU is not a measurement';
const stagePattern =
  /^((host|resident):(preflight|init|prefill|decode|finishing)|preflight)$/;
const arms = new Set(['host', 'resident']);
const devices = new Set(['cpu', 'gpu', 'npu']);
const locations = new Set(['cpu', 'ml-tensor']);

const parseJson: (text: string) => unknown = JSON.parse;

function textOf(error: unknown, key: 'name' | 'message'): string {
  if (typeof error === 'string') return key === 'message' ? error : '';
  if (typeof error !== 'object' || error === null) return '';
  try {
    if (key === 'name') {
      return 'name' in error && typeof error.name === 'string' ?
        error.name : '';
    }
    return 'message' in error && typeof error.message === 'string' ?
      error.message : '';
  } catch { /* a throwing getter is treated as no text */ }
  return '';
}

export function classifyDiagnosticFailure(
  error: unknown, options: {aborted?: boolean} = {},
): {outcome: 'stopped' | 'failed'; errorCode: DiagnosticErrorCode} {
  const name = textOf(error, 'name');
  const message = textOf(error, 'message');
  if (options.aborted || name === 'AbortError') {
    return {outcome: 'stopped', errorCode: 'cancelled'};
  }
  if (name === 'NotSupportedError') {
    return {outcome: 'failed', errorCode: 'unsupported'};
  }
  if (/bad_alloc|out of memory|memory allocation/i.test(message)) {
    return {outcome: 'failed', errorCode: 'memory-allocation'};
  }
  if (/webnn is unavailable|webnn unavailable|fp16 (webnn )?is unavailable/i
      .test(message) || /navigator\.ml/.test(message)) {
    return {outcome: 'failed', errorCode: 'webnn-unavailable'};
  }
  return {outcome: 'failed', errorCode: 'runtime-error'};
}

type LooseRecord = Readonly<Record<string, unknown>>;

function isRecord(value: unknown): value is LooseRecord {
  return typeof value === 'object' && value !== null &&
    !Array.isArray(value);
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ?
    value : undefined;
}

function armList(value: unknown): string[] {
  if (!isUnknownArray(value)) return [];
  const seen: string[] = [];
  for (const entry of value) {
    if (typeof entry === 'string' && arms.has(entry) && !seen.includes(entry)) {
      seen.push(entry);
    }
  }
  return seen;
}

export interface SanitizedSample {
  ms?: number; past?: number; hostKVBytes?: number; hostLogitsBytes?: number;
  logitsLocation: 'cpu' | 'ml-tensor' | null;
  kvLocations: Record<string, number>;
  dispatch: {calls: number; callsWithDevices: number; devices: string[]} | null;
}

function sample(value: unknown): SanitizedSample | undefined {
  if (!isRecord(value)) return undefined;
  const kvLocations: Record<string, number> = {};
  if (isRecord(value.kvLocations)) {
    for (const [where, count] of Object.entries(value.kvLocations)) {
      const n = num(count);
      if (locations.has(where) && n !== undefined) kvLocations[where] = n;
    }
  }
  let dispatch: SanitizedSample['dispatch'] = null;
  if (isRecord(value.dispatch)) {
    const rawDevices = value.dispatch.devices;
    const list = isUnknownArray(rawDevices) ? rawDevices : [];
    dispatch = {
      calls: num(value.dispatch.calls) ?? 0,
      callsWithDevices: num(value.dispatch.callsWithDevices) ?? 0,
      devices: [...new Set(list.filter(
        (d): d is string => typeof d === 'string' && devices.has(d)))],
    };
  }
  const logitsLocation = value.logitsLocation === 'cpu' ||
    value.logitsLocation === 'ml-tensor' ? value.logitsLocation : null;
  const out: SanitizedSample = {logitsLocation, kvLocations, dispatch};
  for (const key of ['ms', 'past', 'hostKVBytes', 'hostLogitsBytes'] as const) {
    const n = num(value[key]);
    if (n !== undefined) out[key] = n;
  }
  return out;
}

export interface SanitizedArm {
  setupMs?: number; medianMs?: number; prefillMs?: number;
  samples: SanitizedSample[];
  unsupported?: SanitizedSample;
}

function armStats(value: unknown): SanitizedArm | undefined {
  if (!isRecord(value)) return undefined;
  const rawSamples = value.samples;
  const samples = (isUnknownArray(rawSamples) ? rawSamples : [])
    .map(sample).filter((s): s is SanitizedSample => s !== undefined);
  const out: SanitizedArm = {samples};
  for (const key of ['setupMs', 'medianMs', 'prefillMs'] as const) {
    const n = num(value[key]);
    if (n !== undefined) out[key] = n;
  }
  const unsupported = sample(value.unsupported);
  if (unsupported) out.unsupported = unsupported;
  return out;
}

export interface SanitizedComparison {
  past?: number; topIdMatches?: boolean;
  maxAbsDiff?: number; violations?: number;
}

export interface PreflightStage {
  id: string; status: 'pass' | 'fail' | 'unknown'; code: string;
}

export interface SanitizedPreflight {
  firstFailingStage: string | null;
  estimatedBytes: number | null;
  stages: PreflightStage[];
}

function preflight(value: unknown): SanitizedPreflight | undefined {
  if (!isRecord(value) || !isUnknownArray(value.stages)) return undefined;
  const stageIds = new Set([
    'browser-support', 'webnn-context', 'model-files', 'runtime',
    'capacity-memory']);
  const stages: PreflightStage[] = [];
  for (const entry of value.stages.slice(0, 8)) {
    if (!isRecord(entry) || typeof entry.id !== 'string' ||
        !stageIds.has(entry.id)) continue;
    const status = entry.status === 'pass' || entry.status === 'fail' ?
      entry.status : 'unknown';
    stages.push({id: entry.id, status,
      code: typeof entry.code === 'string' && /^[a-z-]+$/.test(entry.code) ?
        entry.code : 'unverified'});
  }
  if (!stages.length) return undefined;
  return {
    firstFailingStage: typeof value.firstFailingStage === 'string' &&
      stageIds.has(value.firstFailingStage) ? value.firstFailingStage : null,
    estimatedBytes: num(value.estimatedBytes) ?? null,
    stages,
  };
}

export interface SanitizedDiagnosticReport {
  schema: 'webllm-webnn-diagnostic-v1';
  outcome?: DiagnosticOutcome;
  errorCode?: DiagnosticErrorCode;
  decision?: string;
  lastStartedStage: string | null;
  completedArms: string[];
  order?: string[];
  valid?: boolean;
  deviceEvidence?: string;
  preset?: string;
  mode?: string;
  host?: SanitizedArm;
  resident?: SanitizedArm;
  compare?: SanitizedComparison[];
  preflight?: SanitizedPreflight;
}

export function sanitizeDiagnosticReport(
  value: unknown,
): SanitizedDiagnosticReport | null {
  if (!isRecord(value)) return null;
  const out: SanitizedDiagnosticReport = {
    schema: 'webllm-webnn-diagnostic-v1',
    lastStartedStage: typeof value.lastStartedStage === 'string' &&
      stagePattern.test(value.lastStartedStage) ?
      value.lastStartedStage : null,
    completedArms: armList(value.completedArms),
  };
  if (typeof value.outcome === 'string') {
    const outcome = outcomeByName[value.outcome];
    if (outcome) out.outcome = outcome;
  }
  const errorCode = typeof value.errorCode === 'string' ?
    errorCodeByName[value.errorCode] : undefined;
  if (errorCode) {
    out.errorCode = errorCode;
  } else if (typeof value.errorCode === 'string') {
    out.errorCode = 'runtime-error';
  } else if (out.outcome === 'stopped') {
    out.errorCode = 'cancelled';
  } else if (out.outcome === 'failed' || out.outcome === 'unsupported') {
    out.errorCode = 'runtime-error';
  }
  if (typeof value.decision === 'string' &&
      (decisions.has(value.decision) ||
        /^unsupported (host|resident) (execution|session configuration)$/
          .test(value.decision))) {
    out.decision = value.decision;
  }
  const order = armList(value.order);
  if (order.length) out.order = order;
  if (typeof value.valid === 'boolean') out.valid = value.valid;
  if (value.deviceEvidence === knownDeviceEvidence) {
    out.deviceEvidence = knownDeviceEvidence;
  } else if (value.deviceEvidence === unknownDeviceEvidence) {
    out.deviceEvidence = unknownDeviceEvidence;
  }
  if (value.preset === 'k2-onnx' || value.preset === 'k2-onnx-int4') {
    out.preset = value.preset;
  }
  if (value.mode === 'host' || value.mode === 'resident' ||
      value.mode === 'fixed') {
    out.mode = value.mode;
  }
  const host = armStats(value.host);
  if (host) out.host = host;
  const resident = armStats(value.resident);
  if (resident) out.resident = resident;
  if (isUnknownArray(value.compare)) {
    out.compare = value.compare.slice(0, 64).flatMap(entry => {
      if (!isRecord(entry)) return [];
      const clean: SanitizedComparison = {};
      const past = num(entry.past);
      if (past !== undefined) clean.past = past;
      if (typeof entry.topIdMatches === 'boolean') {
        clean.topIdMatches = entry.topIdMatches;
      }
      const maxAbsDiff = num(entry.maxAbsDiff);
      if (maxAbsDiff !== undefined) clean.maxAbsDiff = maxAbsDiff;
      const violations = num(entry.violations);
      if (violations !== undefined) clean.violations = violations;
      return [clean];
    });
  }
  const check = preflight(value.preflight);
  if (check) out.preflight = check;
  return out;
}

export const DIAGNOSTIC_STORAGE_KEY = 'webllm-webnn-diagnostic-v1';

export interface DiagnosticStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export function createDiagnosticStore(
  storage: DiagnosticStorage,
  key: string = DIAGNOSTIC_STORAGE_KEY,
): {save(report: unknown): boolean; load(): SanitizedDiagnosticReport | null;
    clear(): void} {
  return {
    save(report) {
      const clean = sanitizeDiagnosticReport(report);
      if (!clean) return false;
      try {
        storage.setItem(key, JSON.stringify(clean));
        return true;
      } catch {
        return false;
      }
    },
    load() {
      let raw: string | null;
      try {
        raw = storage.getItem(key);
      } catch {
        return null;
      }
      if (!raw) return null;
      try {
        const parsed = parseJson(raw);
        if (!isRecord(parsed) ||
            parsed.schema !== 'webllm-webnn-diagnostic-v1') {
          return null;
        }
        return sanitizeDiagnosticReport(parsed);
      } catch {
        return null;
      }
    },
    clear() {
      try {
        storage.removeItem(key);
      } catch { /* storage is best-effort recovery state */ }
    },
  };
}

export type StageStatus = 'pass' | 'fail' | 'unknown';

export interface PreflightInput {
  ml: boolean;
  float16: boolean;
  context: StageStatus;
  files: StageStatus;
  runtime: StageStatus;
  capacityTokens: number;
  stagingBytes?: number;
  kvBytes?: number;
}

// One checklist for a diagnostic run: browser support, a real WebNN context,
// saved files, the saved runtime, and capacity/memory. Estimates are sums of
// known staging and KV bytes; when they are not known the stage stays
// 'unknown' and no total is invented. The first failing stage is named so a
// failed run says exactly where it stopped.
export function evaluateDiagnosticPreflight(
  input: PreflightInput,
): SanitizedPreflight {
  const support: PreflightStage = input.ml && input.float16 ?
    {id: 'browser-support', status: 'pass', code: 'ok'} :
    {id: 'browser-support', status: 'fail', code: 'unsupported'};
  const stage = (id: string, status: StageStatus): PreflightStage => ({
    id, status,
    code: status === 'pass' ? 'ok' :
      status === 'fail' ? 'unavailable' : 'unverified',
  });
  const capacityOk = Number.isFinite(input.capacityTokens) &&
    input.capacityTokens > 0 && input.capacityTokens <= 4096;
  const estimates = num(input.stagingBytes) !== undefined &&
    num(input.kvBytes) !== undefined;
  let capacity: PreflightStage;
  if (!capacityOk) {
    capacity = {id: 'capacity-memory', status: 'fail',
      code: 'capacity-exceeded'};
  } else if (!estimates) {
    capacity = {id: 'capacity-memory', status: 'unknown',
      code: 'estimate-unavailable'};
  } else {
    capacity = {id: 'capacity-memory', status: 'pass', code: 'ok'};
  }
  const stages = [support, stage('webnn-context', input.context),
    stage('model-files', input.files), stage('runtime', input.runtime),
    capacity];
  // The first stage that did not pass (failed or unverified) is the stage a
  // failed run stopped at; a fully passing checklist reports null.
  const first = stages.find(s => s.status !== 'pass');
  return {
    firstFailingStage: first ? first.id : null,
    estimatedBytes: estimates ?
      (input.stagingBytes ?? 0) + (input.kvBytes ?? 0) : null,
    stages,
  };
}
