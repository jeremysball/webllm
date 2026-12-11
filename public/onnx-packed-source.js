import pinned from './k2-packed-manifest.json' with {type:'json'};
import transport from './k2-packed-transport.json' with {type:'json'};
import { approvedMirrorPrefix } from './components/asset-source-catalog.ts';
import { int4PackNamespace } from './components/int4-pack-cache.ts';
import {
  createInt4Verifier, int4RangeBytes as rangeBytes,
} from './components/int4-verification.ts';
import { packedGitHubRef, usesPackedInt4 } from './onnx-source.js';

const serialized = JSON.stringify(pinned);
const entries = new Map(pinned.files.map(file => [file.path, file]));
const split = new Map(transport.split.map(file => [file.path, file]));
const serializedTransport = JSON.stringify(transport) + '\n';
const label = 'Downloading prepacked INT4 model';
const request = {
  mode: 'cors',
  credentials: 'omit',
  redirect: 'error',
  referrerPolicy: 'no-referrer',
};
function sri(hex) {
  return 'sha256-' + btoa(Array.from(hex.match(/../g), byte =>
    String.fromCharCode(parseInt(byte, 16))).join(''));
}

export function githubPackedDirectory(value) {
  const expected = 'https://raw.githubusercontent.com/jeremysball/' +
    'webllm-int4-assets/' + packedGitHubRef + '/' + pinned.version + '/';
  if (value !== expected || new URL(expected).origin === location.origin) {
    throw new Error('The INT4 package must use the pinned GitHub directory.');
  }
  return new URL(expected);
}

async function matchesPin(response, expected) {
  // A wrong provider response cannot buffer arbitrary bytes as a manifest.
  if (!response.body) return false;
  const reader = response.body.getReader();
  const bytes = new TextEncoder().encode(expected);
  let offset = 0;
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) return offset === bytes.length;
      if (offset + value.length > bytes.length ||
          value.some((byte, i) => byte !== bytes[offset + i])) {
        await reader.cancel();
        return false;
      }
      offset += value.length;
    }
  } finally {
    reader.releaseLock();
  }
}

export const packedManifest = pinned;

async function requireResponseURL(response, url) {
  if (response.redirected || response.url !== url.href) {
    await response.body?.cancel();
    throw new Error('Unexpected INT4 response for ' + url.pathname + '.');
  }
}

async function verifyJSON(base, name, expected, signal, fetcher) {
  const url = new URL(name, base);
  let response;
  try {
    response = await fetcher(url, {...request, signal, cache:'no-store'});
  } catch (error) {
    signal.throwIfAborted();
    throw new Error('Could not fetch the INT4 ' + name + ' from ' +
      base.host + '. Check the connection and CORS settings.', {cause:error});
  }
  await requireResponseURL(response, url);
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error('INT4 ' + name + ' returned HTTP ' +
      response.status + ' from ' + base.host + '.');
  }
  if (!(await matchesPin(response, expected))) {
    throw new Error('The INT4 ' + name + ' does not match this build.');
  }
  signal.throwIfAborted();
}

async function fetchRange(target, file, min, max, bytes, signal, fetcher) {
  const headers = {Range: 'bytes=' + min + '-' + max};
  for (let attempt = 0; ; attempt++) {
    signal.throwIfAborted();
    let reader;
    try {
      const response = await fetcher(target, {...request, signal, headers});
      await requireResponseURL(response, target);
      if ([502, 503, 504].includes(response.status)) {
        await response.body?.cancel();
        throw new TypeError('HTTP ' + response.status);
      }
      const actual = response.headers.get('Content-Range');
      if (response.status !== 206 ||
          (actual && actual !== 'bytes ' + min + '-' + max + '/' + file.bytes)) {
        await response.body?.cancel();
        throw new Error(file.path + ' returned an unexpected range.');
      }
      reader = response.body?.getReader();
      if (!reader) throw new TypeError('No range response body.');
      let offset = min;
      for (;;) {
        const {done, value} = await reader.read();
        if (done) break;
        if (offset + value.byteLength > max + 1) {
          await reader.cancel();
          throw new Error(file.path + ' range exceeds its pinned size.');
        }
        bytes.set(value, offset);
        offset += value.byteLength;
      }
      if (offset !== max + 1) throw new TypeError('Range ended early.');
      return;
    } catch (error) {
      signal.throwIfAborted();
      if (!(error instanceof TypeError)) throw error;
      if (attempt === 2) {
        throw new Error(file.path + ' INT4 range failed after three tries.',
          {cause:error});
      }
    } finally {
      reader?.releaseLock();
    }
  }
}

// Chromium can lose large raw CDN bodies. Bounded requests are only
// transport: no bytes leave this function until the pinned whole SHA fits.
async function fetchRanged(target, file, signal, fetcher, verify) {
  const bytes = new Uint8Array(file.bytes);
  for (let min = 0; min < bytes.length; min += rangeBytes) {
    await fetchRange(target, file, min,
      Math.min(min + rangeBytes, bytes.length) - 1, bytes, signal, fetcher);
  }
  const verified = await verify(bytes, file.sha256, signal,
    file.path + ' failed its ranged INT4 integrity check.');
  return new Response(verified);
}

async function fetchPinned(base, file, signal, fetcher, verify) {
  signal.throwIfAborted();
  const target = new URL(file.path, base);
  if (file.bytes > rangeBytes) {
    return fetchRanged(target, file, signal, fetcher, verify);
  }
  let response;
  try {
    response = await fetcher(target, {...request, signal,
      integrity:sri(file.sha256)});
  } catch (error) {
    signal.throwIfAborted();
    throw new Error(file.path + ' could not be fetched from ' + base.host +
      ' or failed its prepacked integrity check.', {cause:error});
  }
  await requireResponseURL(response, target);
  if (response.status !== 200) {
    await response.body?.cancel();
    throw new Error(file.path + ' returned HTTP ' + response.status +
      ' from ' + base.host + '.');
  }
  return response;
}

async function reconstruct(base, file, parts, signal, fetcher, verify) {
  if (parts.bytes !== file.bytes || parts.sha256 !== file.sha256 ||
      parts.parts.length !== 3 || parts.parts.reduce((n, p) => n + p.bytes, 0)
        !== file.bytes || parts.parts.some((p, i) =>
        p.path !== file.path + '.part-0' + (i + 1) ||
        !Number.isSafeInteger(p.bytes) || p.bytes < 1 ||
        p.bytes > 64 * 1024 * 1024 || !/^[a-f0-9]{64}$/.test(p.sha256))) {
    throw new Error('Invalid pinned transport for ' + file.path + '.');
  }
  const bytes = new Uint8Array(file.bytes);
  let offset = 0;
  for (const part of parts.parts) {
    const r = await fetchPinned(base, part, signal, fetcher, verify);
    const reader = r.body?.getReader();
    if (!reader) throw new Error(part.path + ' returned no bytes.');
    let remaining = part.bytes;
    try {
      for (;;) {
        signal.throwIfAborted();
        const {done, value} = await reader.read();
        if (done) break;
        if (value.byteLength > remaining) {
          await reader.cancel();
          throw new Error(part.path + ' exceeds its pinned size.');
        }
        bytes.set(value, offset);
        offset += value.byteLength;
        remaining -= value.byteLength;
      }
    } finally {
      reader.releaseLock();
    }
    if (remaining !== 0) throw new Error(part.path + ' ended early.');
  }
  const verified = await verify(bytes, file.sha256, signal,
    'Reconstructed INT4 integrity check failed for ' + file.path + '.');
  return new Response(verified);
}

// An explicit packed source never falls back to another source or conversion.
export async function publicPackedSource(source, signal, fetcher = fetch,
  sharedVerifier) {
  if (!usesPackedInt4(source)) return;
  let base;
  if (source.packedMirror === undefined) {
    base = githubPackedDirectory(source.packedDirectory);
  } else {
    const mirror = approvedMirrorPrefix(source.packedMirror, location.origin);
    if (mirror !== source.packedMirror) {
      throw new Error('Choose an approved canonical HTTPS INT4 directory.');
    }
    base = new URL(mirror);
  }
  // A complete saved pack bypasses this path. Any new bytes require both
  // manifests from the selected directory to match this build.
  await verifyJSON(base, 'manifest.json', serialized, signal, fetcher);
  await verifyJSON(base, 'transport.json', serializedTransport, signal, fetcher);
  return {
    id: int4PackNamespace,
    label,
    // Whole hashes and split assembly finish before downloadFiles sees bytes.
    idleTimeout: 300_000,
    async open(path, fileSignal) {
      const file = entries.get(path);
      if (!file) throw new Error('Unrecognized prepacked model file.');
      const parts = split.get(path);
      const verifier = sharedVerifier ?? createInt4Verifier();
      try {
        const {verify} = verifier;
        if (parts) return await reconstruct(base, file, parts, fileSignal,
          fetcher, verify);
        return await fetchPinned(base, file, fileSignal, fetcher, verify);
      } finally {
        if (!sharedVerifier) verifier.close();
      }
    },
  };
}
