import { inputCheckpoint } from './ui-checkpoint.js';

export async function fetchAsset(base, path, signal) {
  const url = new URL(path, base);
  for (const delay of [250, 1000, 0]) {
    const response = await fetch(url, { signal, credentials: 'omit' });
    if (response.ok) return response;
    await response.body?.cancel();
    if (!delay || ![502, 503, 504].includes(response.status)) {
      throw new Error(path + ' returned HTTP ' + response.status);
    }
    await new Promise((resolve) => setTimeout(resolve, delay));
  }
}

// The manifests describe decoded bytes, independent of HTTP compression or cache hits.
export async function downloadFiles(base, files, onProgress, signal, {
  open = (path, fileSignal) => fetchAsset(base, path, fileSignal), store, idleTimeout, onSaved,
} = {}) {
  const controller = new AbortController();
  const abort = () => controller.abort(signal.reason);
  signal?.throwIfAborted();
  signal?.addEventListener('abort', abort, { once: true });
  const total = files.reduce((sum, file) => sum + file.bytes, 0);
  const downloads = new Map();
  let loaded = 0;
  let next = 0;
  let lastUpdate = 0;
  async function download(file) {
    const { path, bytes } = file;
    const idle = idleTimeout && new AbortController();
    const fileSignal = idle ? AbortSignal.any([controller.signal, idle.signal]) : controller.signal;
    let timer;
    let offset = 0;
    let sizeError;
    function refreshTimeout() {
      if (!idle) return;
      clearTimeout(timer);
      timer = setTimeout(() => idle.abort(new Error(`${path} stopped responding. Check the connection and retry; completed files are kept.`)), idleTimeout);
    }
    function count(chunk) {
      refreshTimeout();
      offset += chunk.byteLength;
      if (offset > bytes) throw sizeError = new Error(path + ' exceeds its expected size.');
      loaded += chunk.byteLength;
      const now = performance.now();
      if (loaded === total || now - lastUpdate >= 100) {
        lastUpdate = now;
        onProgress({ loaded, total });
      }
    }
    function finish() {
      clearTimeout(timer);
      if (offset !== bytes) throw sizeError = new Error(path + ' download ended early.');
    }
    refreshTimeout();
    try {
      const response = await open(path, fileSignal);
      if (!response.body) throw new Error(path + ' download returned no content.');
      if (store) {
        const body = response.body.pipeThrough(new TransformStream({
          transform(chunk, stream) {
            count(chunk);
            stream.enqueue(chunk);
          },
          flush: finish,
        }), { signal: fileSignal });
        await store(file, body);
        onSaved?.(file);
      } else {
        const reader = response.body.getReader();
        const data = new Uint8Array(bytes);
        const checkpoint = inputCheckpoint(fileSignal);
        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            count(value);
            data.set(value, offset - value.byteLength);
            await checkpoint();
          }
          finish();
        } finally { reader.releaseLock(); }
        downloads.set(path, data);
      }
    } catch (error) {
      if (fileSignal.aborted) throw fileSignal.reason;
      if (sizeError) throw sizeError; // Cache.put can mask the underlying stream error.
      if (error.name === 'QuotaExceededError') throw new Error(`Not enough browser storage for ${path}. Free some space, then retry.`);
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }
  async function consume() {
    while (next < files.length) {
      controller.signal.throwIfAborted();
      await download(files[next++]);
    }
  }
  const workers = [];
  try {
    onProgress({ loaded, total });
    for (let i = 0; i < Math.min(4, files.length); i++) workers.push(consume());
    await Promise.all(workers);
    return downloads;
  } catch (error) {
    controller.abort(error);
    await Promise.allSettled(workers);
    // Include the final partial read, even if it fell in the throttle window.
    if (onSaved) onProgress({ loaded, total });
    throw error;
  } finally {
    signal?.removeEventListener('abort', abort);
  }
}
