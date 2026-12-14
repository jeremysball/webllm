import {classifyError} from './components/runtime-diagnostics.ts';
import {classifyDiagnosticFailure} from './components/webnn-diagnostic-recovery.ts';

let nextRun = 0;
// The caller captures this session's report function at the start of an
// operation. Reconnecting cannot attach an old operation to a new session.
export function runtimeTrace(report, operation, id, requested) {
  if (!report) return;
  const start = performance.now();
  const run = ++nextRun;
  const model = id === 'k2-onnx' ? 'fp16' : id === 'k2-onnx-int4' ? 'int4' : 'gguf';
  const seen = new Set();
  let observed = 'unknown', prefill, first, last, threads, tokens = 0;
  function note(phase, detail) {
    if (seen.has(phase)) return;
    seen.add(phase);
    if (phase === 'prefill') prefill = performance.now();
    report('runtime', start, {run, operation, phase, model, requested, ...detail});
  }
  function observe(device) {
    if (device !== 'cpu' && device !== 'gpu' && device !== 'npu' && device !== 'mixed') return;
    observed = observed === 'unknown' || observed === device ? device : 'mixed';
  }
  note('start');
  return {
    note, observe,
    noteThreads(value) {
      if (Number.isSafeInteger(value) && value > 0 && value <= 1024) threads = value;
    },
    progress({prompt, tokens: count, run: sample, text, reasoningDelta}) {
      // With no counts, chunks still mark timing, not token throughput.
      if (sample?.devices) for (const device of sample.devices) observe(device);
      if (sample?.stage === 'Prefill' || prompt?.processed === 0) note('prefill');
      if (Number.isSafeInteger(count) && count > tokens && count <= 131_072) {
        tokens = count;
      } else if (count !== undefined || sample || !(text || reasoningDelta)) return;
      last = performance.now();
      if (first === undefined) {
        first = last;
        note('first-token');
      } else note('decode');
    },
    finish(signal, error, failed = false, summary) {
      if (signal.aborted) note('cancelled');
      else if (failed) {
        const code = classifyDiagnosticFailure(error).errorCode;
        note('failed', {observed, error: code === 'memory-allocation' || code === 'webnn-unavailable'
          ? code : classifyError(error)});
      } else {
        const detail = {observed, ...summary};
        if (tokens) detail.tokens = tokens;
        if (threads !== undefined) detail.threads = threads;
        if (first !== undefined) detail.firstTokenMs = Math.round(first - start);
        if (prefill !== undefined && first >= prefill) detail.prefillMs = Math.round(first - prefill);
        if (last > first) {
          detail.decodeMs = Math.round(last - first);
          if (tokens > 1) {
            detail.tokensPerSec = Math.min(1_000_000, Math.round((tokens - 1) * 1_000 / (last - first)));
          }
        }
        note('done', detail);
      }
    },
  };
}
