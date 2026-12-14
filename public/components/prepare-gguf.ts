import type { Model, ModelManager } from '@wllama/wllama';
import type { PreparationRun } from './model-preparation.js';
import type { OwnerRecorder } from './runtime-diagnostics.js';
import { saveXetGGUF, type GGUFDownload, type XetPin } from './xet-gguf.ts';

// Cross-tab guard for the cache lookup plus download sequence in this
// module. Two tabs preparing the same GGUF could otherwise both miss the
// cache and download into the same entries at once. The lock name is
// scoped by the model URL, which is also the key wllama matches saved
// models on, so different models still prepare in parallel across tabs
// while the same model is serialized. Entry ids are not available on
// these paths (prepareGGUF receives only the URL and cacheGGUF only url
// and bytes), and for cache purposes the URL identifies the model.
//
// Environments without navigator.locks (older browsers, insecure
// contexts, some test runners) run unlocked, exactly as before. The
// caller's signal goes to locks.request, so aborting while queued
// rejects promptly and the callback never runs. Browsers that ignore
// that option still stop at the throwIfAborted check in
// findPreparedGGUF before any download starts.
function ggufLockName(url: string): string {
  return `gguf-download:${url}`;
}

// The lock host is described structurally so a runtime navigator whose
// locks is absent, null or undefined (whatever the lib types promise)
// is handled typed, without a cast.
interface LockHost {
  readonly locks?: LockManager | null | undefined;
}

function requestableLocks(host: LockHost): LockManager | undefined {
  const locks = host.locks;
  if (!locks || typeof locks.request !== 'function') return undefined;
  return locks;
}

function withGGUFLock<T>(
  url: string, signal: AbortSignal, work: () => Promise<T>,
): Promise<T> {
  const locks = requestableLocks(navigator);
  if (!locks) return work();
  // A locks.request that rejects (for example an abort while queued)
  // propagates: falling back to unlocked work would race the holder.
  return locks.request(ggufLockName(url), { signal }, () => work());
}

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
  manager: DownloadManager,
  url: string, signal: AbortSignal, run: PreparationRun,
  recorder?: OwnerRecorder,
  { engineLoaded = false, expectedBytes, xet, preferXet, note }:
  GGUFDownload & {
    engineLoaded?: boolean; expectedBytes?: number; xet?: XetPin;
    note?: DiagnosticNote | undefined;
  } = {},
): Promise<void> {
  recorder?.startPreparation({ engineLoaded });
  try {
    await withGGUFLock(url, signal, () =>
      acquire(manager, url, signal, run, recorder, expectedBytes, xet,
        preferXet, note));
  } catch (error) {
    recorder?.fail(error);
    throw error;
  }
}

async function acquire(
  manager: DownloadManager,
  url: string, signal: AbortSignal, run: PreparationRun,
  recorder: OwnerRecorder | undefined,
  expectedBytes: number | undefined, xet: XetPin | undefined,
  preferXet: boolean | undefined, note: DiagnosticNote | undefined,
): Promise<void> {
  note?.('cache-check');
  const cached = await findPreparedGGUF(manager, url, signal);
  note?.(cached ? 'cache-hit' : 'cache-miss');
  if (cached) {
    recorder?.event('cache-hit');
    run.from('Browser cache · Wllama checked file sizes');
  } else {
    recorder?.event('cache-miss');
    recorder?.enter('downloading');
    note?.('download');
    run.phase('Downloading and saving GGUF files');
  }
  const source = { url, bytes: expectedBytes, xet };
  const model = cached ?? await downloadGGUF(manager, source, signal, {
      preferXet,
      onTransport: transport => {
        run.from(transport === 'xet' ? 'Trying native Hugging Face Xet'
          : transport === 'http-fallback' ? 'Using Hugging Face HTTP fallback'
          : 'Hugging Face HTTP · saved bytes may be resumed');
        if (transport === 'http-fallback') run.progress(0, expectedBytes);
      },
    }, ({ loaded, total }) => {
      const expected = Number.isSafeInteger(total) && total > 0 &&
        total >= loaded ? total : undefined;
      run.measure('Download progress (may include resumed bytes)',
        loaded, 'bytes', expected);
      run.progress(loaded, expected);
      recorder?.progress(loaded, expected);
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

type DiagnosticNote = (
  phase: 'cache-check' | 'cache-hit' | 'cache-miss' | 'download',
) => void;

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
  readonly xet?: XetPin | undefined;
}

type DownloadManager = Pick<ModelManager, 'getModels' | 'downloadModel'> &
  Partial<Pick<ModelManager, 'cacheManager'>>;

async function downloadGGUF(
  manager: DownloadManager,
  source: Omit<GGUFSource, 'bytes'> & { bytes?: number | undefined },
  signal: AbortSignal, options: GGUFDownload,
  onProgress: (update: { loaded: number; total: number }) => void,
): Promise<Model> {
  let transport: 'saved' | 'http' | 'http-fallback' = 'http';
  const { url, bytes, xet } = source;
  if (options.preferXet && xet && bytes !== undefined && manager.cacheManager) {
    transport = await saveXetGGUF(manager.cacheManager, url, bytes, xet,
      signal, value => { options.onTransport?.(value); },
      loaded => { onProgress({ loaded, total: bytes }); });
    if (transport === 'saved') {
      const model = await findPreparedGGUF(manager, url, signal);
      if (!model) throw new Error('Could not open the verified GGUF cache.');
      return model;
    }
  }
  signal.throwIfAborted();
  options.onTransport?.(transport);
  return manager.downloadModel({ url }, {
    signal, retries: 2, progressCallback: onProgress,
  });
}

// Chat's cache-or-download step. A saved model records a cache hit and never
// reaches the download phases; the caller marks it cached. A saved entry
// whose size misses the catalog is removed (only that model's files)
// before downloading, because wllama returns valid same-URL entries
// unfetched and loadModel would otherwise fail on every retry.
export async function cacheGGUF(
  manager: DownloadManager,
  source: GGUFSource, signal: AbortSignal, recorder: OwnerRecorder | undefined,
  onProgress: (update: { loaded: number; total: number }) => void,
  options: GGUFDownload & { note?: DiagnosticNote | undefined } = {},
): Promise<Model> {
  return withGGUFLock(source.url, signal, () =>
    cacheDownload(manager, source, signal, recorder, onProgress, options));
}

async function cacheDownload(
  manager: DownloadManager,
  source: GGUFSource, signal: AbortSignal, recorder: OwnerRecorder | undefined,
  onProgress: (update: { loaded: number; total: number }) => void,
  options: GGUFDownload & { note?: DiagnosticNote | undefined },
): Promise<Model> {
  const {note} = options;
  note?.('cache-check');
  const saved = await findPreparedGGUF(manager, source.url, signal);
  if (saved) {
    const validity: string = saved.validate();
    if (saved.size === source.bytes && validity === 'valid') {
      recorder?.event('cache-hit');
      note?.('cache-hit');
      return saved;
    }
    await saved.remove();
    signal.throwIfAborted();
  } else {
    recorder?.event('cache-miss');
  }
  recorder?.enter('downloading');
  note?.('cache-miss');
  note?.('download');
  const fresh = await downloadGGUF(manager, source, signal,
    saved ? { ...options, preferXet: false } : options, ({ loaded }) => {
      recorder?.progress(loaded, source.bytes);
      onProgress({ loaded, total: source.bytes });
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
  manager: DownloadManager,
  source: GGUFNamedSource, signal: AbortSignal,
  onProgress: (loaded: number) => void,
  options?: GGUFDownload & { note?: DiagnosticNote | undefined },
): Promise<Model> {
  return cacheGGUF(manager, source, signal, undefined,
    ({ loaded }) => { onProgress(loaded); }, options);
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
