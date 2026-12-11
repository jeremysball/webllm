import layout from '../onnx-export/k2-horizon-0.9b-int4/layout.json' with { type: 'json' };
import { createPackJob } from './onnx-pack-kernel.js';
import { downloadFiles } from './downloads.js';
import { packedManifest, publicPackedSource } from './onnx-packed-source.js';
import { onnxCacheKey, openONNXAsset, stageONNXFiles } from './onnx-source.js';

export { layout };
const projections = Object.entries(layout?.weights ?? {}).map(([path, [rows, cols, hash]]) =>
  ({ path: path + '.q4', original: path, rows, cols, hash, bytes: rows * cols * 18 / 32 }));

// Keep the existing cooperative path for contexts without a dedicated worker.
export async function packQ4(bytes, signal) {
  const job = createPackJob(bytes);
  do {
    await new Promise(resolve => setTimeout(resolve, 0));
    signal.throwIfAborted();
  } while (job.step());
  return job.result;
}

// One dedicated worker per preparation, reused for sequential weight tensors.
// Transferring complete buffers avoids copying large checkpoint input/output.
export function createQ4Packer() {
  let worker;
  let pending;
  let closed = false;
  function close(reason = new DOMException('INT4 packing stopped.', 'AbortError')) {
    closed = true;
    worker?.terminate();
    worker = undefined;
    pending?.reject(reason);
  }
  return {
    close,
    async pack(bytes, signal) {
      signal.throwIfAborted();
      if (closed || pending) throw new Error('INT4 packer is not available.');
      if (!worker) {
        try {
          if (typeof Worker === 'function' && typeof __INT4_PACK_WORKER_URL__ !== 'undefined') {
            worker = new Worker(new URL(__INT4_PACK_WORKER_URL__, document.baseURI), { type: 'module' });
            worker.onmessage = ({ data }) => {
              if (data?.error) pending?.reject(new Error(data.error));
              else if (data?.packed instanceof Uint8Array) pending?.resolve(data.packed);
              else close(new Error('INT4 worker returned an invalid result.'));
            };
            worker.onerror = event => {
              event.preventDefault();
              close(new Error('INT4 worker failed to load or convert the checkpoint.'));
            };
            worker.onmessageerror = () => close(new Error('INT4 worker returned unreadable data.'));
          }
        } catch {
          worker?.terminate();
          worker = undefined;
        }
        if (!worker) return packQ4(bytes, signal);
      }
      const transferable = bytes.buffer instanceof ArrayBuffer && bytes.byteOffset === 0 &&
        bytes.byteLength === bytes.buffer.byteLength ? bytes : Uint8Array.from(bytes);
      return new Promise((resolve, reject) => {
        const abort = () => close(signal.reason);
        function settled(notify, result) {
          signal.removeEventListener('abort', abort);
          pending = undefined;
          notify(result);
        }
        pending = { resolve: data => settled(resolve, data), reject: error => settled(reject, error) };
        signal.addEventListener('abort', abort, { once: true });
        try { worker.postMessage(transferable, [transferable.buffer]); }
        catch (error) { close(error); }
      });
    },
  };
}

const commonFilesForInt4 = fp16Files => fp16Files.filter(f => f.path !== 'model.onnx' && !Object.hasOwn(layout.weights, f.path));
const projectionKey = (id, file) => onnxCacheKey(id + '/q4-32/' + file.hash, file);

// Use only a complete already-prepared set. A public legacy model must also
// work offline; never check the server manifest or mix common namespaces.
export async function cachedInt4(source, fp16Files, signal) {
  const cache = await caches.open('k2-onnx-export-v1');
  const keys = new Map();
  for (const file of projections) {
    signal.throwIfAborted();
    const key = projectionKey(source.id, file);
    if (!(await cache.match(key))) return;
    keys.set(file.path, key);
  }
  const common = commonFilesForInt4(fp16Files);
  const namespaces = source.id === 'public' ? ['public/' + packedManifest.version, 'public'] : [source.id];
  for (const id of namespaces) {
    const found = new Map();
    for (const file of common) {
      signal.throwIfAborted();
      const key = onnxCacheKey(id, file);
      if (!(await cache.match(key))) break;
      found.set(file.path, key);
    }
    if (found.size === common.length) {
      for (const [path, key] of found) keys.set(path, key);
      return path => keys.has(path) ? cache.match(keys.get(path)) : undefined;
    }
  }
}

export async function stageInt4(source, fp16Files, status, progress, signal) {
  if (!layout) throw new Error('Supply the local INT4 layout before building.');
  const common = commonFilesForInt4(fp16Files);
  const commonSize = common.reduce((sum, f) => sum + f.bytes, 0);
  const total = commonSize + projections.reduce((sum, f) => sum + f.bytes, 0);
  const prepared = await cachedInt4(source, fp16Files, signal);
  if (prepared) {
    progress({loaded:total,total,action:'Using saved INT4 model'});
    return prepared;
  }
  const prepacked = await publicPackedSource(source, signal);
  const action = prepacked?.label;
  const cache = await caches.open('k2-onnx-export-v1');
  const key = f => projectionKey(source.id, f);
  const missing = [];
  let saved = 0;
  for (const file of projections) {
    signal.throwIfAborted();
    if (await cache.match(key(file))) saved += file.bytes;
    else missing.push(file);
  }
  const readCommon = await stageONNXFiles(prepacked ?? source, common, e => progress({ loaded: saved + e.loaded, total, action }), signal);
  saved += commonSize;
  const packer = createQ4Packer();
  try {
    for (const file of missing) {
      signal.throwIfAborted();
      const raw = { path: file.original, bytes: file.rows * file.cols * 2 };
      status(prepacked ? 'Downloading prepacked INT4 model…' : 'Preparing INT4 · ' + file.original);
      // Prefer a cached FP16 tensor or a local INT4 export. A fresh public install
      // converts one checkpoint tensor at a time, without persisting the raw copy.
      const local = source.local?.get(file.path);
      const cached = local || prepacked ? undefined : await cache.match(onnxCacheKey(source.id, raw));
      let direct = prepacked ? await prepacked.open(file.path, signal) : local && new Response(await local.arrayBuffer());
      if (!direct && !cached && source.base) {
        const response = await fetch(new URL(file.path, source.base), { signal, credentials: 'omit' });
        if (response.ok) direct = response;
        else {
          await response.body?.cancel();
          if (response.status !== 404) throw new Error(file.path + ' returned HTTP ' + response.status);
        }
      }
      const input = direct ? file : raw;
      const parts = await downloadFiles(null, [input], ({ loaded }) =>
        progress({ loaded: saved + Math.floor(file.bytes * loaded / input.bytes), total, action }), signal, {
        open: (path, fileSignal) => direct || cached || openONNXAsset(source, path, fileSignal),
        idleTimeout: source.local ? undefined : 20_000,
      });
      const packed = direct ? parts.get(input.path) : await packer.pack(parts.get(input.path), signal);
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', packed));
      const hash = Array.from(digest, b => b.toString(16).padStart(2, '0')).join('');
      if (hash !== file.hash) throw new Error('INT4 integrity check failed for ' + file.original);
      signal.throwIfAborted();
      await cache.put(key(file), new Response(packed));
      saved += file.bytes;
      progress({ loaded: saved, total, action });
    }
  } finally { packer.close(); }
  const files = new Map(projections.map(f => [f.path, f]));
  return path => files.has(path) ? cache.match(key(files.get(path))) : readCommon(path);
}
