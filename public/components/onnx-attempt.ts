import type { OwnerRecorder } from './runtime-diagnostics.js';

// The ONNX submit path in app.js, as the recorder sees it. The engine was
// just exited, so nothing is loaded in Wllama. This starts a fresh attempt
// (clearing the last run's error class). The runner starts inference timing
// only after loading succeeds; the caller records any failure.
export async function recordONNXAttempt<T>(recorder: OwnerRecorder,
  device: string, run: (onLoaded: () => void) => Promise<T>): Promise<T> {
  recorder.unloaded();
  recorder.backend({ selected: device });
  recorder.beginRequest();
  recorder.enter('loading');
  const result = await run(() => { recorder.inferenceStarted(); });
  recorder.inferenceFinished();
  recorder.enter('ready');
  return result;
}
