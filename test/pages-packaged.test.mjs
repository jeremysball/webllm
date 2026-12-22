import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { extname, join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';
import { resolvePagesBase } from '../pages-base.mjs';

// Run after `npm run build` (see "test:workspace" in package.json for the
// build-then-test pattern). Re-run with WEBLLM_PAGES_BASE set for both the
// build and this test to cover the Pages /webllm/ mount; the built base
// must match the environment either way. That assertion is what catches
// the regression where the configured base was accepted but ignored.
const types = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json',
  '.webmanifest': 'application/manifest+json',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
};

test('packaged app loads its bundles and offline shell at the built base',
  { timeout: 180_000 }, async t => {
  const bundled = await readFile('public/index.bundled.html', 'utf8');
  const base = bundled.match(/<base href="([^"]+)">/)?.[1];
  assert.ok(base, 'built HTML carries a <base href>');
  assert.equal(base, resolvePagesBase(),
    'built base matches WEBLLM_PAGES_BASE');
  const expectedScripts = [...bundled.matchAll(
    /<script type="module" src="\.\/assets\/([^"]+)"><\/script>/g)]
    .map(match => match[1]);
  assert.equal(expectedScripts.length, 5);
  const release = bundled.match(
    /name="offline-release" content="([0-9a-f]{64})"/)?.[1];
  assert.ok(release);

  const staging = await mkdtemp(join(tmpdir(), 'webllm-pages-site.'));
  t.after(() => rm(staging, { recursive: true, force: true }));
  const siteDir = join(staging, '_site');
  const packaged = spawnSync(process.execPath,
    ['scripts/package-pages.mjs', siteDir], { encoding: 'utf8' });
  assert.equal(packaged.status, 0, packaged.stderr);

  // Serve the artifact at its real mount path, the way Pages serves the
  // repository path, with latest/index.html behind both latest spellings.
  const server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://localhost');
    if (!url.pathname.startsWith(base)) {
      response.writeHead(404).end();
      return;
    }
    let rel = url.pathname.slice(base.length);
    if (rel === '' || rel === 'latest' || rel === 'latest/') {
      rel = (rel === '' ? '' : 'latest/') + 'index.html';
    }
    if (rel.split('/').includes('..')) {
      response.writeHead(404).end();
      return;
    }
    try {
      const body = await readFile(join(siteDir, rel));
      response.writeHead(200, {
        'Content-Type': types[extname(rel)] ?? 'application/octet-stream',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
        ...(rel.endsWith('index.html') || rel === 'sw.js'
          ? { 'Cache-Control': 'no-cache' } : {}),
      }).end(body);
    } catch {
      response.writeHead(404).end();
    }
  }).listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  const origin = `http://127.0.0.1:${server.address().port}`;

  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  });
  t.after(() => browser.close());
  const context = await browser.newContext({ reducedMotion: 'reduce' });
  const page = await context.newPage();
  const requests = [];
  let scriptResponses = [];
  page.on('request', request => requests.push(request.url()));
  page.on('response', response => {
    const pathname = new URL(response.url()).pathname;
    if (pathname.startsWith(base + 'assets/') && pathname.endsWith('.js')) {
      scriptResponses.push([response.status(), response.url()]);
    }
  });

  const ready = () => page.waitForFunction(
    () => /^(App saved for offline use|Ready for offline use)/
      .test(document.querySelector('#offline-status')?.textContent ?? ''),
    null, { timeout: 90_000 });

  const response = await page.goto(origin + base,
    { waitUntil: 'domcontentloaded' });
  assert.equal(response.status(), 200);
  assert.equal(await page.evaluate(() => document.baseURI), origin + base);
  await ready();
  await page.locator('footer #built-time').waitFor();

  // Positive control first: every bundle the HTML names loaded at the base.
  for (const name of expectedScripts) {
    assert.ok(
      scriptResponses.some(([status, url]) =>
        status === 200 && url === `${origin}${base}assets/${name}`),
      `bundle ${name} loaded at ${base}`);
  }
  assert.ok(scriptResponses.length >= expectedScripts.length);
  assert.deepEqual(
    scriptResponses.filter(([status]) => status !== 200), []);
  if (base !== '/wllama/') {
    assert.deepEqual(requests.filter(url =>
      new URL(url).pathname.startsWith('/wllama/')), []);
  }

  const registration = await page.evaluate(async () => {
    const found = await navigator.serviceWorker.getRegistration();
    return { scope: found?.scope, script: found?.active?.scriptURL };
  });
  assert.equal(registration.scope, origin + base);
  assert.equal(registration.script, origin + base + 'sw.js');

  const manifest = await page.evaluate(async basePath => {
    const href = document.querySelector('link[rel=manifest]').href;
    const parsed = await (await fetch(href)).json();
    return {
      href,
      start: new URL(parsed.start_url, href).href,
      scope: new URL(parsed.scope, href).href,
      icons: parsed.icons.map(icon => new URL(icon.src, href).href),
      basePath,
    };
  }, base);
  assert.equal(manifest.href, origin + base + 'manifest.webmanifest');
  for (const url of [manifest.start, manifest.scope, ...manifest.icons]) {
    assert.ok(url.startsWith(origin + base), url);
  }

  // The latest/ copy of the same HTML resolves its bundles at the base too.
  scriptResponses = [];
  await page.goto(origin + base + 'latest',
    { waitUntil: 'domcontentloaded' });
  await page.locator('footer #built-time').waitFor();
  for (const name of expectedScripts) {
    assert.ok(
      scriptResponses.some(([status, url]) =>
        status === 200 && url === `${origin}${base}assets/${name}`),
      `latest bundle ${name} loaded at ${base}`);
  }
  assert.deepEqual(
    scriptResponses.filter(([status]) => status !== 200), []);

  // The saved shell serves the app offline at this base.
  await page.goto(origin + base, { waitUntil: 'domcontentloaded' });
  await ready();
  const local = page.locator('footer #built-time');
  const expectedTime = await local.innerText();
  await context.setOffline(true);
  await page.reload();
  await local.waitFor();
  assert.equal(await local.innerText(), expectedTime);
  const offlineRequests = [];
  page.on('request', request => offlineRequests.push(request.url()));
  const control = new URL('./__uncached-positive-control__', origin + base)
    .href;
  const result = await page.evaluate(url =>
    fetch(url, { cache: 'no-store' }).then(r => r.status, () => 'blocked'),
    control);
  assert.equal(result, 'blocked');
  assert.deepEqual(offlineRequests, [control]);
});
