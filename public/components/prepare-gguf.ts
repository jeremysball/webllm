import type { Model, ModelManager } from '@wllama/wllama';
import type { PreparationRun } from './model-preparation.js';
import type { OwnerRecorder } from './runtime-diagnostics.js';

export class GGUFCatalogSizeMismatch extends Error {
  constructor(expected: number, actual: number, files: readonly string[]) {
    const entries = files.flatMap(name => [name, `__metadata__${name}`]);
    super('Saved GGUF size does not match the model catalog: ' +
      `expected ${String(expected)} bytes, found ${String(actual)}. ` +
      'Choose another model or update the app. To re-download this model, ' +
      'use browser developer tools to open this site’s Origin Private File ' +
      `System and remove only these entries in the cache folder: ` +
      `${entries.join(', ')}. Prepare again; if the mismatch remains, ` +
      'report the catalog size. Do not clear all site data.');
    this.name = 'GGUFCatalogSizeMismatch';
  }
}

// A failure is recorded and rethrown. Nothing here removes or clears another
// model, chats or project files: the manager is limited to the two calls
// below. Wllama's own download may still drop, overwrite or truncate the
// partial or size-mismatched file for the same URL while it retries or
// resumes (cache-manager.ts in wllama 4.0.0). That file belongs to the
// download in progress, not to an existing valid model.
export async function prepareGGUF(
  manager: Pick<ModelManager, 'getModels' | 'downloadModel'>,
  url: string, signal: AbortSignal, run: PreparationRun,
  recorder?: OwnerRecorder,
  { engineLoaded = false, expectedBytes }: {
    engineLoaded?: boolean; expectedBytes?: number;
  } = {},
): Promise<void> {
  recorder?.startPreparation({ engineLoaded });
  try {
    await acquire(manager, url, signal, run, recorder, expectedBytes);
  } catch (error) {
    recorder?.fail(error);
    throw error;
  }
}

async function acquire(
  manager: Pick<ModelManager, 'getModels' | 'downloadModel'>,
  url: string, signal: AbortSignal, run: PreparationRun,
  recorder: OwnerRecorder | undefined, expectedBytes: number | undefined,
): Promise<void> {
  const cached = await findPreparedGGUF(manager, url, signal);
  if (cached) {
    recorder?.event('cache-hit');
    run.from('Browser cache · Wllama checked file sizes');
  } else {
    recorder?.event('cache-miss');
    recorder?.enter('downloading');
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
      recorder?.progress(loaded, expected);
    },
  });
  signal.throwIfAborted();
  if (!cached) {
    recorder?.enter('verifying');
    run.phase('Checking saved GGUF file sizes');
  }
  const validity: string = cached ? 'valid' : model.validate();
  // Completed files are reusable even when Wllama rejects a total under 16
  // bytes. A larger invalid model may be missing shards and can be retried.
  if (expectedBytes !== undefined && model.size !== expectedBytes &&
    model.files.length > 0 && model.files.every(file =>
      file.metadata.originalURL && file.size === file.metadata.originalSize) &&
    (model.size < 16 || validity === 'valid')) {
    throw new GGUFCatalogSizeMismatch(expectedBytes, model.size,
      model.files.map(file => file.name));
  }
  if (validity !== 'valid') {
    throw new Error('The saved GGUF files are incomplete. ' +
      'Retry preparation.');
  }
  run.measure('Files size-checked', model.files.length, 'files');
  run.measure('Bytes size-checked', model.size, 'bytes');
}

type Saved = Pick<ModelManager, 'getModels'>;

// The same cache lookup as getModelOrDownload, made explicit because that
// call reports a hit through its progress callback as a finished download
// (loaded === total), which a progress listener cannot tell from a real one.
export async function findPreparedGGUF(
  manager: Saved, url: string, signal: AbortSignal,
): Promise<Model | undefined> {
  signal.throwIfAborted();
  const models = await manager.getModels();
  signal.throwIfAborted();
  return models.find(model => model.url === url &&
    model.mmprojUrl === undefined && model.draftUrl === undefined &&
    model.loraUrls.length === 0);
}

export interface GGUFSource {
  readonly url: string;
  readonly bytes: number;
}

// Chat's cache-or-download step. A saved model records a cache hit and never
// reaches the download phases; the caller marks it cached. A saved entry
// whose size misses the catalog is removed (only that model's files)
// before downloading, because wllama returns valid same-URL entries
// unfetched and loadModel would otherwise fail on every retry.
export async function cacheGGUF(
  manager: Pick<ModelManager, 'getModels' | 'downloadModel'>,
  source: GGUFSource, signal: AbortSignal, recorder: OwnerRecorder | undefined,
  onProgress: (update: { loaded: number; total: number }) => void,
): Promise<Model> {
  const saved = await findPreparedGGUF(manager, source.url, signal);
  if (saved) {
    const validity: string = saved.validate();
    if (saved.size === source.bytes && validity === 'valid') {
      recorder?.event('cache-hit');
      return saved;
    }
    await saved.remove();
    signal.throwIfAborted();
  } else {
    recorder?.event('cache-miss');
  }
  recorder?.enter('downloading');
  const fresh = await manager.downloadModel({ url: source.url }, {
    signal, retries: 2,
    progressCallback: ({ loaded }) => {
      recorder?.progress(loaded, source.bytes);
      onProgress({ loaded, total: source.bytes });
    },
  });
  if (fresh.size !== source.bytes) {
    throw new GGUFCatalogSizeMismatch(source.bytes, fresh.size,
      fresh.files.map(file => file.name));
  }
  const freshValidity: string = fresh.validate();
  if (freshValidity !== 'valid') {
    throw new Error('GGUF files are incomplete after download. ' +
      'Retry preparation.');
  }
  return fresh;
}

export interface GGUFNamedSource extends GGUFSource {
  readonly name: string;
}

// App-facing wrapper with the loaded-bytes progress shape app.js usage
// already has; recording is optional for callers without diagnostics.
export async function acquireGGUF(
  manager: Pick<ModelManager,
    'getModels' | 'downloadModel' | 'getModelOrDownload'>,
  source: GGUFNamedSource, signal: AbortSignal,
  onProgress: (loaded: number) => void,
): Promise<Model> {
  return cacheGGUF(manager, source, signal, undefined, ({ loaded }) => {
    onProgress(loaded);
  });
}

// A read-only look at what browser storage already holds, so diagnostics can
// say what is saved before anything was prepared this session. It lists only:
// no download, no removal, no worker. A failed read is rethrown, and the
// recorder keeps its saved-model state unchecked rather than guessed.
export async function readSavedGGUF(
  manager: Pick<ModelManager, 'getModels'>,
  entries: readonly { readonly url: string; readonly name: string }[],
  recorder: OwnerRecorder,
): Promise<string[]> {
  const models = await manager.getModels();
  const names = entries.filter(({ url }) => models.some(model =>
    model.url === url && model.mmprojUrl === undefined &&
    model.draftUrl === undefined && model.loraUrls.length === 0))
    .map(({ name }) => name);
  recorder.noteSaved(names);
  return names;
}
