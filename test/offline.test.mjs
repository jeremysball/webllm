import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const transferDelay = Number(process.env.OFFLINE_TRANSFER_MS || 1800);
test('interrupted saves resume, slow transfers report bytes, and Linux boots after a cold offline reload', { timeout: 100_000 + transferDelay }, async (t) => {
  const server = spawn(process.execPath, ['server.mjs'], { env: { ...process.env, PORT: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => server.kill());
  const [address] = await once(server.stdout, 'data');
  const upstream = `http://${String(address).match(/127\.0\.0\.1:\d+/)[0]}`;
  // Pin the served release so a concurrent publication cannot stage an unrelated update.
  const entrypoints = new Map(await Promise.all(['/wllama/', '/wllama/sw.js'].map(async path => {
    const res = await fetch(upstream + path);
    assert.ok(res.ok);
    return [path, { headers: Object.fromEntries(res.headers), body: await res.text() }];
  })));
  let runtimeAvailable = false;
  let shellAvailable = false;
  let hostAvailable = true;
  let offerUpdate = false;
  const requests = [];
  const host = createServer((incoming, response) => {
    const url = new URL(incoming.url, upstream);
    requests.push(url.pathname);
    if (!hostAvailable) {
      response.destroy();
      return;
    }
    if (url.pathname === '/other') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end('<title>Other app</title>');
      return;
    }
    if (url.pathname === '/outer-sw.js') {
      response.writeHead(200, { 'Content-Type': 'text/javascript' })
        .end("self.addEventListener('activate', e => e.waitUntil(self.clients.claim()));");
      return;
    }
    if (!shellAvailable && url.pathname === '/wllama/icon-512.png') {
      response.writeHead(503).end();
      return;
    }
    if (!runtimeAvailable && url.pathname === '/wllama/runtime/wasm/wllama.wasm') {
      response.writeHead(503).end();
      return;
    }
    const entry = entrypoints.get(url.pathname);
    if (entry) {
      let body = entry.body;
      if (offerUpdate) {
        body = body.replace(/((?:offline-release" content=|const release = )")[a-f0-9]{64}"/, '$1' + 'f'.repeat(64) + '"');
        // This update requires a different runtime binary.
        body = body.replace(/("runtime\/wasm\/wllama\.wasm":\{"bytes":\d+,"hash":")[a-f0-9]{64}/, '$1' + '0'.repeat(64));
      }
      response.writeHead(200, entry.headers).end(body);
      return;
    }
    const proxy = request(url, { method: incoming.method }, (upstreamResponse) => {
      response.writeHead(upstreamResponse.statusCode, upstreamResponse.headers);
      if (url.pathname.endsWith('/ort-wasm-simd-threaded.jsep.wasm')) {
        response.flushHeaders();
        const chunks = [];
        upstreamResponse.on('data', chunk => chunks.push(chunk));
        upstreamResponse.on('end', async () => {
          const file = Buffer.concat(chunks);
          const step = Math.ceil(file.length / 8);
          for (let offset = 0; offset < file.length; offset += step) {
            await new Promise(resolve => setTimeout(resolve, transferDelay / 8));
            if (response.destroyed) return;
            response.write(file.subarray(offset, offset + step));
          }
          response.end();
        });
      } else upstreamResponse.pipe(response);
    });
    proxy.on('error', () => response.destroy());
    response.on('close', () => proxy.destroy());
    proxy.end();
  }).listen(0, '127.0.0.1');
  t.after(() => host.close());
  await once(host, 'listening');
  const url = `http://127.0.0.1:${host.address().port}/wllama/`;
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const context = await browser.newContext();
  const page = await context.newPage();
  // A PWA at the Funnel root can already control the first navigation to /wllama/.
  await page.goto(new URL('/other', url).href);
  await page.evaluate(() => navigator.serviceWorker.register('/outer-sw.js'));
  await page.waitForFunction(() => navigator.serviceWorker.controller?.scriptURL.endsWith('/outer-sw.js'));
  await page.addInitScript(() => {
    window.offlineProgress = [];
    addEventListener('DOMContentLoaded', () => {
      const status = document.querySelector('#offline-status');
      new MutationObserver(() => {
        if (status.textContent.startsWith('Saving offline files ·')) window.offlineProgress.push(status.textContent);
      }).observe(status, { childList: true });
    });
  });
  await page.goto(url);
  // The status lives in the (initially closed) App status panel; wait
  // on its text, then open the panel as a user would to act on it.
  await page.waitForFunction(() =>
    document.querySelector('#offline-status')?.textContent
      .startsWith('Offline setup paused'));
  await page.getByRole('button', {name: 'Settings'}).first().click();
  await page.locator('#app-status > summary').click();
  const shellRequests = requests.filter(path => path.endsWith('/icon-192.png')).length;
  shellAvailable = true;
  await page.getByRole('link', { name: 'Retry' }).click();
  const partial = () => page.waitForFunction(() => document.querySelector('#offline-status')?.textContent.startsWith('App saved. Offline files incomplete'), null, { timeout: transferDelay + 20_000 });
  await partial();
  // Details are on demand now: hidden until the user asks, never
  // auto-revealed by a background failure/retry.
  assert.equal(await page.locator("#offline-detail").isHidden(), true);
  await page.getByRole('link', { name: 'Details' }).click();
  assert.match(await page.locator("#offline-detail").textContent(), /wllama.wasm.*503/);
  assert.doesNotMatch(await page.locator("#offline-status").textContent(), /wllama.wasm.*503/);
  assert.equal(requests.filter(path => path.endsWith('/icon-192.png')).length, shellRequests);
  assert.ok(await page.evaluate(() => new Set(window.offlineProgress).size >= 2));
  assert.ok(requests.includes('/wllama/runtime/wasm/wllama.wasm'));
  assert.ok(!requests.some(path => path.startsWith('/wllama/linux/')));
  hostAvailable = false;
  await context.setOffline(true);
  await page.reload();
  await partial();
  assert.ok(await page.getByRole('heading', { name: 'Chat', exact: true }).isVisible());
  await page.getByRole('textbox', { name: 'Message' }).fill('Chat draft while offline');
  runtimeAvailable = hostAvailable = true;
  await context.setOffline(false);
  await page.evaluate(() => dispatchEvent(new Event('online')));
  await page.waitForFunction(() => document.querySelector('#offline-status')?.textContent.startsWith('App saved for offline use'));
  const savedPaths = await page.evaluate(async () => {
    const keys = await Promise.all((await caches.keys()).map(async (name) => (await caches.open(name)).keys()));
    return keys.flat().map(({ url }) => new URL(url).pathname);
  });
  assert.ok(!savedPaths.some(path => path.startsWith('/wllama/linux/')));
  assert.ok(savedPaths.includes('/wllama/runtime/ort-wasm-simd-threaded.jsep.wasm'));
  assert.equal(requests.filter(path => path.endsWith('jsep.wasm')).length, 1);
  // Model weights are never precached by the SW: they are provisioned
  // in-browser via Prepare (folder/mirror) into the model cache.
  assert.ok(!savedPaths.some((path) => path.startsWith('/wllama/onnx/')));
  assert.ok(!requests.some((path) => path.startsWith('/wllama/onnx/')));
  assert.ok(!requests.some((path) => path.endsWith('.weight')));
  assert.ok(!savedPaths.some((path) => path.endsWith('.weight')));

  // Boot optional Linux online first to cache the guest's actual files.
  // Requires the pinned guest bytes (Kit-restored; bzImage approval
  // pending) — without them the guest sections skip, the SW/cache
  // assertions above and below still run.
  const hasGuest = existsSync(new URL(
    '../public/linux/buildroot-bzimage68.bin', import.meta.url));
  const guestPath = savedPaths.find(path => /assets\/linux-worker-[A-Z0-9]+\.js$/.test(path));
  const warmGuest = !hasGuest ? undefined : await page.evaluate(async path => {
    const guest = new Worker(path, {type: 'module'});
    try {
      return await new Promise((resolve, reject) => {
        guest.onerror = event => reject(new Error(event.message));
        guest.onmessage = ({data}) => {
          if (data.phase === 'error') reject(new Error(data.message));
          if (data.phase === 'ready') guest.postMessage({type: 'run', command: 'uname -s'});
          if (data.type === 'result') resolve(data.result);
        };
        guest.postMessage({type: 'start', baseURL: new URL('./linux/', document.baseURI).href});
      });
    } finally { guest.terminate(); }
  }, guestPath);
  if (hasGuest) assert.deepEqual(warmGuest, {output: 'Linux', exitCode: 0});

  // An update with a missing runtime must leave the installed release usable.
  offerUpdate = true;
  runtimeAvailable = false;
  const failedUpdate = await page.evaluate(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    const original = navigator.serviceWorker.controller;
    const settled = new Promise((resolve) => registration.addEventListener('updatefound', () => {
      const worker = registration.installing;
      worker.addEventListener('statechange', () => {
        if (['installed', 'redundant'].includes(worker.state)) resolve(worker.state);
      });
    }, { once: true }));
    await registration.update();
    const state = await settled;
    return { state, sameController: navigator.serviceWorker.controller === original, waiting: Boolean(registration.waiting) };
  });
  assert.deepEqual(failedUpdate, { state: 'redundant', sameController: true, waiting: false });

  host.close();
  host.closeAllConnections();
  const exited = once(server, 'exit');
  server.kill();
  await exited;
  await page.close();
  const coldPage = await context.newPage();
  // A hard reload can have an active registration without a document controller.
  await coldPage.addInitScript(() => Object.defineProperty(navigator.serviceWorker, 'controller', { get: () => null }));
  await coldPage.goto(`${url}?offline=1`);
  await coldPage.reload();
  await coldPage.waitForFunction(() => document.querySelector('#offline-status')?.textContent.startsWith('App saved for offline use'));
  assert.equal(await coldPage.evaluate(() => crossOriginIsolated), true);
  if (!hasGuest) return;
  const result = await coldPage.evaluate(async path => {
    const guest = new Worker(path, { type: 'module' });
    try {
      return await new Promise((resolve, reject) => {
        guest.onerror = event => reject(new Error(event.message));
        guest.onmessage = ({data}) => {
          if (data.phase === 'error') reject(new Error(data.message));
          if (data.phase === 'ready') guest.postMessage({ type: 'run', command: 'uname -s' });
          if (data.type === 'result') resolve(data.result);
        };
        guest.postMessage({ type: 'start', baseURL: new URL('./linux/', document.baseURI).href });
      });
    } finally { guest.terminate(); }
  }, guestPath);
  assert.deepEqual(result, { output: 'Linux', exitCode: 0 });
});
