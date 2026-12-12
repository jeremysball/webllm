import type { ModelManager } from '@wllama/wllama';
import type { PreparationRun } from './model-preparation.js';

export async function prepareGGUF(
  manager: Pick<ModelManager, 'getModels' | 'downloadModel'>,
  url: string, signal: AbortSignal, run: PreparationRun,
): Promise<void> {
  // The same cache lookup as getModelOrDownload, made explicit because its
  // progress callback alone cannot distinguish a hit from a full download.
  const models = await manager.getModels();
  signal.throwIfAborted();
  const found = models.find(model => model.url === url &&
    model.mmprojUrl === undefined && model.draftUrl === undefined &&
    model.loraUrls.length === 0);
  // A same-URL entry that no longer validates (interrupted download,
  // cleared partial file) must not be trusted as a cache hit: fall
  // through to downloadModel, which replaces only this URL's files.
  const validity: string | undefined = found?.validate();
  const cached = validity === 'valid' ? found : undefined;
  if (cached) run.from('Browser cache · Wllama checked file sizes');
  else {
    run.phase('Downloading and saving GGUF files');
    run.from('Network source contacted · saved bytes may be resumed');
  }
  const model = cached ?? await manager.downloadModel({ url }, {
    signal, retries: 2,
    progressCallback: ({ loaded, total }) => {
      const expected = Number.isSafeInteger(total) && total > 0 &&
        total >= loaded ? total : undefined;
      run.measure('Download progress (may include resumed bytes)',
        loaded, 'bytes', expected);
      run.progress(loaded, expected);
    },
  });
  signal.throwIfAborted();
  if (!cached) {
    run.phase('Checking saved GGUF file sizes');
    const validity: string = model.validate();
    if (validity !== 'valid') {
      throw new Error('The saved GGUF files are incomplete. ' +
        'Retry preparation.');
    }
  }
  run.measure('Files size-checked', model.files.length, 'files');
  run.measure('Bytes size-checked', model.size, 'bytes');
}
