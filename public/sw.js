const shellURL = self.registration.scope;
const scopePath = new URL(shellURL).pathname;
const shellPrefix = 'k2-horizon-shell:' + scopePath + ':';
const shellCache = shellPrefix + release;
const modelCache = 'k2-horizon-onnx-v1:' + scopePath;
const runtimeCache = 'k2-horizon-runtimes:' + scopePath;
const assets = new Set(shellAssets);
const runtime = new Set(runtimeAssets);
// Linux assets stay available on request without affecting offline app setup.
const requiredRuntimeAssets = runtimeAssets.filter(path => !path.startsWith('linux/'));
const runtimeKey = (path) => new URL(path + '?version=' + fileInfo[path].hash, shellURL).href;
const ports = new Set();
let runtimeSave;
let lastRuntimeProgress;

async function tellPages(message) {
  const pages = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
  for (const page of pages) {
    if (page.url.startsWith(shellURL)) page.postMessage({ ...message, release });
  }
}

async function digest(bytes) {
  const hash = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join('');
}

// Reset the deadline on incoming bytes. Slow links can finish arbitrarily large files.
async function loadFile(path, onBytes) {
  const controller = new AbortController();
  let timer;
  const arm = () => {
    clearTimeout(timer);
    timer = setTimeout(() => controller.abort(), 30_000);
  };
  arm();
  try {
    const response = await fetch(new URL(path, shellURL), { cache: 'no-store', signal: controller.signal });
    if (response.status !== 200 || response.redirected) throw new Error('HTTP ' + response.status);
    const reader = response.body.getReader();
    const chunks = [];
    let bytes = 0;
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      arm();
      bytes += value.byteLength;
      chunks.push(value);
      onBytes?.(bytes);
    }
    const body = new Blob(chunks);
    const info = fileInfo[path];
    if (info && (bytes !== info.bytes || (info.hash && await digest(await body.arrayBuffer()) !== info.hash))) {
      throw new Error('file changed or was incomplete');
    }
    // fetch() has already decoded the body; retain the isolation and MIME headers.
    const headers = new Headers(response.headers);
    headers.delete('Content-Encoding');
    headers.set('Content-Length', String(bytes));
    return new Response(body, { headers });
  } catch (error) {
    if (controller.signal.aborted) throw new Error('download stopped receiving data');
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

async function saveFiles(paths, save, notify) {
  const progress = new Map();
  const total = paths.reduce((sum, path) => sum + fileInfo[path].bytes, 0);
  let lastReport = -Infinity;
  let failure;
  const remaining = paths.values();
  function record(path, bytes) {
    progress.set(path, bytes);
    if (Date.now() - lastReport < 400) return;
    lastReport = Date.now();
    notify({ loaded: [...progress.values()].reduce((sum, value) => sum + value, 0), total });
  }
  async function consume() {
    for (const path of remaining) {
      try {
        await save(path, (bytes) => record(path, bytes));
        record(path, fileInfo[path].bytes);
      } catch (error) {
        failure ??= error.name === 'QuotaExceededError' ? new Error('browser storage is full')
          : new Error(path + ' — ' + error.message);
      }
    }
  }
  await Promise.all([consume(), consume(), consume()]);
  if (failure) throw failure;
}

async function saveShell() {
  const cache = await caches.open(shellCache);
  // Publish the navigation entry last. A retry can keep every finished file.
  if (await cache.match(shellURL)) return;
  const html = await loadFile('');
  if (!(await html.clone().text()).includes(`<meta name="offline-release" content="${release}">`)) {
    throw new Error('the app changed during setup');
  }
  await saveFiles(shellAssets, async (path, onBytes) => {
    const url = new URL(path, shellURL);
    if (!await cache.match(url)) await cache.put(url, await loadFile(path, onBytes));
  }, (progress) => { void tellPages({ type: 'shell-progress', ...progress }); });
  await cache.put(shellURL, html);
}

async function saveRuntime() {
  const cache = await caches.open(runtimeCache);
  // Migrate verified files from installations predating content-addressed runtimes.
  const legacy = (await caches.keys()).filter(name => name.startsWith(shellPrefix) && name !== shellCache);
  await saveFiles(requiredRuntimeAssets, async (path, onBytes) => {
    const key = runtimeKey(path);
    if (await cache.match(key)) return;
    const url = new URL(path, shellURL);
    for (const name of legacy) {
      const existing = await caches.match(url, { cacheName: name });
      if (existing && await digest(await existing.clone().arrayBuffer()) === fileInfo[path].hash) {
        await cache.put(key, existing);
        return;
      }
    }
    await cache.put(key, await loadFile(path, onBytes));
  }, progress => {
    lastRuntimeProgress = progress;
    for (const port of ports) port.postMessage(progress);
  });
}

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    try {
      await saveShell();
      if (self.registration.active) {
        // Only claim running, older clients early when this exact runtime was
        // already on the device. A changed runtime keeps the normal wait rule.
        const cache = await caches.open(runtimeCache);
        const existing = new Set((await cache.keys()).map(request => request.url));
        const compatible = requiredRuntimeAssets.every(path => existing.has(runtimeKey(path)));
        await saveRuntime();
        if (compatible) await self.skipWaiting();
      }
    } catch (error) {
      await tellPages({ type: 'shell-error', error: error.message });
      throw error;
    }
  })());
});

self.addEventListener('activate', (event) => {
  event.waitUntil((async () => {
    // An earlier app document can still be running after an update claims it.
    // Keep its content-addressed shell and runtime files. Leave model caches
    // and OPFS entirely alone.
    await self.clients.claim();
  })());
});

self.addEventListener('message', (event) => {
  const port = event.ports[0];
  if (!port) return;
  if (event.data === 'offline-release') {
    port.postMessage(release);
  } else if (event.data?.type === 'browser-omp-ready') {
    port.postMessage(event.data.release === release &&
      assets.has('runbun/omp-cli/manifest.json'));
  } else if (event.data === 'save-runtime' || event.data === 'save-runtime-progress') {
    const detailed = event.data === 'save-runtime-progress';
    if (detailed) {
      ports.add(port);
      if (lastRuntimeProgress) port.postMessage(lastRuntimeProgress);
    }
    runtimeSave ??= saveRuntime().finally(() => { runtimeSave = lastRuntimeProgress = undefined; });
    event.waitUntil(runtimeSave.then(
      () => port.postMessage(detailed ? { ready: true } : true),
      error => port.postMessage(detailed ? { error: error.message } : false),
    ).finally(() => ports.delete(port)));
  }
});

self.addEventListener('fetch', (event) => {
  if (event.request.method !== 'GET' || event.request.headers.has('range')) return;
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || !url.pathname.startsWith(scopePath)) return;
  const path = url.pathname.slice(scopePath.length);
  if ((event.request.mode === 'navigate' && path === '') || assets.has(path)) {
    event.respondWith((async () =>
      await caches.match(new URL(path, shellURL), { cacheName: shellCache }) ?? fetch(event.request))());
  } else if (/^assets\/[A-Za-z0-9._-]+-[A-Z0-9]{8}\.js$/.test(path)) {
    event.respondWith((async () => {
      const key = new URL(path, shellURL);
      for (const name of await caches.keys()) {
        if (!name.startsWith(shellPrefix) && name !== 'k2-horizon-shell-v2:' + scopePath) continue;
        const cached = await caches.match(key, { cacheName: name });
        if (cached) return cached;
      }
      return fetch(event.request);
    })());
  } else if (runtime.has(path)) {
    event.respondWith((async () => {
      const cache = await caches.open(runtimeCache);
      const key = runtimeKey(path);
      const cached = await cache.match(key);
      if (cached) return cached;
      const response = await loadFile(path);
      await cache.put(key, response.clone()).catch(() => {});
      return response;
    })());
  } else if (path.startsWith('onnx/')) {
    event.respondWith((async () => {
      const cache = await caches.open(modelCache);
      const cached = await cache.match(event.request);
      if (cached) return cached;
      const response = await fetch(event.request);
      if (response.status === 200 && !response.redirected) {
        const write = cache.put(event.request, response.clone()).catch(() => {});
        event.waitUntil(write);
      }
      return response;
    })());
  }
});
