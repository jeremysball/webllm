import {classifyDiagnosticFailure}
  from './webnn-diagnostic-recovery.ts';
import type {FP16KVArm as Arm, FP16KVProgress}
  from './webnn-pair-progress.js';

type ProgressUpdate = Omit<FP16KVProgress, 'order' | 'elapsedMs'>;
interface Tensor {
  location: string;
  data: {byteLength: number};
  dispose(): void;
}
type Tensors = Record<string, Tensor>;
interface Session {
  run(feeds: Tensors): Promise<Tensors>;
  release(): Promise<void>;
}
interface Dispatch {
  calls: number;
  callsWithDevices: number;
  devices: string[];
  readTensorCalls?: number;
}
interface Observation {
  ms: number;
  past: number;
  dispatch: Dispatch | null;
  logitsLocation: string | null;
  hostLogitsBytes: number;
  hostKVBytes: number;
  kvLocations: Record<string, number>;
}
interface Stats {
  samples: Observation[];
  setupMs?: number;
  medianMs?: number;
  prefillMs?: number;
  unsupported?: Observation;
}
interface Comparison {
  past: number;
  topIdMatches: boolean;
  maxAbsDiff: number;
  violations: number;
}
interface Report {
  decision?: string;
  errorCode?: string;
  lastStartedStage?: string;
  completedArms?: string[];
  valid?: boolean;
  compare?: Comparison[];
  deviceEvidence?: string;
  host?: Stats;
  resident?: Stats;
}
interface Probe {
  createSession(arm: Arm): Promise<Session>;
  makeInputs(tokens: number[], past: number, cache?: Tensors): Tensors;
  outputNames: string[];
  signal: AbortSignal;
  reverse: boolean;
  logitsView(tensor: Tensor): ArrayLike<number>;
  reportDispatch(): Dispatch | undefined;
  resetDispatch(): void;
  checkpoint(signal: AbortSignal): Promise<void>;
  report: Report;
  progress?(update: ProgressUpdate): void;
  handoff?(): void;
  clock?: () => number;
}

const prompt = Array.from({length: 32}, (_, i) => 1000 + i);
const inputs = [prompt, ...Array.from({length: 7}, (_, i) => [100 + i])];
const decodeTotal = inputs.length - 1;
const warmupDecode = 3;

function release(tensors: Tensors | undefined): void {
  if (tensors) for (const tensor of Object.values(tensors)) tensor.dispose();
}

interface Binding {preferredOutputLocation?: Record<string, string>}

export function probeKVOptions(names: string[], arm: Arm): Binding {
  if (arm === 'host') return {};
  const locations: Record<string, string> = {logits: 'cpu'};
  for (const name of names) locations[name] = 'ml-tensor';
  return {preferredOutputLocation: locations};
}

function topId(values: Float32Array): number {
  let top = -1, max = -Infinity;
  for (const [i, value] of values.entries()) {
    if (!Number.isFinite(value)) throw new Error('Non-finite logits');
    if (value > max) { top = i; max = value; }
  }
  if (top < 0) throw new Error('Empty logits');
  return top;
}

function compare(host: Float32Array, resident: Float32Array,
  past: number): Comparison {
  if (host.length !== resident.length) throw new Error('Logit size mismatch');
  let maxAbsDiff = 0, violations = 0;
  for (const [i, value] of host.entries()) {
    const d = Math.abs(value - (resident[i] ?? NaN));
    maxAbsDiff = Math.max(maxAbsDiff, d);
    if (d > 0.05 + 0.01 * Math.abs(value)) violations++;
  }
  return {past, maxAbsDiff, violations,
    topIdMatches: topId(host) === topId(resident)};
}

export async function compareKV(p: Probe): Promise<Report> {
  const {signal, report, outputNames} = p;
  const clock = p.clock ?? (() => performance.now());
  const order: Arm[] = p.reverse ? ['resident', 'host'] : ['host', 'resident'];
  const comparisons: Comparison[] = [];
  Object.assign(report, {order, decision: 'insufficient measurements',
    completedArms: [] as string[], lastStartedStage: 'preflight',
    prefillTokens: prompt.length, warmupDecode,
    measuredDecode: decodeTotal - warmupDecode,
    firstMeasuredPast: prompt.length + warmupDecode, compare: comparisons});
  const reference: Float32Array[] = [];
  let lastStep: FP16KVProgress['lastStep'];
  for (const arm of order) {
    signal.throwIfAborted();
    const expected = arm === 'host' ? 'cpu' : 'ml-tensor';
    const stats: Stats = {samples: []};
    report[arm] = stats;
    let session: Session | undefined, cache: Tensors | undefined;
    let past = 0;
    let promptCompleted = 0, decodeCompleted = 0;
    const publication = {stopping: false};
    const publish = (next: ProgressUpdate['phase']) => {
      if (next !== 'stopping') report.lastStartedStage = `${arm}:${next}`;
      const phase = signal.aborted ? 'stopping' : next;
      if (phase === 'stopping') publication.stopping = true;
      p.progress?.({phase, activeArm: arm, promptCompleted,
        promptTotal: prompt.length, decodeCompleted, decodeTotal, warmupDecode,
        ...(lastStep && {lastStep})});
    };
    try {
      publish('init');
      await p.checkpoint(signal);
      signal.throwIfAborted();
      const init = clock();
      session = await p.createSession(arm);
      stats.setupMs = clock() - init;
      signal.throwIfAborted();
      for (const [i, tokens] of inputs.entries()) {
        const kind = i === 0 ? 'prefill' : 'decode';
        report.lastStartedStage = `${arm}:${kind}`;
        if (i <= 1) publish(kind);
        if (i === 0 && arm === order[0]) p.handoff?.();
        await p.checkpoint(signal);
        signal.throwIfAborted();
        const feeds = p.makeInputs(tokens, past, cache);
        cache = undefined;
        let outputs: Tensors | undefined;
        try {
          p.resetDispatch();
          const start = clock();
          outputs = await session.run(feeds);
          const ms = clock() - start;
          // Report runtime completion before validating or releasing outputs.
          const dispatch = p.reportDispatch() ?? null;
          if (p.progress) {
            if (i === 0) promptCompleted = tokens.length;
            else decodeCompleted++;
            lastStep = {arm, kind, step: i || 1, runMs: ms, dispatch};
            publish(kind);
          }
          signal.throwIfAborted();
          const logits = outputs.logits;
          const kvLocations: Record<string, number> = {};
          let hostKVBytes = 0;
          for (const k of outputNames) {
            const t = outputs[k], loc = t?.location ?? 'missing';
            kvLocations[loc] = (kvLocations[loc] ?? 0) + 1;
            if (t?.location === 'cpu') hostKVBytes += t.data.byteLength;
          }
          const sample = {ms, past, hostKVBytes, dispatch, kvLocations,
            logitsLocation: logits?.location ?? null,
            hostLogitsBytes: logits?.location === 'cpu' ?
              logits.data.byteLength : 0};
          if (logits?.location !== 'cpu' ||
              Object.keys(outputs).length !== outputNames.length + 1 ||
              kvLocations[expected] !== outputNames.length) {
            stats.unsupported = sample;
            report.decision = 'unsupported output binding';
            throw new Error(`${arm} requires CPU logits and all KV: ` +
              expected);
          }
          if (dispatch?.devices.some(device => device !== 'npu')) {
            stats.unsupported = sample;
            report.decision = 'unsupported observed device route';
            throw new Error(report.decision);
          }
          const values = Float32Array.from(p.logitsView(logits));
          const ref = reference[i];
          if (!ref) { topId(values); reference.push(values); }
          else comparisons.push(arm === 'host' ? compare(values, ref, past) :
            compare(ref, values, past));
          if (!i) stats.prefillMs = ms;
          if (i > warmupDecode) stats.samples.push(sample);
          logits.dispose();
          delete outputs.logits;
          cache = outputs;
          outputs = undefined;
          past += tokens.length;
        } finally {
          release(feeds);
          release(outputs);
        }
      }
      publish('finishing');
      if (p.progress) await p.checkpoint(signal);
    } catch (error) {
      if (signal.aborted && !publication.stopping) publish('stopping');
      if (typeof error === 'object' && error && 'name' in error &&
          error.name === 'NotSupportedError') {
        report.decision = `unsupported ${arm} ` +
          (session ? 'execution' : 'session configuration');
      }
      report.errorCode = report.decision?.startsWith('unsupported') ?
        'unsupported' :
        classifyDiagnosticFailure(error, {aborted: signal.aborted}).errorCode;
      throw error;
    } finally {
      try { release(cache); } finally { await session?.release(); }
    }
    signal.throwIfAborted();
    const times = stats.samples.map(s => s.ms).sort((a, b) => a - b);
    const [, low, high] = times;
    if (low === undefined || high === undefined) throw new Error('No median');
    stats.medianMs = (low + high) / 2;
    report.completedArms = [...(report.completedArms ?? []), arm];
  }
  report.valid = comparisons.every(c => c.topIdMatches && !c.violations);
  const samples = [...(report.host?.samples ?? []),
    ...(report.resident?.samples ?? [])];
  const observed = samples.every(({dispatch}) => dispatch &&
    dispatch.calls > 0 && dispatch.callsWithDevices === dispatch.calls &&
    dispatch.devices.length === 1 && dispatch.devices[0] === 'npu');
  report.deviceEvidence = observed ?
    'npu on all observed dispatches; full graph placement unknown' :
    'unknown or incomplete; requested NPU is not a measurement';
  report.decision = !report.valid ? 'reject: logits differ' :
    (report.resident?.medianMs ?? Infinity) < 0.9 * (report.host?.medianMs ?? 0)
      ? 'candidate: confirm in opposite order' : 'no material decode gain';
  return report;
}
type Weights = {path: string; data: Uint8Array}[];
interface Context {destroy(): void}
interface Adapter<C extends Context> {
  read(path: string): Response | Promise<Response>;
  files: {path: string}[];
  runtime: Response;
  wasm: {wasmBinary?: ArrayBuffer | undefined};
  context(): Promise<C>;
  observe(ctx: C): {
    reset(): void;
    report: Probe['reportDispatch'];
  } | undefined;
  compile(graph: Uint8Array, weights: Weights, ctx: C,
    options: Binding): Promise<Session>;
  handoff(): void;
}

type Inputs = Omit<Probe, 'createSession' | 'resetDispatch' | 'reportDispatch' |
  'handoff'>;

export async function runPinnedKV<C extends Context>(p: Inputs,
  a: Adapter<C>): Promise<Report> {
  const {signal} = p;
  // Create the context before staging any weights: an unsupported browser
  // fails in seconds instead of after the full FP16 load. Weights are staged
  // per arm and released as soon as that arm's session is compiled (the
  // INT4 loader's layerwise pattern), instead of being retained for the
  // whole comparison; the cache read for the second arm is a fresh copy.
  const ctx = await a.context();
  const previous = a.wasm.wasmBinary;
  try {
    signal.throwIfAborted();
    const binary = await a.runtime.arrayBuffer();
    signal.throwIfAborted();
    a.wasm.wasmBinary = binary;
    const dispatch = a.observe(ctx);
    const stageWeights = async (): Promise<{
      graph: Uint8Array; weights: Weights}> => {
      // Each read must yield a fresh Response: a consumed body cannot be
      // read again for the second arm.
      const graphResponse = await a.read('model.onnx');
      const graph = new Uint8Array(await graphResponse.arrayBuffer());
      const weights: Weights = [];
      for (const {path} of a.files) {
        if (!path.endsWith('.weight')) continue;
        signal.throwIfAborted();
        const response = await a.read(path);
        const data = new Uint8Array(await response.arrayBuffer());
        weights.push({path, data});
      }
      signal.throwIfAborted();
      return {graph, weights};
    };
    return await compareKV({...p, resetDispatch: () => dispatch?.reset(),
      reportDispatch: () => dispatch?.report(),
      handoff() { a.handoff(); },
      createSession: async arm => {
        const {graph, weights} = await stageWeights();
        try {
          return await a.compile(graph, weights, ctx,
            probeKVOptions(p.outputNames, arm));
        } finally {
          weights.length = 0;
        }
      },
    });
  } finally {
    a.wasm.wasmBinary = previous;
    ctx.destroy();
  }
}
