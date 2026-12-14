// Producer adapter for the official Hugging Face Xet browser WASM module.
//
// Wraps the pinned upstream `hf_xet_wasm` build that sits next to this file
// (`hf_xet_wasm.js` + `hf_xet_wasm_bg.wasm`, see `xet-pin.json` for the exact
// upstream repo/revision/toolchain/hashes and `LICENSE.xet-core`).
//
// Contract:
//   openXetStream({ repo, revision, file }, signal)
//     -> Promise<ReadableStream<Uint8Array>>
//
// - `repo` is a Hub repo id "namespace/name"; `revision` is a branch, tag or
//   commit sha; `file` is the path inside the repo. Optional object fields:
//   `repoType` ("model" | "dataset" | "space", default "model"),
//   `hash` + `fileSize` (skip the paths-info lookup when both are known),
//   `maxChunkBytes` (default 1 MiB), `hubBase` (default
//   "https://huggingface.co"), `signal` (alternative to the 2nd argument).
//   Test seams (not needed in production): `fetchFn`, `wasmUrl`, `loadWasm`.
// - Anonymous read only: no Hub token is accepted, sent or logged. A fresh
//   Xet read token is fetched per call; the upstream wrapper cannot refresh
//   a token mid-stream, so a very long transfer outliving the token fails
//   with a sanitized `XET_DOWNLOAD_ERROR` and the caller should reopen.
// - Every enqueued chunk is <= maxChunkBytes and solely owns its backing
//   buffer once enqueued: whole upstream chunks are enqueued as-is only when
//   they already cover their (fresh, per-chunk) buffer exactly, otherwise a
//   bounded `.slice()` copy is enqueued. The producer never touches a chunk
//   after enqueueing it, so a consumer may transfer/detach its buffer.
//   A consumer must still not retain a chunk across reads expecting it to
//   stay valid if it detaches it.
// - No whole-file buffering and no hashing here: bytes flow chunk-by-chunk
//   from the WASM reconstruction stream to the consumer, which owns
//   integrity verification (incremental SHA-256) and storage (OPFS).
//   Peak producer memory is one upstream chunk plus at most one bounded
//   owned copy of a split piece.
// - Errors are sanitized: messages contain at most the caller-supplied
//   repo/revision/file and an HTTP status. Tokens, CAS URLs, signed URLs and
//   upstream error text are never included and original errors are not
//   attached as `cause`.
// - Abort: `signal` aborts token/metadata fetches promptly. During the
//   transfer, upstream `cancel()` is serialized after any pending `next()`
//   settles (the WASM wrapper forbids concurrent next/cancel), and the
//   stream errors with an `AbortError` DOMException.

export const XET_STREAM_DEFAULT_MAX_CHUNK_BYTES = 1024 * 1024;

export class XetStreamError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'XetStreamError';
    this.code = code;
  }
}

function xetError(code, message) {
  return new XetStreamError(code, message);
}

function abortError() {
  return new DOMException('The operation was aborted.', 'AbortError');
}

function throwIfAborted(signal) {
  if (signal?.aborted) throw abortError();
}

function isLoopback(hostname) {
  return hostname === 'localhost' || hostname === '127.0.0.1' || hostname === '::1';
}

function validateInput(input, signal) {
  if (input === null || typeof input !== 'object') {
    throw new TypeError('openXetStream requires { repo, revision, file }');
  }
  const { repo, revision, file } = input;
  if (typeof repo !== 'string' || !/^[^\s/]+\/[^\s/]+$/.test(repo)) {
    throw new TypeError('repo must be a Hub repo id of the form "namespace/name"');
  }
  if (typeof revision !== 'string' || revision.length === 0 || revision.startsWith('/') || revision.includes('\\')) {
    throw new TypeError('revision must be a non-empty branch, tag or commit');
  }
  if (typeof file !== 'string' || file.length === 0 || file.startsWith('/') || file.includes('\\') || file.split('/').includes('..')) {
    throw new TypeError('file must be a non-empty relative path inside the repo');
  }
  let repoType = input.repoType ?? 'model';
  if (repoType === 'models') repoType = 'model';
  else if (repoType === 'datasets') repoType = 'dataset';
  else if (repoType === 'spaces') repoType = 'space';
  if (!['model', 'dataset', 'space'].includes(repoType)) {
    throw new TypeError('repoType must be "model", "dataset" or "space"');
  }
  const maxChunkBytes = input.maxChunkBytes ?? XET_STREAM_DEFAULT_MAX_CHUNK_BYTES;
  if (!Number.isSafeInteger(maxChunkBytes) || maxChunkBytes < 1) {
    throw new TypeError('maxChunkBytes must be a positive integer');
  }
  const hasHash = input.hash !== undefined && input.hash !== null;
  const hasSize = input.fileSize !== undefined && input.fileSize !== null;
  if (hasHash !== hasSize) {
    throw new TypeError('hash and fileSize must be provided together, or neither');
  }
  let hash = null;
  let fileSize = null;
  if (hasHash) {
    if (typeof input.hash !== 'string' || !/^[0-9a-f]{64}$/i.test(input.hash)) {
      throw new TypeError('hash must be the 64-char hex Xet file hash');
    }
    if (!Number.isSafeInteger(input.fileSize) || input.fileSize < 0) {
      throw new TypeError('fileSize must be a non-negative integer');
    }
    hash = input.hash;
    fileSize = input.fileSize;
  }
  let hubBase = input.hubBase ?? 'https://huggingface.co';
  if (typeof hubBase !== 'string' || hubBase.length === 0) {
    throw new TypeError('hubBase must be an https URL');
  }
  hubBase = hubBase.replace(/\/+$/, '');
  let hubUrl;
  try { hubUrl = new URL(hubBase); } catch { throw new TypeError('hubBase must be an https URL'); }
  if (hubUrl.protocol !== 'https:' && !(hubUrl.protocol === 'http:' && isLoopback(hubUrl.hostname))) {
    throw new TypeError('hubBase must be an https URL');
  }
  throwIfAborted(signal);
  const [namespace, name] = repo.split('/');
  const repoPath = `${encodeURIComponent(namespace)}/${encodeURIComponent(name)}`;
  const revisionPath = revision.split('/').map(encodeURIComponent).join('/');
  return { repoType, repoPath, revisionPath, file, maxChunkBytes, hash, fileSize, hubBase, namespace, name, revision };
}

async function fetchJson(fetchFn, url, init, signal, httpCode, shapeCode, shapeMessage) {
  let response;
  try {
    response = await fetchFn(url, { ...init, signal });
  } catch {
    throwIfAborted(signal);
    throw xetError(httpCode, 'network request failed');
  }
  if (!response.ok) {
    throw xetError(httpCode, `request failed with HTTP ${response.status}`);
  }
  let json;
  try {
    json = await response.json();
  } catch {
    throw xetError(shapeCode, shapeMessage);
  }
  return json;
}

async function resolveFileInfo(input, v, fetchFn, signal) {
  if (v.hash !== null) return { hash: v.hash, fileSize: v.fileSize };
  const url = `${v.hubBase}/api/${v.repoType}s/${v.repoPath}/paths-info/${v.revisionPath}`;
  const arr = await fetchJson(fetchFn, url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ paths: [v.file], expand: false }),
  }, signal, 'XET_METADATA_ERROR', 'XET_METADATA_ERROR', 'paths-info response was not valid JSON');
  if (!Array.isArray(arr)) {
    throw xetError('XET_METADATA_ERROR', 'paths-info response had an unexpected shape');
  }
  const entry = arr.find((e) => e?.path === v.file);
  if (!entry?.xetHash) {
    throw xetError('XET_NOT_XET_BACKED', `file is not Xet-backed: ${input.repo}@${v.revision}:${v.file}`);
  }
  if (typeof entry.xetHash !== 'string' || !/^[0-9a-f]{64}$/i.test(entry.xetHash)
    || !Number.isSafeInteger(entry.size) || entry.size < 0) {
    throw xetError('XET_METADATA_ERROR', 'paths-info response had an unexpected shape');
  }
  return { hash: entry.xetHash, fileSize: entry.size };
}

async function fetchReadToken(v, fetchFn, signal) {
  const url = `${v.hubBase}/api/${v.repoType}s/${v.repoPath}/xet-read-token/${v.revisionPath}`;
  const json = await fetchJson(fetchFn, url, { method: 'GET' }, signal,
    'XET_TOKEN_ERROR', 'XET_TOKEN_ERROR', 'xet-read-token response was not valid JSON');
  const { accessToken, exp, casUrl } = json ?? {};
  if (typeof accessToken !== 'string' || accessToken.length === 0
    || typeof casUrl !== 'string' || casUrl.length === 0
    || !Number.isFinite(exp) || exp <= 0) {
    throw xetError('XET_TOKEN_ERROR', 'xet-read-token response had an unexpected shape');
  }
  let cas;
  try { cas = new URL(casUrl); } catch {
    throw xetError('XET_TOKEN_ERROR', 'xet-read-token response had an unexpected shape');
  }
  if (cas.protocol !== 'https:' && !(cas.protocol === 'http:' && isLoopback(cas.hostname))) {
    throw xetError('XET_TOKEN_ERROR', 'xet-read-token response had an unexpected shape');
  }
  if (exp * 1000 <= Date.now()) {
    throw xetError('XET_TOKEN_ERROR', 'xet read token is already expired');
  }
  return { accessToken, casUrl, exp };
}

let defaultWasmPromise = null;

async function loadWasm(input) {
  if (typeof input.loadWasm === 'function') {
    const mod = await input.loadWasm();
    if (typeof mod?.default === 'function' && typeof mod?.XetSession === 'function') return mod;
    throw xetError('XET_INIT_ERROR', 'failed to initialise the Xet WASM module');
  }
  if (input.wasmUrl !== undefined && input.wasmUrl !== null) {
    const mod = await import(input.wasmUrl);
    await mod.default();
    return mod;
  }
  if (!defaultWasmPromise) {
    defaultWasmPromise = (async () => {
      const mod = await import(new URL('./hf_xet_wasm.js', import.meta.url));
      await mod.default();
      return mod;
    })().catch(() => {
      defaultWasmPromise = null;
      throw xetError('XET_INIT_ERROR', 'failed to initialise the Xet WASM module');
    });
  }
  return defaultWasmPromise;
}

export async function openXetStream(input, signalArg) {
  const signal = signalArg ?? input?.signal ?? null;
  const v = validateInput(input, signal);
  const fetchFn = input.fetchFn ?? ((url, init) => globalThis.fetch(url, init));

  const { hash, fileSize } = await resolveFileInfo(input, v, fetchFn, signal);
  throwIfAborted(signal);
  const { accessToken, casUrl, exp } = await fetchReadToken(v, fetchFn, signal);
  throwIfAborted(signal);

  let mod;
  try {
    mod = await loadWasm(input);
  } catch (e) {
    if (e instanceof XetStreamError) throw e;
    throwIfAborted(signal);
    throw xetError('XET_INIT_ERROR', 'failed to initialise the Xet WASM module');
  }
  throwIfAborted(signal);

  let upstream;
  try {
    const session = new mod.XetSession();
    const group = await session.newDownloadStreamGroup(casUrl, accessToken, exp);
    upstream = await group.downloadStream({ hash, file_size: fileSize });
  } catch {
    throwIfAborted(signal);
    throw xetError('XET_DOWNLOAD_ERROR', 'failed to start the Xet download');
  }
  if (upstream === null || typeof upstream !== 'object'
    || typeof upstream.next !== 'function' || typeof upstream.cancel !== 'function') {
    throw xetError('XET_DOWNLOAD_ERROR', 'failed to start the Xet download');
  }

  const state = {
    buf: null,
    bufOffset: 0,
    total: 0,
    upstreamDone: false,
    cancelled: false,
    pending: null,
    upstreamCancelled: false,
    upstreamFreed: false,
  };

  function freeUpstream() {
    if (state.upstreamFreed) return;
    state.upstreamFreed = true;
    try { upstream.free?.(); } catch { /* already released */ }
  }
  function cancelUpstream() {
    if (state.upstreamCancelled) return;
    state.upstreamCancelled = true;
    try { upstream.cancel(); } catch { /* best effort */ }
  }
  function disposeUpstream() {
    if (state.pending) {
      // cancel() must wait until the pending next() settles (WASM borrow).
      state.pending.then(() => { cancelUpstream(); freeUpstream(); }, () => { cancelUpstream(); freeUpstream(); });
    } else {
      cancelUpstream();
      freeUpstream();
    }
  }
  function onAbort() {
    disposeUpstream();
  }
  signal?.addEventListener('abort', onAbort, { once: true });
  function removeAbortListener() {
    signal?.removeEventListener('abort', onAbort);
  }

  async function nextUpstreamChunk() {
    const pending = upstream.next();
    state.pending = pending;
    try {
      return await pending;
    } finally {
      if (state.pending === pending) state.pending = null;
    }
  }

  return new ReadableStream({
    async pull(controller) {
      if (state.cancelled) return;
      try {
        if (signal?.aborted) {
          removeAbortListener();
          disposeUpstream();
          controller.error(abortError());
          return;
        }
        while (state.buf === null || state.bufOffset >= state.buf.byteLength) {
          if (state.upstreamDone) {
            removeAbortListener();
            freeUpstream();
            if (state.total !== fileSize) {
              controller.error(xetError('XET_SIZE_MISMATCH',
                `downloaded ${state.total} bytes, expected ${fileSize}`));
            } else {
              controller.close();
            }
            return;
          }
          let chunk = await nextUpstreamChunk();
          if (state.cancelled) return;
          if (signal?.aborted) {
            removeAbortListener();
            disposeUpstream();
            controller.error(abortError());
            return;
          }
          if (chunk === undefined) {
            state.upstreamDone = true;
            continue;
          }
          if (!(chunk instanceof Uint8Array)) {
            if (ArrayBuffer.isView(chunk)) {
              chunk = new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
            } else {
              throw xetError('XET_DOWNLOAD_ERROR', 'Xet download failed');
            }
          }
          if (chunk.byteLength === 0) continue;
          state.buf = chunk;
          state.bufOffset = 0;
        }
        const buf = state.buf;
        const remaining = buf.byteLength - state.bufOffset;
        const n = Math.min(remaining, v.maxChunkBytes);
        let out;
        if (state.bufOffset === 0 && n === buf.byteLength
          && buf.byteOffset === 0 && buf.buffer.byteLength === buf.byteLength) {
          // Fresh owned upstream chunk covering its whole buffer: hand it
          // over as-is and never touch it again (consumer may detach it).
          out = buf;
          state.buf = null;
          state.bufOffset = 0;
        } else if (state.bufOffset === 0 && n === buf.byteLength) {
          out = buf.slice();
          state.buf = null;
          state.bufOffset = 0;
        } else {
          out = buf.slice(state.bufOffset, state.bufOffset + n);
          state.bufOffset += n;
          if (state.bufOffset >= buf.byteLength) {
            state.buf = null;
            state.bufOffset = 0;
          }
          if (state.cancelled) return;
        }
        state.total += out.byteLength;
        if (state.total > fileSize) {
          removeAbortListener();
          disposeUpstream();
          controller.error(xetError('XET_SIZE_MISMATCH',
            `downloaded more than the expected ${fileSize} bytes`));
          return;
        }
        controller.enqueue(out);
      } catch {
        removeAbortListener();
        disposeUpstream();
        if (state.cancelled) return;
        try {
          controller.error(signal?.aborted
            ? abortError()
            : xetError('XET_DOWNLOAD_ERROR', 'Xet download failed'));
        } catch { /* stream already closed/cancelled */ }
      }
    },
    cancel() {
      state.cancelled = true;
      removeAbortListener();
      disposeUpstream();
    },
  }, new CountQueuingStrategy({ highWaterMark: 1 }));
}
