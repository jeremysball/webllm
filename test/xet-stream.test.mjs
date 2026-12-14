import { test } from 'node:test';
import assert from 'node:assert/strict';
import { openXetStream } from '../public/xet/xet-stream.js';

const HASH = 'a'.repeat(64);
const BASE = { repo: 'owner/name', revision: 'abc123', file: 'model.gguf' };

function fakeFetch({ size = 11, hash = HASH, tokenExp = null } = {}) {
  const calls = [];
  const fetchFn = async (url, init) => {
    calls.push({ url: String(url), init });
    if (String(url).includes('/paths-info/')) {
      return { ok: true, status: 200, json: async () => [{ path: 'model.gguf', xetHash: hash, size }] };
    }
    if (String(url).includes('/xet-read-token/')) {
      return {
        ok: true, status: 200,
        json: async () => ({
          accessToken: 'SECRET_TOKEN_VALUE',
          casUrl: 'https://cas.invalid/?sig=SECRET_SIG',
          exp: tokenExp ?? Math.floor(Date.now() / 1000) + 600,
        }),
      };
    }
    throw new Error(`unexpected url ${url}`);
  };
  return { calls, fetchFn };
}

class FakeStream {
  constructor(chunks, { delays = [] } = {}) {
    this.chunks = chunks;
    this.delays = delays;
    this.index = 0;
    this.pending = false;
    this.cancelCalls = 0;
    this.cancelWhilePending = false;
    this.error = null;
  }
  next() {
    if (this.pending) throw new Error('recursive use detected');
    this.pending = true;
    const delay = this.delays[this.index] ?? 0;
    return new Promise((resolve, reject) => {
      setTimeout(() => {
        this.pending = false;
        if (this.error) reject(this.error);
        else resolve(this.index < this.chunks.length ? this.chunks[this.index++] : undefined);
      }, delay);
    });
  }
  cancel() {
    this.cancelCalls += 1;
    if (this.pending) this.cancelWhilePending = true;
  }
  free() { this.freed = true; }
}

function fakeLoadWasm(stream, captured = {}) {
  class FakeSession {
    async newDownloadStreamGroup(endpoint, token, exp) {
      captured.groupArgs = { endpoint, token, exp };
      return {
        async downloadStream(info) {
          captured.info = info;
          return stream;
        },
      };
    }
  }
  return async () => ({ default: async () => {}, XetSession: FakeSession });
}

async function readAll(stream) {
  const reader = stream.getReader();
  const chunks = [];
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    chunks.push(value);
  }
  return chunks;
}

test('bounded owned chunks from pinned repo/revision/file, no whole-file buffering', async () => {
  const data = Uint8Array.from({ length: 11 }, (_, i) => i + 1);
  // Second upstream chunk is a subview of a larger buffer (must be copied).
  const padded = Uint8Array.from([9, 9, ...data.subarray(5), 9, 9]);
  const chunks = [data.subarray(0, 5).slice(), padded.subarray(2, 8)];
  const stream = new FakeStream(chunks);
  const captured = {};
  const { calls, fetchFn } = fakeFetch({ size: 11 });
  const readable = await openXetStream(
    { ...BASE, maxChunkBytes: 4, fetchFn, loadWasm: fakeLoadWasm(stream, captured) },
    new AbortController().signal,
  );
  assert.deepEqual(captured.info, { hash: HASH, file_size: 11 });
  assert.ok(calls.some((c) => c.url.includes('/paths-info/abc123')));
  assert.ok(calls.some((c) => c.url.includes('/xet-read-token/abc123')));
  const out = await readAll(readable);
  for (const chunk of out) {
    assert.ok(chunk instanceof Uint8Array);
    assert.ok(chunk.byteLength <= 4);
    assert.equal(chunk.byteOffset, 0);
    assert.equal(chunk.buffer.byteLength, chunk.byteLength, 'chunk must solely own its buffer');
  }
  assert.deepEqual([...out.flatMap((c) => [...c])], [...data]);
});

test('upstream errors are sanitized (no token, CAS URL or signed URL)', async () => {
  const stream = new FakeStream([]);
  stream.next = () => Promise.reject(new Error('GET https://cas.invalid/x?sig=SUPERSECRET failed for SECRET_TOKEN_VALUE'));
  const { fetchFn } = fakeFetch({ size: 3 });
  const readable = await openXetStream({ ...BASE, fetchFn, loadWasm: fakeLoadWasm(stream) });
  await assert.rejects(readAll(readable), (e) => {
    assert.equal(e.code, 'XET_DOWNLOAD_ERROR');
    assert.ok(!String(e.message).includes('SECRET'));
    assert.ok(!String(e.message).includes('http'));
    return true;
  });
});

test('abort during a pending next() cancels only after it settles', async () => {
  const { fetchFn } = fakeFetch({ size: 4 });
  const ac = new AbortController();
  const stream = new FakeStream([Uint8Array.of(1, 2), Uint8Array.of(3, 4)], { delays: [0, 80] });
  const readable = await openXetStream({ ...BASE, fetchFn, loadWasm: fakeLoadWasm(stream) }, ac.signal);
  const reader = readable.getReader();
  const first = await reader.read();
  assert.equal(first.done, false);
  const second = reader.read();
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(stream.pending, true);
  ac.abort();
  await assert.rejects(second, (e) => e.name === 'AbortError');
  assert.equal(stream.cancelWhilePending, false);
  assert.ok(stream.cancelCalls >= 1);
});

test('byte-count mismatch rejects instead of closing cleanly', async () => {
  const stream = new FakeStream([Uint8Array.of(1, 2, 3, 4, 5, 6)]);
  const { fetchFn } = fakeFetch({ size: 4 });
  const readable = await openXetStream({ ...BASE, fetchFn, loadWasm: fakeLoadWasm(stream) });
  await assert.rejects(readAll(readable), (e) => e.code === 'XET_SIZE_MISMATCH');
});

test('non-Xet-backed file and bad args fail before any WASM download', async () => {
  const { fetchFn } = fakeFetch({ hash: null });
  await assert.rejects(
    openXetStream({ ...BASE, fetchFn, loadWasm: fakeLoadWasm(new FakeStream([])) }),
    (e) => e.code === 'XET_NOT_XET_BACKED',
  );
  await assert.rejects(openXetStream({ repo: 'noslash', revision: 'r', file: 'f' }),
    (e) => e instanceof TypeError);
  const ac = new AbortController();
  ac.abort();
  let fetched = false;
  await assert.rejects(
    openXetStream({ ...BASE, fetchFn: async () => { fetched = true; } }, ac.signal),
    (e) => e.name === 'AbortError',
  );
  assert.equal(fetched, false);
});
