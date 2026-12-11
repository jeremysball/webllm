export type FP16KVArm = 'host' | 'resident';

export interface FP16KVProgress {
  order: readonly [FP16KVArm, FP16KVArm];
  phase: 'preflight' | 'init' | 'prefill' | 'decode' | 'finishing' |
    'complete' | 'stopping' | 'stopped' | 'failed';
  elapsedMs: number;
  activeArm?: FP16KVArm;
  promptCompleted?: number;
  promptTotal?: number;
  decodeCompleted?: number;
  decodeTotal?: number;
  warmupDecode?: number;
  lastStep?: {
    arm: FP16KVArm;
    kind: 'prefill' | 'decode';
    step: number;
    runMs: number;
    dispatch: {
      calls: number;
      callsWithDevices: number;
      devices: readonly string[];
      readTensorCalls?: number;
    } | null;
  };
  detail?: string;
}

const phases: Record<FP16KVProgress['phase'], string> = {
  preflight: 'Preparing saved model and runtime',
  init: 'Initializing session',
  prefill: 'Prefill (first token position)',
  decode: 'Decoding',
  finishing: 'Finishing comparison',
  complete: 'Complete',
  stopping: 'Stopping after the current runtime operation',
  stopped: 'Stopped',
  failed: 'Failed',
};

function count(done: number | undefined, total: number | undefined): string {
  if (total === undefined) return done?.toString() ?? '?';
  return `${done?.toString() ?? '?'} / ${total.toString()}`;
}

function lastRun(step: NonNullable<FP16KVProgress['lastStep']>): string {
  const {dispatch, runMs} = step;
  const position = step.kind === 'prefill' ? ' (first token position)' : '';
  const duration = runMs > 0 && runMs < 0.1 ? '<0.1 ms' :
    `${runMs.toFixed(1)} ms`;
  let text = `Last completed step: ${step.arm} ${step.kind} ` +
    `#${step.step.toString()}${position} · session.run wall time: ${duration}`;
  text += ' · Dispatch submissions: ' +
    (dispatch?.calls.toString() ?? 'unavailable');
  text += ' · readTensor calls: ' +
    (dispatch?.readTensorCalls?.toString() ?? 'unavailable');
  const labels = dispatch && dispatch.devices.length > 0 ?
    dispatch.devices.join(', ') : 'unknown';
  text += ` · Observed graph devices: ${labels}`;
  if (dispatch) {
    const coverage = count(dispatch.callsWithDevices, dispatch.calls);
    text += ` (${coverage} dispatches labeled)`;
  }
  return text + '; full graph placement unknown';
}

export function formatFP16KVProgress(progress: FP16KVProgress): string {
  const {order, phase, activeArm, promptCompleted, promptTotal,
    decodeCompleted, decodeTotal, warmupDecode, lastStep, detail} = progress;
  let text = `${phases[phase]} · Order: ${order[0]} → ${order[1]}`;
  if (activeArm) {
    const arm = (order.indexOf(activeArm) + 1).toString();
    text += ` · Arm ${arm} / ${order.length.toString()}: ${activeArm}`;
  }
  text += ` · Elapsed: ${(progress.elapsedMs / 1000).toFixed(2)} s`;
  if (promptCompleted !== undefined || promptTotal !== undefined) {
    const prompt = count(promptCompleted, promptTotal);
    text += ` · Prompt (prefill): ${prompt} tokens`;
  }
  if (decodeCompleted !== undefined || decodeTotal !== undefined) {
    text += ` · Decode: ${count(decodeCompleted, decodeTotal)} steps`;
  }
  if (warmupDecode !== undefined) {
    const warmupDone = decodeCompleted === undefined ? undefined :
      Math.min(decodeCompleted, warmupDecode);
    const postDone = decodeCompleted === undefined ? undefined :
      Math.max(0, decodeCompleted - warmupDecode);
    const postTotal = decodeTotal === undefined ? undefined :
      decodeTotal - warmupDecode;
    text += ` · Warmup: ${count(warmupDone, warmupDecode)} · ` +
      `Post-warmup runtime steps: ${count(postDone, postTotal)}`;
  }
  text += ' · Requested: WebNN / NPU · ' + (lastStep ? lastRun(lastStep) :
    'Last completed step: unavailable · Observed graph devices: unknown');
  text += ' · Separate dispatch/readback durations not reported';
  return detail ? `${text} · ${detail}` : text;
}
