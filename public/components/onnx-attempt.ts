import type { OwnerRecorder } from './runtime-diagnostics.js';

// The ONNX submit path in app.js, as the recorder sees it. The engine was
// just exited, so nothing is loaded in Wllama. This starts a fresh attempt
// (clearing the last run's error class), then times the run. A failure is
// rethrown for the caller to record with fail(), so it is classified once.
export async function recordONNXAttempt<T>(recorder: OwnerRecorder,
  device: string, run: () => Promise<T>): Promise<T> {
  recorder.unloaded();
  recorder.backend({ selected: device });
  recorder.beginRequest();
  recorder.inferenceStarted();
  const result = await run();
  recorder.inferenceFinished();
  recorder.enter('ready');
  return result;
}
