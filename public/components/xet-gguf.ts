import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex } from '@noble/hashes/utils.js';
import type { ModelManager } from '@wllama/wllama';
import { loadXetModule } from './xet-module.js';

export interface XetPin {
  readonly repo: string;
  readonly revision: string;
  readonly file: string;
  readonly sha256: string;
}

export type GGUFTransport = 'xet' | 'http' | 'http-fallback';
export interface GGUFDownload {
  readonly preferXet?: boolean | undefined;
  readonly onTransport?: (transport: GGUFTransport) => void;
}

type Cache = Pick<ModelManager['cacheManager'], 'getNameFromURL' |
  'getSize' | 'write' | 'delete'>;

interface XetSDK {
  openXetStream: (
    pin: XetPin, signal: AbortSignal,
  ) => Promise<ReadableStream<Uint8Array>>;
}

function isXetSDK(sdk: unknown): sdk is XetSDK {
  return typeof sdk === 'object' && sdk !== null && 'openXetStream' in sdk &&
    typeof sdk.openXetStream === 'function';
}
export async function saveXetGGUF(
  cache: Cache, url: string, bytes: number, pin: XetPin, signal: AbortSignal,
  onTransport: (transport: GGUFTransport) => void,
  onProgress: (loaded: number) => void,
): Promise<'saved' | 'http' | 'http-fallback'> {
  const name = await cache.getNameFromURL(url);
  if (await cache.getSize(name) !== -1) return 'http';
  signal.throwIfAborted();
  onTransport('xet');
  const controller = new AbortController();
  const transferSignal = AbortSignal.any([controller.signal, signal]);
  let reader: ReadableStreamDefaultReader<Uint8Array>;
  try {
    const sdk = await loadXetModule();
    if (!isXetSDK(sdk)) return 'http-fallback';
    transferSignal.throwIfAborted();
    reader = (await sdk.openXetStream(pin, transferSignal)).getReader();
  } catch {
    signal.throwIfAborted();
    return 'http-fallback';
  }
  const cancelReader = () => { void reader.cancel().catch(() => {}); };
  transferSignal.addEventListener('abort', cancelReader, { once: true });
  if (transferSignal.aborted) cancelReader();
  let received = 0;
  let failure: Error | undefined;
  const hash = sha256.create();
  const checked = new ReadableStream<Uint8Array>({
    async pull(stream) {
      let data: ReadableStreamReadResult<Uint8Array>;
      try {
        transferSignal.throwIfAborted();
        data = await reader.read();
        transferSignal.throwIfAborted();
        if (data.done) throw new Error('GGUF ended before its pinned size');
        received += data.value.byteLength;
        if (received > bytes) throw new Error('GGUF exceeds its pinned size');
        hash.update(data.value);
        if (received === bytes) {
          // Never leave a full-size but unverified file after a crash: the HTTP
          // cache path can adopt a full-size OPFS file without metadata.
          if (bytesToHex(hash.digest()) !== pin.sha256 ||
              !(await reader.read()).done) {
            throw new Error('GGUF integrity mismatch');
          }
          transferSignal.throwIfAborted();
        }
      } catch {
        // Never expose an exception from the SDK: it can contain credentials.
        failure = new Error('Native Xet stream did not match the pinned GGUF');
        stream.error(failure);
        return;
      }
      onProgress(received);
      // Wllama transfers the backing buffer to its OPFS worker. A subview
      // can share bytes with the next chunk; transfer an owned slice instead.
      const { value } = data;
      stream.enqueue(value.byteLength === value.buffer.byteLength
        ? value : value.slice());
      if (received === bytes) stream.close();
    },
  }, { highWaterMark: 0 });
  try {
    // download() accepts HTTP URLs, not an owned stream.
    // eslint-disable-next-line @typescript-eslint/no-deprecated
    await cache.write(name, checked, {
      originalURL: url, originalSize: bytes, etag: '',
    });
    signal.throwIfAborted();
    return 'saved';
  } catch (error) {
    controller.abort();
    // A cache read/write failure must not be disguised as a network fallback.
    await cache.delete(name);
    signal.throwIfAborted();
    if (failure && error === failure) return 'http-fallback';
    throw error;
  } finally {
    controller.abort();
    // The SDK may have a pending read; don't make UI cancellation wait on it.
    transferSignal.removeEventListener('abort', cancelReader);
  }
}
