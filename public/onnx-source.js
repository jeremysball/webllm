import { downloadFiles, fetchAsset } from './downloads.js';

const preferencesKey = 'k2-onnx-source-v1';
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
    if (['public', 'local', 'mirror', 'drive'].includes(saved?.mode)) mode.value = saved.mode;
    mirror.value = saved?.mirror ?? '';
  } catch {}
  function update() {
    mirror.disabled = mode.value !== 'mirror';
    folder.disabled = mode.value !== 'local' && mode.value !== 'drive';
    if (driveHelp) driveHelp.hidden = mode.value !== 'drive';
    try {
      localStorage.setItem(preferencesKey, JSON.stringify({ mode: mode.value, mirror: mirror.value }));
    } catch {}
  }
  mode.addEventListener('change', update);
  mirror.addEventListener('change', update);
  update();
}

export function selectedONNXSource() {
  bindONNXSourceControls();
  const mode = controls?.mode.value ?? 'public';
  if (mode === 'public') {
    return {
      id: mode,
      open: async (path, signal) => (await import('./k2-checkpoint.js')).openCheckpointAsset(path, signal),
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

export const onnxCacheKey = (id, { path, bytes }) =>
  new URL(`./.onnx-cache/${encodeURIComponent(id)}/${bytes}/${path}`, document.baseURI);

export async function openONNXAsset(source, path, signal) {
  if (source.open) return source.open(path, signal);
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

export async function stageONNXFiles(source, files, onProgress, signal) {
  signal.throwIfAborted();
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
  onProgress({ loaded, total });

  if (missing.length) {
    if (source.local) {
      for (const { path, bytes } of missing) {
        const file = source.local.get(path);
        if (!file) throw new Error(`Missing ${path}. Select the unpacked K2 FP16 ONNX folder containing model.onnx, then prepare or send again.`);
        if (file.size !== bytes) throw new Error(`${path} does not match this K2 FP16 ONNX export (${bytes.toLocaleString()} bytes required).`);
      }
    }
    await downloadFiles(null, missing, ({ loaded: incoming }) => onProgress({ loaded: loaded + incoming, total }), signal, {
      open: (path, fileSignal) => openONNXAsset(source, path, fileSignal),
      store: async (file, body) => {
        // Chromium can reject file-backed responses in Cache.put when offline.
        const response = new Response(body);
        await cache.put(key(file), source.local ? new Response(await response.arrayBuffer()) : response);
      },
      idleTimeout: source.local ? undefined : 20_000,
    });
  }
  return (path) => cache.match(key(manifest.get(path)));
}
