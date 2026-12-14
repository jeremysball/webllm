// Runtime phase state and copyable diagnostics for the two Wllama owners.
// Chat and OMP run separate Wllama workers, so each owner has its own phase.
// Everything that reaches the diagnostics text passes through a closed set
// (phase, event, backend, error class) or a strict validator. Raw prompts,
// message text, paths, URLs and error messages are never stored.

export const owners = ['chat', 'omp'] as const;
export type RuntimeOwner = typeof owners[number];

export const phases = [
  'idle', 'not-prepared', 'checking-cache', 'downloading', 'saving',
  'verifying', 'cached', 'loading', 'ready', 'request', 'inference',
  'delivery', 'failed', 'canceled',
] as const;
export type RuntimePhase = typeof phases[number];

const eventNames = [
  'cache-hit', 'cache-miss', 'download-started', 'saved', 'verified',
  'load-started', 'load-finished', 'request-received', 'inference-started',
  'inference-finished', 'delivered', 'aborted',
] as const;
export type RuntimeEvent = typeof eventNames[number] | `phase:${RuntimePhase}`;

export const errorClasses = [
  'NoSpace', 'QuotaExceeded', 'StorageLocked', 'NetworkError',
  'IntegrityError', 'AbortError', 'MissingEngine', 'RequestFailed',
  'ResponseTooLarge', 'Unknown',
] as const;
export type ErrorClass = typeof errorClasses[number];

export const installStages = [
  'open', 'fetch', 'hash', 'extract', 'commit', 'status',
] as const;
export type InstallStage = typeof installStages[number];

const onnxBackends = ['webnn', 'onnx-cpu'];
const backends = ['cpu', 'gpu', ...onnxBackends];
const buildPattern = /^[\da-f]{64}$/u;
// Catalog display names only. No slash, backslash or colon, so no path or URL.
const labelPattern = /^[A-Za-z\d][A-Za-z\d .+_-]{0,63}$/u;

function isPhase(value: unknown): value is RuntimePhase {
  return phases.some(phase => phase === value);
}

function isEvent(value: unknown): value is RuntimeEvent {
  return eventNames.some(name => name === value) ||
    (typeof value === 'string' && value.startsWith('phase:') &&
      isPhase(value.slice('phase:'.length)));
}

function isErrorClass(value: unknown): value is ErrorClass {
  return errorClasses.some(name => name === value);
}

// A thrown value is untrusted: a getter can throw and a revoked Proxy throws
// on every access. Reading it must never replace the error being handled.
function text(value: unknown, key: 'name' | 'message'): string {
  if (typeof value === 'string') return key === 'message' ? value : '';
  if (typeof value !== 'object' || value === null) return '';
  try {
    if (key === 'name') {
      return 'name' in value && typeof value.name === 'string'
        ? value.name : '';
    }
    return 'message' in value && typeof value.message === 'string'
      ? value.message : '';
  } catch {
    return '';
  }
}

const integrityMessage = new RegExp([
  'integrity', 'incomplete', 'checksum', 'hash mismatch', 'invalid local',
  'sha-?256', 'invalid terminal zip', 'size mismatch',
].join('|'), 'iu');

// The result is one of a fixed set of names; the message is only inspected.
export function classifyError(error: unknown): ErrorClass {
  const name = text(error, 'name');
  const message = text(error, 'message');
  if (name === 'AbortError') return 'AbortError';
  if (name === 'QuotaExceededError') return 'QuotaExceeded';
  if (name === 'GGUFCatalogSizeMismatch') return 'IntegrityError';
  if (name === 'NoModificationAllowedError') return 'StorageLocked';
  if (/no space available|enospc|storage is full|disk (is )?full/iu
    .test(message)) return 'NoSpace';
  if (/quota/iu.test(message)) return 'QuotaExceeded';
  if (integrityMessage.test(message)) return 'IntegrityError';
  if (/\bHTTP \d{3}\b|download failed|could not download|^could not reach /iu
    .test(message) ||
    (name === 'TypeError' && /fetch|network|load failed/iu.test(message))) {
    return 'NetworkError';
  }
  return 'Unknown';
}

const classSentence: Record<ErrorClass, string> = {
  NoSpace: 'The browser has no space left to save this file.',
  QuotaExceeded: 'The browser storage quota was exceeded.',
  StorageLocked: 'Another tab or worker is holding the stored file.',
  NetworkError: 'The network request failed.',
  IntegrityError: 'The saved files failed their size or integrity check.',
  AbortError: 'The operation was stopped.',
  MissingEngine: 'No browser K2 model is loaded.',
  RequestFailed: 'The browser K2 request failed or was rejected.',
  ResponseTooLarge: 'The model response was too large to deliver.',
  Unknown: 'The operation failed for an unrecognized reason.',
};

const storageGuidance = 'Other saved models, chats and project files were ' +
  'left untouched. Free browser storage or choose a smaller model, then ' +
  'retry.';

export function isStorageFailure(cls: ErrorClass): boolean {
  return cls === 'NoSpace' || cls === 'QuotaExceeded';
}

// For the person's own screen only. Diagnostics never use this text.
export function readableFailure(error: unknown): string {
  const raw = text(error, 'message').trim();
  const cls = classifyError(error);
  const base = raw || classSentence[cls];
  return isStorageFailure(cls) ? `${base} ${storageGuidance}` : base;
}

interface Timings {
  prefill?: number;
  firstToken?: number;
  decode?: number;
  inference?: number;
  firstVisibleOutput?: number;
}

interface Quota {
  readonly usage: number;
  readonly quota: number;
}

// Actual Wllama thread use, as observed from the loaded engine. The app
// never sets n_threads: Wllama's own default is floor(hardwareConcurrency
// /2), gated on SharedArrayBuffer support, falling back to one thread
// when multithreading is unavailable. Recording the observed count (and
// the isolation it depended on) proves which of those actually ran —
// a requested count alone says nothing about the worker.
export interface ThreadObservation {
  readonly requested: 'auto';
  readonly observed: number;
  readonly hardwareConcurrency: number | undefined;
  readonly crossOriginIsolated: boolean | undefined;
}

interface OwnerState {
  phase: RuntimePhase;
  provider?: 'wllama' | 'onnx-runtime';
  selectedBackend?: string;
  loadedBackend?: string;
  threads?: ThreadObservation;
  cachedModel?: string;
  // Undefined until storage was checked or a model was prepared.
  savedModels?: string[];
  loadedModel?: string;
  requiredModel?: string;
  expectedBytes?: number;
  loadedBytes?: number;
  lastEvent?: { name: RuntimeEvent; at: number };
  errorClass?: ErrorClass;
  failedDuring?: RuntimePhase;
  quota?: Quota;
  timings: Timings;
  requestAt?: number;
  inferenceAt?: number;
  prefillAt?: number;
  firstTokenAt?: number;
  deliveredAt?: number;
}

function bytes(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isSafeInteger(value) &&
    value >= 0 ? value : undefined;
}

function label(value: unknown): string | undefined {
  return typeof value === 'string' && labelPattern.test(value)
    ? value : undefined;
}

function backend(value: unknown): string | undefined {
  return typeof value === 'string' && backends.includes(value)
    ? value : undefined;
}

export interface GenerationObservation {
  readonly prompt?: boolean;
  readonly tokens?: number;
  readonly visible?: boolean;
}

export class OwnerRecorder {
  readonly state: OwnerState = { phase: 'idle', timings: {} };
  private readonly now: () => number;
  private readonly changed: () => void;
  // True while a preparation runs with a model still loaded in the engine.
  private engineKept = false;
  private preparing = false;

  get preparationActive(): boolean { return this.preparing; }

  finishPreparation(): void { this.preparing = false; }

  constructor(now: () => number, changed: () => void = () => {}) {
    this.now = now;
    this.changed = changed;
  }

  enter(phase: RuntimePhase): void {
    if (!isPhase(phase)) return;
    this.state.phase = phase;
    if (phase !== 'failed' && phase !== 'canceled') {
      delete this.state.failedDuring;
    }
    this.event(`phase:${phase}`);
    this.changed();
  }

  event(name: RuntimeEvent): void {
    if (isEvent(name)) this.state.lastEvent = { name, at: this.now() };
    this.changed();
  }

  // A new preparation clears the previous attempt's transient facts. It also
  // forgets the loaded model, since the app exits the engine before it
  // switches models; a preparation that leaves the engine loaded says so.
  startPreparation({ engineLoaded = false }: { engineLoaded?: boolean } = {}):
  void {
    const { state } = this;
    if (!engineLoaded) this.forgetLoaded();
    this.preparing = true;
    this.engineKept = engineLoaded;
    delete state.errorClass;
    delete state.expectedBytes;
    delete state.loadedBytes;
    state.timings = {};
    this.enter('checking-cache');
    this.changed();
  }

  // The result of a read-only look at what browser storage already holds.
  // It tells the person what is saved; it changes no phase.
  noteSaved(names: readonly unknown[]): void {
    const saved: string[] = [];
    for (const name of names) {
      const value = label(name);
      if (value && !saved.includes(value)) saved.push(value);
    }
    this.state.savedModels = saved;
    this.changed();
  }

  // The engine was exited, so nothing is loaded any more. A phase that
  // needed the loaded engine falls back to what is still saved; phases
  // for preparation, failure and the like keep their place.
  unloaded(): void {
    const { state } = this;
    this.forgetLoaded();
    const live = ['loading', 'ready', 'request', 'inference', 'delivery'];
    if (live.includes(state.phase)) {
      this.enter(state.cachedModel ? 'cached' : 'idle');
    }
    this.changed();
  }

  private forgetLoaded(): void {
    delete this.state.loadedModel;
    delete this.state.loadedBackend;
    delete this.state.threads;
  }

  // Observed thread count from a loaded Wllama engine, validated like
  // every other number here: an unusable value is omitted, never guessed.
  threads(observed: unknown, environment: {
    hardwareConcurrency?: unknown; crossOriginIsolated?: unknown;
  } = {}): void {
    const count = bytes(observed);
    if (count === undefined || count < 1) return;
    const cores = bytes(environment.hardwareConcurrency);
    this.state.threads = {
      requested: 'auto',
      observed: count,
      hardwareConcurrency: cores !== undefined && cores >= 1
        ? cores : undefined,
      crossOriginIsolated: typeof environment.crossOriginIsolated === 'boolean'
        ? environment.crossOriginIsolated : undefined,
    };
    this.changed();
  }

  expectBytes(value: number): void {
    const expected = bytes(value);
    if (expected !== undefined) this.state.expectedBytes = expected;
    this.changed();
  }

  progress(loaded: number, total?: number): void {
    const { state } = this;
    const done = bytes(loaded);
    const expected = bytes(total);
    if (done !== undefined) state.loadedBytes = done;
    if (expected !== undefined && expected > 0) {
      state.expectedBytes ??= expected;
      if (state.phase === 'downloading' && done !== undefined &&
        done >= expected) this.enter('saving');
    }
    this.changed();
  }

  backend(selection: { selected?: string; loaded?: string }): void {
    const selected = backend(selection.selected);
    const loaded = backend(selection.loaded);
    if (selected) {
      this.state.selectedBackend = selected;
      this.state.provider = onnxBackends.includes(selected)
        ? 'onnx-runtime' : 'wllama';
    }
    if (loaded) this.state.loadedBackend = loaded;
    this.changed();
  }

  quotaHint({ usage, quota }: { usage: number; quota: number }): void {
    const used = bytes(usage);
    const limit = bytes(quota);
    if (used !== undefined && limit !== undefined) {
      this.state.quota = { usage: used, quota: limit };
    }
    this.changed();
  }

  requireModel(name: string): void {
    const value = label(name);
    if (value) this.state.requiredModel = value;
    this.changed();
  }

  cached(name: string): void {
    const value = label(name);
    if (value) {
      this.state.cachedModel = value;
      const saved = this.state.savedModels ??= [];
      if (!saved.includes(value)) saved.push(value);
    }
    // A preparation that left the engine loaded does not unload anything.
    this.enter(this.engineKept && this.state.loadedModel ? 'ready' : 'cached');
    this.changed();
  }

  loaded(name: string): void {
    const value = label(name);
    if (value) this.state.loadedModel = value;
    this.enter('ready');
    this.changed();
  }

  notPrepared(required: string): void {
    this.forgetLoaded();
    this.engineKept = false;
    delete this.state.errorClass;
    this.requireModel(required);
    this.enter('not-prepared');
    this.changed();
  }

  beginRequest(): void {
    const { state } = this;
    delete state.errorClass;
    delete state.inferenceAt;
    delete state.prefillAt;
    delete state.firstTokenAt;
    delete state.deliveredAt;
    state.timings = {};
    state.requestAt = this.now();
    this.event('request-received');
    this.enter('request');
    this.changed();
  }

  inferenceStarted(): void {
    this.state.inferenceAt = this.now();
    this.enter('inference');
    this.event('inference-started');
    this.changed();
  }

  // Counts and flags only. Streamed text never enters the recorder.
  observeGeneration({ prompt, tokens, visible }: GenerationObservation): void {
    const { state } = this;
    const at = this.now();
    if (prompt === true && state.prefillAt === undefined &&
      state.firstTokenAt === undefined) state.prefillAt = at;
    const token = (tokens !== undefined && Number.isFinite(tokens) &&
      tokens > 0) || visible === true;
    if (token && state.firstTokenAt === undefined) {
      state.firstTokenAt = at;
      state.timings.firstToken = at - (state.inferenceAt ?? state.requestAt ??
        at);
      if (state.prefillAt !== undefined) {
        state.timings.prefill = at - state.prefillAt;
      }
    }
    if (visible === true) this.markVisible(at);
    this.changed();
  }

  inferenceFinished(): void {
    const { state } = this;
    const at = this.now();
    if (state.inferenceAt !== undefined) {
      state.timings.inference = at - state.inferenceAt;
    }
    if (state.firstTokenAt !== undefined) {
      state.timings.decode = at - state.firstTokenAt;
    }
    this.event('inference-finished');
    this.changed();
  }

  delivered(): void {
    this.state.deliveredAt = this.now();
    this.enter('delivery');
    this.event('delivered');
    this.changed();
  }

  // OMP output counts only after the response reached the guest.
  visibleOutput(): void {
    if (this.state.deliveredAt === undefined) return;
    this.markVisible(this.now());
    this.changed();
  }

  private markVisible(at: number): void {
    const { state } = this;
    if (state.requestAt === undefined ||
      state.timings.firstVisibleOutput !== undefined) return;
    state.timings.firstVisibleOutput = at - state.requestAt;
  }

  fail(error: unknown): void {
    this.failWith(classifyError(error));
    this.changed();
  }

  failWith(cls: ErrorClass): void {
    if (!isErrorClass(cls)) return;
    const { state } = this;
    const during = state.phase;
    if (cls === 'MissingEngine') this.enter('not-prepared');
    else {
      // The first failure keeps the place where it happened.
      const settled = during === 'failed' || during === 'canceled';
      this.enter(cls === 'AbortError' ? 'canceled' : 'failed');
      if (!settled) state.failedDuring = during;
    }
    state.errorClass = cls;
    this.changed();
  }
}

// Reads the actual thread count from a loaded Wllama engine and records
// it on the owner. getNumThreads throws before a model is loaded, so an
// unloaded or hostile engine records nothing. Callers pass the page's
// navigator values; they are validated in threads(), never trusted.
export function noteWllamaThreads(recorder: OwnerRecorder,
  engine: { getNumThreads(): number },
  environment: {
    hardwareConcurrency?: unknown; crossOriginIsolated?: unknown;
  } = {},
): void {
  let observed: number;
  try {
    observed = engine.getNumThreads();
  } catch {
    return;
  }
  recorder.threads(observed, environment);
}

const ownerNames: Record<RuntimeOwner, string> = { chat: 'Chat', omp: 'OMP' };
const phaseLabels: Record<RuntimePhase, string> = {
  'idle': 'Idle',
  'not-prepared': 'Model not prepared',
  'checking-cache': 'Checking cache',
  'downloading': 'Downloading',
  'saving': 'Saving to browser storage',
  'verifying': 'Closing and verifying files',
  'cached': 'Saved, not loaded',
  'loading': 'Loading into Wllama',
  'ready': 'Ready',
  'request': 'Request received',
  'inference': 'Running inference',
  'delivery': 'Delivered to terminal',
  'failed': 'Failed',
  'canceled': 'Canceled',
};

export interface OwnerView {
  readonly owner: RuntimeOwner;
  readonly provider: 'wllama' | 'onnx-runtime' | undefined;
  readonly route: 'chat' | 'omp-bridge';
  readonly phase: RuntimePhase;
  readonly selectedBackend: string | undefined;
  readonly loadedBackend: string | undefined;
  readonly threads: ThreadObservation | undefined;
  readonly cachedModel: string | undefined;
  readonly savedModels: readonly string[] | undefined;
  readonly loadedModel: string | undefined;
  readonly requiredModel: string | undefined;
  readonly expectedBytes: number | undefined;
  readonly loadedBytes: number | undefined;
  readonly lastEvent: { name: RuntimeEvent; msAgo: number } | undefined;
  readonly errorClass: ErrorClass | undefined;
  readonly failedDuring: RuntimePhase | undefined;
  readonly explanation: string | undefined;
  readonly timingsMs: Timings | undefined;
  readonly quotaHint: {
    usageBytes: number; quotaBytes: number; note: string;
  } | undefined;
}

export interface InstallFailure {
  readonly stage: InstallStage;
  readonly errorClass: ErrorClass;
}

// The last install failure as a closed stage and class, never a message.
export class InstallRecorder {
  private failure: InstallFailure | undefined;

  get lastFailure(): InstallFailure | undefined { return this.failure; }

  fail(stage: InstallStage, errorClass: ErrorClass): void {
    this.failure = { stage, errorClass };
  }

  clear(): void { this.failure = undefined; }
}

export interface DiagnosticsSnapshot {
  readonly schema: 1;
  readonly app: { readonly build: string | undefined };
  readonly owners: Record<RuntimeOwner, OwnerView>;
  readonly installer: { readonly lastFailure: InstallFailure | undefined };
}

export interface DiagnosticsOptions {
  readonly now?: () => number;
  readonly build?: string;
  // A broken view must not break recording, and must not vanish either.
  readonly onSubscriberError?: (error: unknown) => void;
}

type Listener = (owner: RuntimeOwner) => void;

function roundTimings(timings: Timings): Timings | undefined {
  const keys = ['prefill', 'firstToken', 'decode', 'inference',
    'firstVisibleOutput'] as const;
  const result: Timings = {};
  for (const key of keys) {
    const value = timings[key];
    if (value !== undefined) result[key] = Math.round(value);
  }
  return keys.some(key => result[key] !== undefined) ? result : undefined;
}

const failureExplanations: Partial<Record<ErrorClass, string>> = {
  NoSpace: 'Browser storage rejected the save. ' + storageGuidance +
    ' A storage quota estimate is only a hint.',
  QuotaExceeded: 'Browser storage rejected the save. ' + storageGuidance +
    ' A storage quota estimate is only a hint.',
  StorageLocked: 'Another tab or worker holds the stored file. Close other ' +
    'tabs of this app and retry.',
  NetworkError: 'A network request failed before the files were complete.',
  IntegrityError: 'The files failed their size or integrity check.',
  RequestFailed: 'The browser K2 request failed or was rejected before ' +
    'a model answer.',
  ResponseTooLarge: 'The model response exceeded the terminal delivery ' +
    'limit.',
};

function notPreparedExplanation(omp: OwnerState, chat: OwnerState): string {
  const required = omp.requiredModel;
  let message = 'No browser K2 model is loaded for OMP.';
  if (required) message += ` OMP needs ${required}.`;
  const saved = (chat.savedModels ?? []).filter(name => name !== required);
  if (saved.length > 0) {
    message += ` Chat has ${saved.join(', ')} saved. Chat and OMP use ` +
      'separate Wllama workers, so that file does not satisfy OMP.';
  } else if (chat.savedModels === undefined) {
    // Absent beats wrong: do not imply that nothing is saved.
    message += ' Chat saved-model state was not checked this session.';
  }
  return message + ' Prepare it under Optional OMP model.';
}

export class RuntimeDiagnostics {
  readonly chat: OwnerRecorder;
  readonly omp: OwnerRecorder;
  readonly installer = new InstallRecorder();
  private readonly now: () => number;
  private readonly build: string | undefined;
  private readonly listeners = new Set<Listener>();
  private readonly onSubscriberError: (error: unknown) => void;

  constructor({ now = () => performance.now(), build, onSubscriberError }:
  DiagnosticsOptions = {}) {
    this.now = now;
    this.build = typeof build === 'string' && buildPattern.test(build)
      ? build : undefined;
    this.onSubscriberError = onSubscriberError ??
      (error => { reportError(error); });
    this.chat = new OwnerRecorder(now, () => { this.notify('chat'); });
    this.omp = new OwnerRecorder(now, () => { this.notify('omp'); });
  }

  // Returns the function that stops listening.
  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => { this.listeners.delete(listener); };
  }

  private notify(owner: RuntimeOwner): void {
    for (const listener of this.listeners) {
      try { listener(owner); } catch (error) { this.onSubscriberError(error); }
    }
  }

  label(owner: RuntimeOwner): string {
    return `${ownerNames[owner]} · ${phaseLabels[this[owner].state.phase]}`;
  }

  private view(owner: RuntimeOwner): OwnerView {
    const state = this[owner].state;
    const at = this.now();
    const { timings } = state;
    const cls = state.errorClass;
    let explanation: string | undefined;
    if (owner === 'omp' && state.phase === 'not-prepared') {
      explanation = notPreparedExplanation(state, this.chat.state);
    } else if (cls) explanation = failureExplanations[cls];
    return {
      owner,
      // OMP only ever runs the Wllama bridge; Chat is unknown until it runs.
      provider: owner === 'omp' ? 'wllama' : state.provider,
      route: owner === 'chat' ? 'chat' : 'omp-bridge',
      phase: state.phase,
      selectedBackend: state.selectedBackend,
      loadedBackend: state.loadedBackend,
      threads: state.threads && {...state.threads},
      cachedModel: state.cachedModel,
      savedModels: state.savedModels && [...state.savedModels],
      loadedModel: state.loadedModel,
      requiredModel: state.requiredModel,
      expectedBytes: state.expectedBytes,
      loadedBytes: state.loadedBytes,
      lastEvent: state.lastEvent && {
        name: state.lastEvent.name, msAgo: Math.round(at - state.lastEvent.at),
      },
      errorClass: cls,
      failedDuring: state.failedDuring,
      explanation,
      timingsMs: roundTimings(timings),
      quotaHint: state.quota && {
        usageBytes: state.quota.usage, quotaBytes: state.quota.quota,
        note: 'estimate only, not a limit',
      },
    };
  }

  snapshot(): DiagnosticsSnapshot {
    return {
      schema: 1, app: { build: this.build },
      owners: { chat: this.view('chat'), omp: this.view('omp') },
      installer: { lastFailure: this.installer.lastFailure },
    };
  }

  // Unknown fields are left out, never guessed.
  toText(): string {
    return JSON.stringify(this.snapshot(), null, 2);
  }
}

export interface ClipboardLike {
  writeText(text: string): Promise<void>;
}

export interface StorageLike {
  estimate(): Promise<unknown>;
}

export type CopyResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly text: string };

function whole(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value) : undefined;
}

// The estimate is only a hint, so a missing or failing one is left out.
// Read it ahead of a copy (at startup, after each copy): a copy cannot wait
// for it, because its clipboard write must start inside the click.
export async function refreshQuota(diagnostics: RuntimeDiagnostics,
  storage: StorageLike | undefined): Promise<void> {
  if (!storage) return;
  let estimate: unknown;
  try { estimate = await storage.estimate(); } catch { return; }
  if (typeof estimate !== 'object' || estimate === null) return;
  const usage = 'usage' in estimate ? whole(estimate.usage) : undefined;
  const quota = 'quota' in estimate ? whole(estimate.quota) : undefined;
  if (usage === undefined || quota === undefined) return;
  diagnostics.chat.quotaHint({ usage, quota });
  diagnostics.omp.quotaHint({ usage, quota });
}

// A failed copy returns the text so the caller can show it for manual copy.
// writeText is called before the first await so it still counts as part of
// the click (Safari drops user activation across an await). The quota hint
// is whatever refreshQuota already read; this call refreshes it for the next.
export async function copyDiagnostics(diagnostics: RuntimeDiagnostics,
  clipboard: ClipboardLike | undefined, storage?: StorageLike):
  Promise<CopyResult> {
  const text = diagnostics.toText();
  if (!clipboard) return { ok: false, text };
  let write: Promise<void>;
  try {
    write = clipboard.writeText(text);
  } catch {
    return { ok: false, text };
  }
  void refreshQuota(diagnostics, storage);
  try {
    await write;
    return { ok: true };
  } catch {
    return { ok: false, text };
  }
}
