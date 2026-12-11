import type { FontFile } from './typography-catalog.js';

type ReportBytes = (received: number, total: number) => void;

async function matches(file: FontFile, bytes: ArrayBuffer): Promise<boolean> {
  if (bytes.byteLength !== file.bytes) return false;
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  const hex = Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0')).join('');
  return hex === file.sha256;
}

export class TypographyDownloads {
  private readonly base: URL;
  private readonly cache: Cache;
  private readonly request: typeof fetch;

  constructor(base: URL, cache: Cache, request = fetch.bind(globalThis)) {
    this.base = base;
    this.cache = cache;
    this.request = request;
  }

  private url(file: FontFile): URL {
    return new URL(file.path, this.base);
  }

  private cacheKey(file: FontFile): string {
    const url = this.url(file);
    url.searchParams.set('sha256', file.sha256);
    return url.href;
  }

  async read(file: FontFile): Promise<ArrayBuffer | undefined> {
    const key = this.cacheKey(file);
    const response = await this.cache.match(key);
    if (!response) return;
    const bytes = await response.arrayBuffer();
    if (await matches(file, bytes)) return bytes;
    await this.cache.delete(key);
  }

  async download(
    files: readonly FontFile[],
    signal: AbortSignal,
    report: ReportBytes,
  ): Promise<ReadonlyMap<FontFile, ArrayBuffer>> {
    const verified = new Map<FontFile, ArrayBuffer>();
    const missing: FontFile[] = [];
    let total = 0;
    for (const file of files) {
      signal.throwIfAborted();
      const bytes = await this.read(file);
      if (bytes) verified.set(file, bytes);
      else {
        missing.push(file);
        total += file.bytes;
      }
    }
    signal.throwIfAborted();
    if (!missing.length) return verified;
    let received = 0;
    report(received, total);
    for (const file of missing) {
      signal.throwIfAborted();
      const bytes = await this.fetchFile(file, signal, length => {
        received += length;
        report(received, total);
      });
      signal.throwIfAborted();
      await this.cache.put(this.cacheKey(file), new Response(bytes, {
        headers: { 'Content-Type': 'font/woff2' },
      }));
      verified.set(file, bytes);
    }
    signal.throwIfAborted();
    return verified;
  }

  private async fetchFile(
    file: FontFile,
    signal: AbortSignal,
    onChunk: (length: number) => void,
  ): Promise<ArrayBuffer> {
    const response = await this.request(this.url(file), {
      mode: 'same-origin', redirect: 'error', cache: 'no-store', signal,
    });
    if (response.status !== 200 || !response.body) {
      throw new Error(`Font unavailable: ${file.path}`);
    }
    // Fetch exposes decoded bytes; the pin, not headers, sets the limit.
    const bytes = new Uint8Array(file.bytes);
    const reader = response.body.getReader();
    let offset = 0;
    let complete = false;
    try {
      for (;;) {
        const chunk = await reader.read();
        signal.throwIfAborted();
        if (chunk.done) break;
        if (offset + chunk.value.byteLength > file.bytes) {
          throw new Error(`Font exceeds its pinned size: ${file.path}`);
        }
        bytes.set(chunk.value, offset);
        offset += chunk.value.byteLength;
        onChunk(chunk.value.byteLength);
      }
      complete = true;
    } finally {
      if (!complete) void reader.cancel().catch(() => undefined);
      reader.releaseLock();
    }
    if (offset !== file.bytes || !await matches(file, bytes.buffer)) {
      throw new Error(`Font failed verification: ${file.path}`);
    }
    return bytes.buffer;
  }
}
