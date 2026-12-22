import stringWidth from 'string-width';
import stripANSI from 'strip-ansi';
import wrap from 'wrap-ansi';
import type { Options as WrapOptions } from 'wrap-ansi';
import { color } from './color.ts';
import { concatArrayBuffers, hashGlobals } from './hashing.ts';
import type { CryptoHasher } from './hashing.ts';

type Host = {
  CryptoHasher: CryptoHasher;
  pathToFileURL: (path: string) => URL;
  fileURLToPath: (url: string | URL) => string;
};

function wrapAnsi(
  text: string,
  columns: number,
  options?: WrapOptions,
): string {
  const width = Math.trunc(columns);
  if (!Number.isFinite(width) || width <= 0) return text;
  return wrap(text, width, options);
}

export function installOmpBunGlobals(
  bun: unknown,
  isMainThread: boolean,
  { CryptoHasher, fileURLToPath, pathToFileURL }: Host,
): void {
  if (typeof bun !== 'object' || bun === null) {
    throw new TypeError('Run Bun must initialize its Bun global first');
  }
  const globals = {
    ...hashGlobals(CryptoHasher),
    ...(typeof OffscreenCanvas === 'function' ? { color } : {}),
    concatArrayBuffers,
    fileURLToPath: (input: string | URL): string => {
      const url = typeof input === 'string' ? new URL(input) : input;
      if (url.protocol === 'file:' && url.hostname) {
        throw Object.assign(new TypeError('Expected a local file URL'), {
          code: 'ERR_INVALID_FILE_URL_HOST',
        });
      }
      return fileURLToPath(url);
    },
    isMainThread,
    pathToFileURL,
    readableStreamToText: (stream: ReadableStream<Uint8Array>) => (
      new Response(stream).text()
    ),
    stringWidth,
    stripANSI,
    wrapAnsi,
  };
  for (const [name, value] of Object.entries(globals)) {
    if (name in bun) continue;
    Object.defineProperty(bun, name, {
      configurable: true,
      enumerable: true,
      value,
      writable: true,
    });
  }
}
