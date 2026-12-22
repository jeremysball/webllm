// Loads the generated OMP CLI package into the Run Bun VFS.
// The manifest is a build artifact: every path is package-root relative and
// is fetched from the manifest's own directory. Nothing here writes project
// files or executes them; these are inert bytes until the CLI reads them.

import { ompCliBase } from './contract.ts';

const maxManifestBytes = 256 * 1024;
const maxFileBytes = 32 * 1024 * 1024;
const maxTotalBytes = 64 * 1024 * 1024;
const maxFiles = 4096;
const maxPathBytes = 1024;
const fetches = 4;

export interface OmpCliAssets {
  entry: string;
  files: Map<string, Uint8Array<ArrayBuffer>>;
  bytes: number;
}

interface Manifest {
  entry: string;
  files: readonly string[];
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

const parseJson: (text: string) => unknown = JSON.parse;

function isPath(path: string): boolean {
  if (!path || path.length > maxPathBytes || path.startsWith('/') ||
      path.includes('\\') || path.includes('?') || path.includes('#') ||
      /[\u0000-\u001f\u007f]/.test(path)) return false;
  return path.split('/').every(part =>
    part !== '' && part !== '.' && part !== '..');
}

function parseManifest(value: unknown): Manifest {
  if (typeof value !== 'object' || value === null) {
    throw new Error('The OMP CLI manifest is malformed.');
  }
  const entry = 'entry' in value ? value.entry : undefined;
  const list = 'files' in value ? value.files : undefined;
  if (typeof entry !== 'string' || !isUnknownArray(list)) {
    throw new Error('The OMP CLI manifest is malformed.');
  }
  if (!isPath(entry) || entry.startsWith('omp/native/')) {
    throw new Error('The OMP CLI entry path is invalid.');
  }
  if (list.length === 0 || list.length > maxFiles) {
    throw new Error('The OMP CLI manifest has an invalid file count.');
  }
  const files: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    if (typeof item !== 'string' || !isPath(item)) {
      throw new Error('The OMP CLI manifest has an invalid file path.');
    }
    if (seen.has(item)) {
      throw new Error('The OMP CLI manifest repeats ' + item + '.');
    }
    seen.add(item);
    files.push(item);
  }
  if (!seen.has(entry)) {
    throw new Error('The OMP CLI manifest omits its entry file.');
  }
  return { entry, files };
}

async function readLimited(
  response: Response, limit: number, label: string,
): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.ok) {
    throw new Error(`${label} failed (${String(response.status)}).`);
  }
  const length = Number(response.headers.get('content-length'));
  if (Number.isFinite(length) && length > limit) {
    throw new Error(`${label} is larger than ${String(limit)} bytes.`);
  }
  const data = new Uint8Array(await response.arrayBuffer());
  if (data.length > limit) {
    throw new Error(`${label} is larger than ${String(limit)} bytes.`);
  }
  return data;
}

function assetUrl(base: URL, path: string): URL {
  // Encode each segment ourselves: URL normalization would otherwise treat
  // percent-encoded dot segments as traversal.
  const encoded = path.split('/').map(segment =>
    encodeURIComponent(segment)).join('/');
  const url = new URL(encoded, base);
  if (url.origin !== base.origin ||
      !url.pathname.startsWith(base.pathname)) {
    throw new Error('The OMP CLI manifest points outside its package.');
  }
  return url;
}

export async function loadOmpCliAssets({
  manifestUrl = new URL('manifest.json', location.origin + ompCliBase),
  fetchImpl = fetch,
  signal,
  onProgress,
}: {
  manifestUrl?: URL;
  fetchImpl?: typeof fetch;
  signal?: AbortSignal;
  onProgress?: (loaded: number, files: number) => void;
} = {}): Promise<OmpCliAssets> {
  const manifestResponse = await fetchImpl(manifestUrl, {
    cache: 'no-store', credentials: 'same-origin',
    ...(signal ? { signal } : {}),
  });
  const manifestBytes = await readLimited(
    manifestResponse, maxManifestBytes, 'The OMP CLI manifest');
  let raw: unknown;
  try {
    raw = parseJson(new TextDecoder().decode(manifestBytes));
  } catch {
    throw new Error('The OMP CLI manifest is not JSON.');
  }
  const manifest = parseManifest(raw);
  const base = new URL('./', manifestUrl);
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let bytes = 0;
  let next = 0;
  let failure: unknown;

  async function worker(): Promise<void> {
    while (failure === undefined) {
      const index = next++;
      if (index >= manifest.files.length) return;
      const path = manifest.files[index];
      if (path === undefined) continue;
      try {
        signal?.throwIfAborted();
        const response = await fetchImpl(assetUrl(base, path), {
          cache: 'force-cache', credentials: 'same-origin',
          ...(signal ? { signal } : {}),
        });
        const data = await readLimited(
          response, maxFileBytes, 'The OMP CLI file ' + path);
        if (bytes + data.length > maxTotalBytes) {
          throw new Error('The OMP CLI package is larger than 64 MiB.');
        }
        bytes += data.length;
        files.set(path, data);
        onProgress?.(bytes, files.size);
      } catch (error) {
        failure = error;
      }
    }
  }

  await Promise.all(Array.from(
    { length: Math.min(fetches, manifest.files.length) }, () => worker()));
  if (failure !== undefined) {
    throw failure instanceof Error
      ? failure
      : new Error(typeof failure === 'string'
        ? failure : 'The OMP CLI package download failed.');
  }
  signal?.throwIfAborted();
  if (files.size !== manifest.files.length) {
    throw new Error('The OMP CLI package is incomplete.');
  }
  const entry = files.get(manifest.entry);
  if (!entry) throw new Error('The OMP CLI entry file is missing.');
  return { entry: manifest.entry, files, bytes };
}

export function mountOmpCliAssets(
  assets: OmpCliAssets, mount: string,
): Map<string, Uint8Array<ArrayBuffer>> {
  if (!isPath(mount)) throw new Error('The OMP CLI mount path is invalid.');
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const [path, data] of assets.files) {
    const target = path.startsWith('omp/native/')
      ? path : `${mount}/${path}`;
    if (files.has(target)) {
      throw new Error('The OMP CLI package repeats ' + target + '.');
    }
    files.set(target, data);
  }
  return files;
}
