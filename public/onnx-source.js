import { downloadFiles, fetchAsset } from './downloads.js';
import {
  matchPagesInt4, pagesInt4, pagesInt4Headers, pagesInt4SourceId,
} from './components/pages-int4-profile.ts';
import packedPins from './k2-packed-manifest.json' with { type: 'json' };
import { readInt4PackSource } from './components/int4-pack-preference.ts';

const preferencesKey = 'k2-onnx-source-v1';
export const packedGitHubRef = '5be7df04c9fcadd130881f67889710cf7627ba09';
const packedDirectory = 'https://raw.githubusercontent.com/jeremysball/' +
  'webllm-int4-assets/' + packedGitHubRef + '/k2-horizon-09b-int4-v1/';
let controls;
const pagesSource = pagesInt4 ? Object.freeze({
  id: pagesInt4SourceId,
  allowConversion: true,
  async open(path, signal, onVerified) {
    if (path === 'tokenizer.json' || path === 'tokenizer_config.json') {
      const { openPagesTokenizer } = await import('./components/pages-int4-tokenizer.ts');
      const pin = packedPins.files.find(file => file.path === path);
      return openPagesTokenizer(pin, signal);
    }
    if (!path.endsWith('.weight')) throw new Error('Unapproved Pages INT4 model file.');
    const { openCheckpointAsset } = await import('./k2-checkpoint.js');
    return openCheckpointAsset(path, signal, undefined, onVerified);
  },
}) : undefined;

export function mirrorDirectory(value) {
  let url;
  try { url = new URL(value.trim()); } catch {}
  if (url?.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Enter a public HTTPS directory URL without credentials, a query, or a fragment. The mirror must allow CORS.');
  }
  if (!url.pathname.endsWith('/')) url.pathname += '/';
  return url;
}

export function bindONNXSourceControls() {
  if (pagesInt4) return;
  const mode = document.querySelector('#onnx-source');
  const mirror = document.querySelector('#onnx-mirror');
  const folder = document.querySelector('#onnx-folder');
  if (controls || !mode || !mirror || !folder) return;
  controls = { mode, mirror, folder };
  const driveHelp = document.querySelector('#onnx-drive-help');
  try {
    const saved = JSON.parse(localStorage.getItem(preferencesKey));
    if (['public', 'convert', 'local', 'mirror', 'drive'].includes(saved?.mode)) {
      mode.value = saved.mode;
    }
    mirror.value = saved?.mirror ?? '';
  } catch {}
  function update() {
    mirror.disabled = mode.value !== 'mirror';
    folder.disabled = mode.value !== 'local' && mode.value !== 'drive';
    if (driveHelp) driveHelp.hidden = mode.value !== 'drive';
    try {
      localStorage.setItem(preferencesKey, JSON.stringify({
        mode: mode.value, mirror: mirror.value,
      }));
    } catch {}
  }
  mode.addEventListener('change', update);
  mirror.addEventListener('change', update);
  update();
}

export function selectedONNXSource() {
  if (pagesSource) return pagesSource;
  bindONNXSourceControls();
  const mode = controls?.mode.value ?? 'public';
  if (mode === 'public' || mode === 'convert') {
    return {
      id: 'public',
      packedDirectory,
      allowConversion: mode === 'convert',
      async open(path, signal, onVerified) {
        const { openCheckpointAsset } = await import('./k2-checkpoint.js');
        return openCheckpointAsset(path, signal, undefined, onVerified);
      },
    };
  }
  if (mode === 'mirror') {
    const base = mirrorDirectory(controls.mirror.value);
    return { id: base.href, base };
  }
  const local = new Map();
  for (const file of controls?.folder.files ?? []) {
    // A directory upload includes its root name; the export files sit directly under it.
    if (file.webkitRelativePath.split('/').length <= 2) local.set(file.name, file);
  }
  return { id: 'local', local };
}

export const usesPackedInt4 = source =>
  source.id === 'public' && !source.allowConversion;

export const onnxCacheKey = (id, { path, bytes, sha256 }) => {
  const namespace = pagesInt4 && id === pagesInt4SourceId ?
    id + '/' + sha256 : id;
  return new URL(`./.onnx-cache/${encodeURIComponent(namespace)}/${bytes}/${path}`, document.baseURI);
};

export function captureONNXPreparationSource(id) {
  const source = selectedONNXSource();
  if (id !== 'k2-onnx-int4' || !usesPackedInt4(source)) return source;
  const { preference, message } = readInt4PackSource();
  if (!preference) throw new Error(message);
  return preference.kind === 'https'
    ? { ...source, packedMirror: preference.prefix } : source;
}

export async function openONNXAsset(source, path, signal, onVerified) {
  if (source.open) return source.open(path, signal, onVerified);
  if (source.base) {
    try { return await fetchAsset(source.base, path, signal); }
    catch (error) {
      if (error instanceof TypeError && !signal.aborted) {
        throw new Error(`Could not reach ${source.base.host} for ${path}. Check the connection and mirror CORS settings, then retry.`, { cause: error });
      }
      throw error;
    }
  }
  const file = source.local?.get(path);
  if (!file) throw new Error('Select the unpacked K2 model folder containing ' + path + '.');
  return new Response(await file.arrayBuffer());
}

export async function stageONNXFiles(source, files, onProgress, signal, preparation) {
  signal.throwIfAborted();
  const cache = await caches.open('k2-onnx-export-v1');
  // Cache keys belong to the app origin, not to a mirror or the service worker shell.
  const key = file => onnxCacheKey(source.id, file);
  const read = file => source === pagesSource
    ? matchPagesInt4(cache, key(file), file.sha256, file.bytes)
    : cache.match(key(file));
  const missing = [];
  let loaded = 0;
  const manifest = new Map();
  let total = 0;
  for (const file of files) {
    manifest.set(file.path, file);
    total += file.bytes;
    signal.throwIfAborted();
    if (await read(file)) loaded += file.bytes;
    else missing.push(file);
  }
  onProgress?.({ loaded, total });
  if (preparation) {
    preparation.measure('Files found in model cache', files.length - missing.length, 'files');
    if (loaded) {
      preparation.from(missing.length ? 'Some model files found in the browser cache'
        : 'Complete model found in the browser cache');
    }
  }

  if (missing.length) {
    preparation?.phase(source.local ? 'Importing and saving ONNX files'
      : source.open ? 'Fetching checkpoint and saving ONNX files'
      : 'Downloading and saving ONNX files');
    if (source.local) {
      for (const { path, bytes } of missing) {
        const file = source.local.get(path);
        if (!file) {
          throw new Error(`Missing ${path}. Select the unpacked FP16 ONNX ` +
            'folder containing model.onnx, then prepare again.');
        }
        if (file.size !== bytes) throw new Error(`${path} does not match this K2 FP16 ONNX export (${bytes.toLocaleString()} bytes required).`);
      }
    }
    let savedFiles = 0, savedBytes = 0, verifiedBlocks = 0, verifiedBytes = 0;
    const verified = preparation && source.open ? bytes => {
      preparation.from('Checkpoint source verified · may also include saved app or model files');
      preparation.measure('Checkpoint blocks SHA-256 checked', ++verifiedBlocks, 'blocks');
      preparation.measure('Checkpoint bytes SHA-256 checked', verifiedBytes += bytes, 'bytes');
    } : undefined;
    await downloadFiles(null, missing, ({ loaded: incoming, total: expected }) => {
      onProgress?.({ loaded: loaded + incoming, total });
      if (!preparation) return;
      if (incoming && source.local) {
        preparation.from(loaded ? 'Local folder and browser cache' : 'Local folder');
      } else if (incoming && source.base) {
        preparation.from(loaded ? 'Selected network source and browser cache' : 'Selected network source');
      }
      preparation.measure('Bytes read for staging', incoming, 'bytes', expected);
      preparation.progress(incoming, expected);
    }, signal, {
      open: (path, fileSignal) => openONNXAsset(source, path, fileSignal, verified),
      onSaved: preparation && (file => {
        preparation.measure('Files size-checked and saved', ++savedFiles, 'files', missing.length);
        preparation.measure('Bytes size-checked and saved', savedBytes += file.bytes, 'bytes');
      }),
      store: async (file, body) => {
        // Chromium can reject file-backed responses in Cache.put when offline.
        const response = new Response(body, source === pagesSource ?
          { headers: pagesInt4Headers(file.sha256, file.bytes) } : undefined);
        await cache.put(key(file), source.local ? new Response(await response.arrayBuffer()) : response);
      },
      idleTimeout: source.local ? undefined : (source.idleTimeout ?? 20_000),
    });
  }
  return path => read(manifest.get(path));
}
