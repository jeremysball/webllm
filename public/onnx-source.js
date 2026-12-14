import { downloadFiles, fetchAsset } from './downloads.js';
import { manifestFromFolder, manifestFromMirror } from './onnx-manifest.js';

const preferencesKey = 'k2-onnx-source-v1';
export const packedGitHubRef = '5be7df04c9fcadd130881f67889710cf7627ba09';
const packedDirectory = 'https://raw.githubusercontent.com/jeremysball/' +
  'webllm-int4-assets/' + packedGitHubRef + '/k2-horizon-09b-int4-v1/';
let controls;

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

export const onnxCacheKey = (id, { path, bytes }) =>
  new URL(`./.onnx-cache/${encodeURIComponent(id)}/${bytes}/${path}`, document.baseURI);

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

// A build without the FP16 export has an empty catalog. The selected
// source supplies the manifest instead: the unpacked folder's own
// files, or a mirror's published manifest.json. Without either, fail
// closed here (naming the missing inputs) rather than returning a
// reader whose first lookup destructures undefined.
export async function sourceManifest(source, catalog, signal) {
  if (catalog?.length) return catalog;
  if (source.local) {
    return manifestFromFolder([...source.local.values()]);
  }
  if (source.base) {
    const url = new URL('manifest.json', source.base);
    let response;
    try {
      response = await fetch(url, { signal, credentials: 'omit' });
    } catch (error) {
      if (error instanceof TypeError && !signal?.aborted) {
        throw new Error(`Could not reach ${source.base.host} for ` +
          'manifest.json. Check the connection and mirror CORS ' +
          'settings, then retry.', { cause: error });
      }
      throw error;
    }
    if (!response.ok) {
      throw new Error(`No manifest.json at ${url.href}. Publish one ` +
        '([{path, bytes}]) beside the FP16 files in the mirror ' +
        'directory, or select the local folder source, then Prepare ' +
        'model again.');
    }
    let data;
    try { data = await response.json(); }
    catch {
      throw new Error(`The manifest at ${url.href} is not valid JSON. ` +
        'Republish it beside the FP16 files, then Prepare model again.');
    }
    return manifestFromMirror(data);
  }
  throw new Error('K2 FP16 model files are missing from this build ' +
    'and this source cannot supply them. In Models, select the ' +
    'unpacked FP16 folder or a mirror directory with manifest.json, ' +
    'choose Prepare model, then send again.');
}

export async function stageONNXFiles(source, files, onProgress, signal, preparation, note) {
  signal.throwIfAborted();
  note?.('cache-check');
  files = await sourceManifest(source, files, signal);
  const cache = await caches.open('k2-onnx-export-v1');
  // Cache keys belong to the app origin, not to a mirror or the service worker shell.
  const key = file => onnxCacheKey(source.id, file);
  const missing = [];
  let loaded = 0;
  const manifest = new Map();
  let total = 0;
  for (const file of files) {
    manifest.set(file.path, file);
    total += file.bytes;
    signal.throwIfAborted();
    if (await cache.match(key(file))) loaded += file.bytes;
    else missing.push(file);
  }
  note?.(missing.length ? 'cache-miss' : 'cache-hit');
  onProgress?.({ loaded, total });
  if (preparation) {
    preparation.measure('Files found in model cache', files.length - missing.length, 'files');
    if (loaded) {
      preparation.from(missing.length ? 'Some model files found in the browser cache'
        : 'Complete model found in the browser cache');
    }
  }

  if (missing.length) {
    note?.(source.local ? 'import' : 'download');
    preparation?.phase(source.local ? 'Importing and saving ONNX files'
      : source.open ? 'Fetching checkpoint and saving ONNX files'
      : 'Downloading and saving ONNX files');
    if (source.local) {
      for (const { path, bytes } of missing) {
        const file = source.local.get(path);
        if (!file) throw new Error(`Missing ${path}. Select the unpacked K2 FP16 ONNX folder containing model.onnx, then prepare or send again.`);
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
        const response = new Response(body);
        await cache.put(key(file), source.local ? new Response(await response.arrayBuffer()) : response);
      },
      idleTimeout: source.local ? undefined : (source.idleTimeout ?? 20_000),
    });
  }
  return (path) => {
    const file = manifest.get(path);
    if (!file) {
      throw new Error(path + ' is not part of this model. Prepare model ' +
        'in Models for this source, then retry.');
    }
    return cache.match(key(file));
  };
}
