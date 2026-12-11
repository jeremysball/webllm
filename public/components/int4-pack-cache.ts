import manifest from '../k2-packed-manifest.json' with {type: 'json'};

export const onnxCache = 'k2-onnx-export-v1';
export const int4PackNamespace = `public/${manifest.version}`;

export function int4ProjectionNamespace(id: string, hash: string): string {
  return `${id}/q4-32/${hash}`;
}

interface CacheFile {
  readonly path: string;
  readonly bytes: number;
}

type CacheKey = (id: string, file: CacheFile) => URL;

// Inspect the existing cache without creating it or opening any asset source.
export async function hasSavedInt4Pack(key: CacheKey): Promise<boolean> {
  for (const file of manifest.files) {
    const id = file.kind === 'projection'
      ? int4ProjectionNamespace('public', file.sha256) : int4PackNamespace;
    if (!await caches.match(key(id, file), {cacheName: onnxCache})) {
      return false;
    }
  }
  return true;
}
