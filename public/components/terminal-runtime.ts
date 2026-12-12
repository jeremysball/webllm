// omp-read-1 is a pinned newc image. Slices are offsets in the uncompressed
// CPIO; removing this single aligned record preserves the rest byte for byte.
const record = 3_659_232;
const start = 3_659_356;
const end = 326_242_060;
const total = 327_181_824;
const name = 'staging/omp';

export interface TerminalImage {
  readonly baseInitrd: Blob;
  readonly omp: Blob;
}

interface Runtime extends TerminalImage {
  readonly wasmModule: WebAssembly.Module;
}

// Settings and the app have separate bundles. Share the compiled module for
// this pinned core within the document, never an instance or guest memory.
// Chromium cannot serialize WebAssembly.Module into IndexedDB.
declare global {
  interface Window {
    webllmV86Core?: Promise<WebAssembly.Module>;
  }
}

export function terminalModule(wasm: Blob): Promise<WebAssembly.Module> {
  window.webllmV86Core ??= WebAssembly.compileStreaming(
    new Response(wasm, {headers: {'Content-Type': 'application/wasm'}}),
  ).catch((error: unknown) => {
    delete window.webllmV86Core;
    throw error;
  });
  return window.webllmV86Core;
}

export function isTerminalImage(value: unknown): value is TerminalImage {
  return value !== null && typeof value === 'object' &&
    'baseInitrd' in value && value.baseInitrd instanceof Blob &&
    value.baseInitrd.size === total - end + record &&
    'omp' in value && value.omp instanceof Blob &&
    value.omp.size === end - start;
}

async function splitImage(archive: Blob): Promise<TerminalImage> {
  const raw = await new Response(
    archive.stream().pipeThrough(new DecompressionStream('gzip')),
  ).blob();
  const header = await raw.slice(record, start).text();
  if (raw.size !== total || !header.startsWith('070701') ||
      header.slice(110) !== name + '\0\0\0' ||
      Number.parseInt(header.slice(54, 62), 16) !== end - start) {
    throw new Error('Unexpected OMP executable in Terminal boot image.');
  }
  return {
    baseInitrd: new Blob([raw.slice(0, record), raw.slice(end)]),
    omp: raw.slice(start, end),
  };
}

export async function prepareTerminalRuntime(
  baseInitrd: Blob, wasm: Blob,
): Promise<Runtime> {
  const [image, wasmModule] = await Promise.all([
    splitImage(baseInitrd), terminalModule(wasm),
  ]);
  return {...image, wasmModule};
}
