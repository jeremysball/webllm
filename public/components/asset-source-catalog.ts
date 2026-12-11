export interface AssetFilePin {
  readonly path: string;
  readonly bytes: number;
  readonly sha256: string;
}

export interface AssetArtifact {
  readonly id: string;
  readonly kind: 'terminal-runtime' | 'model';
  readonly version: string;
  readonly compatibility: string;
  readonly files: readonly AssetFilePin[];
}

// Distribution file pinned by fixtures/release-provenance.txt. The terminal
// installer owns the verification of the files inside this archive.
export const assetCatalog: readonly AssetArtifact[] = Object.freeze([
  Object.freeze({
    id: 'omp-read-1',
    kind: 'terminal-runtime',
    version: 'omp-read-1',
    compatibility: 'webllm-terminal-package',
    files: Object.freeze([Object.freeze({
      path: 'WebLLM-terminal-omp-read-1.zip',
      bytes: 186_199_935,
      sha256:
        '122e3455f0346ad2ffe62af5eca50335b3be042e65e3fce28a8482e13d9d0a15',
    })]),
  }),
]);

export type AssetSourcePreference =
  | {readonly kind: 'github'}
  | {readonly kind: 'import'}
  | {readonly kind: 'https'; readonly prefix: string};

export interface GitHubAssetDistribution {
  readonly prefix: string;
  readonly pagesHostname?: string;
}

export interface AssetFetchPlan {
  readonly url: string;
  readonly init: Readonly<RequestInit>;
  readonly pin: AssetFilePin;
}

function safePath(path: string): boolean {
  return /^[a-z\d._~-]+(?:\/[a-z\d._~-]+)*$/i.test(path) &&
    !/(^|\/)\.{1,2}(\/|$)/.test(path);
}

function httpsPrefix(value: string): URL | undefined {
  const directory = value.endsWith('/') ? value : `${value}/`;
  const url = URL.parse(directory);
  if (url?.protocol !== 'https:' || url.origin + url.pathname !== directory) {
    return undefined;
  }
  if (url.pathname !== '/' && !safePath(url.pathname.slice(1, -1))) {
    return undefined;
  }
  return url;
}

// Read a saved preference, or a directory explicitly approved by the user.
// Missing means GitHub; malformed input does not authorize a fallback.
export function assetSourcePreference(
  value: unknown,
): AssetSourcePreference | undefined {
  if (value === null || value === undefined || value === 'github') {
    return {kind: 'github'};
  }
  if (value === 'import') return {kind: 'import'};
  const prefix = typeof value === 'string' ? httpsPrefix(value) : undefined;
  return prefix && {kind: 'https', prefix: prefix.href};
}

export function approvedMirrorPrefix(
  value: unknown, appOrigin: string,
): string | undefined {
  const source = assetSourcePreference(value);
  if (source?.kind === 'https' &&
      new URL(source.prefix).origin !== appOrigin) {
    return source.prefix;
  }
  return undefined;
}

function validPin(pin: AssetFilePin): boolean {
  return Number.isSafeInteger(pin.bytes) && pin.bytes >= 0 &&
    /^[a-f0-9]{64}$/.test(pin.sha256);
}

const fetchInit: Readonly<RequestInit> = Object.freeze({
  credentials: 'omit', redirect: 'error', referrerPolicy: 'no-referrer',
});

function approvedGitHubHost(url: URL, pagesHostname?: string): boolean {
  const {host} = url;
  return host === 'github.com' || host === 'raw.githubusercontent.com' ||
    (host === pagesHostname &&
      /^[a-z\d](?:[a-z\d-]*[a-z\d])?\.github\.io$/.test(host));
}

// The artifact and GitHub distribution are app-owned, never taken from user
// settings or server manifests. Each file or chunk needs its own local pin.
export function planAssetFetch(
  artifact: AssetArtifact,
  path: string,
  source: AssetSourcePreference,
  github?: GitHubAssetDistribution,
): AssetFetchPlan | undefined {
  if (source.kind === 'import' || !safePath(path)) return undefined;
  const pin = artifact.files.find(file => file.path === path);
  if (!pin || !validPin(pin)) return undefined;
  const value = source.kind === 'https' ? source.prefix : github?.prefix;
  const prefix = value === undefined ? undefined : httpsPrefix(value);
  if (!prefix) return undefined;
  if (source.kind === 'github' && !approvedGitHubHost(prefix,
    github?.pagesHostname)) return undefined;
  return Object.freeze({url: prefix.href + path, init: fetchInit, pin});
}

// For bounded-size files or chunks, including local imports. Web Crypto
// materializes the entire Blob; this is not a streaming large-pack verifier.
export async function verifyAssetFile(
  pin: AssetFilePin, file: Blob,
): Promise<Blob> {
  if (!validPin(pin) || file.size !== pin.bytes) {
    throw new Error(`Invalid asset pin or byte length: ${pin.path}`);
  }
  const data = await file.arrayBuffer();
  const digest = await crypto.subtle.digest('SHA-256', data);
  const hex = Array.from(new Uint8Array(digest), byte =>
    byte.toString(16).padStart(2, '0')).join('');
  if (hex !== pin.sha256) {
    throw new Error(`Asset SHA-256 mismatch: ${pin.path}`);
  }
  return file;
}

// Fetch only in an explicit acquisition flow, with the plan's init unchanged.
// The response URL check also rejects synthetic or opaque responses.
// Like verifyAssetFile, this buffers a bounded file or pinned chunk.
export async function verifyAssetResponse(
  plan: AssetFetchPlan, response: Response,
): Promise<Blob> {
  if (response.redirected || response.url !== plan.url ||
    response.type === 'opaque' || response.status !== 200) {
    throw new Error(`Unexpected asset response: ${plan.pin.path}`);
  }
  return verifyAssetFile(plan.pin, await response.blob());
}
