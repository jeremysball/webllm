// Serve the built app, then run:
// WEBLLM_BROWSER_OMP_URL=<app URL> node scripts/probe-browser-omp.mjs
// WEBLLM_BROWSER_OMP_GGUF can supply the pinned GGUF instead of downloading it.
// CHROMIUM_PATH overrides the Playwright Chromium executable.
// OMP_CI_CHROMIUM_SANDBOX=1 requires the trusted loopback relay and local GGUF.
// WEBLLM_BROWSER_OMP_PROFILE=cpu-read checks stock CLI startup, then uses
// the CLI’s own tool and prompt options for a small real test turn.
import assert from 'node:assert/strict';
import {createHash, randomInt, randomUUID} from 'node:crypto';
import {once} from 'node:events';
import {createWriteStream} from 'node:fs';
import {mkdtemp, rm} from 'node:fs/promises';
import {createServer, request as requestHTTP} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {pipeline} from 'node:stream/promises';
import {chromium} from 'playwright-core';
import {models} from '../public/model-catalog.js';
import {
  armBoundedExit, closeContextVerified, closePageBounded, reapOwnedBounded, runBoundedSteps,
  descendantPids, openProbeModel, settleBound, snapshotChildPids,
} from './probe-browser-omp-bounded.mjs';

assert.ok(process.env.WEBLLM_BROWSER_OMP_URL, 'Set WEBLLM_BROWSER_OMP_URL to the already-built app URL');
const appURL = new URL(process.env.WEBLLM_BROWSER_OMP_URL);
assert.ok(/^https?:$/.test(appURL.protocol) && !appURL.username && !appURL.password, 'Invalid app URL');
const loopback = appURL.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(appURL.hostname);
const chromiumSandbox = process.env.OMP_CI_CHROMIUM_SANDBOX === '1';
const gguf = process.env.WEBLLM_BROWSER_OMP_GGUF || undefined;
if (chromiumSandbox) assert.ok(gguf && loopback && appURL.pathname === '/wllama/'
  && !appURL.search && !appURL.hash, 'Sandboxed smoke requires a loopback /wllama/ URL and a pinned local GGUF');
const profile = process.env.WEBLLM_BROWSER_OMP_PROFILE ?? 'stock';
assert.ok(profile === 'stock' || profile === 'cpu-read', 'Unknown OMP probe profile');
const model = models.find(({id}) => id === '0.9B/1B-Q4_K_M');
const sha256 = '78bff592aeba235c767c93a0bda5870d5a4a8dca21c2a2d502930dd3078c79f2';
const timeout = Number(process.env.WEBLLM_BROWSER_OMP_TIMEOUT_MS ?? 180_000);
assert.ok(Number.isSafeInteger(timeout) && timeout > 0,
  'WEBLLM_BROWSER_OMP_TIMEOUT_MS must be a positive integer');
const closeTimeout = Number(process.env.WEBLLM_BROWSER_OMP_CLOSE_TIMEOUT_MS ?? 15_000);
// The context teardown step adds 45_000 to this value; keep the sum
// inside the helper's timer limit (2^31-1).
assert.ok(Number.isSafeInteger(closeTimeout) && closeTimeout > 0
  && closeTimeout <= 2_147_483_647 - 45_000,
  'WEBLLM_BROWSER_OMP_CLOSE_TIMEOUT_MS must be a positive integer <= 2147433647');
const diagnosticTimeout = Number(process.env.WEBLLM_BROWSER_OMP_DIAGNOSTIC_TIMEOUT_MS ?? 5_000);
assert.ok(Number.isSafeInteger(diagnosticTimeout) && diagnosticTimeout > 0
  && diagnosticTimeout <= 2_147_483_647,
  'WEBLLM_BROWSER_OMP_DIAGNOSTIC_TIMEOUT_MS must be a positive integer <= 2147483647');
const modelPath = '/model.gguf';
const linuxAsset = /\/linux(?:[/?]|$)|webllm-terminal-assets|WebLLM-terminal-.*\.zip|\/(?:omp-guest-[^/]*\.js|libv86\.mjs|v86(?:-fallback)?\.wasm|seabios\.bin|vgabios\.bin|buildroot-bzimage[^/]*\.bin|omp-private\.initrd\.gz|terminal-layer\.gz)(?:\?|$)/i;
const cors = {'access-control-allow-origin': '*'};

async function listen(server) {
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return new URL(`http://127.0.0.1:${server.address().port}/`);
}

function stop(server) {
  return new Promise(resolve => {
    server.close(resolve);
    server.closeAllConnections();
  });
}

async function downloadModel(path) {
  const response = await fetch(model.url, {signal: AbortSignal.timeout(timeout)});
  assert.ok(response.status === 200 && new URL(response.url).protocol === 'https:',
    `Pinned K2 GGUF download failed: HTTP ${response.status}`);
  const hash = createHash('sha256');
  let bytes = 0;
  await pipeline(response.body, async function* (chunks) {
    for await (const chunk of chunks) {
      bytes += chunk.byteLength;
      assert.ok(bytes <= model.bytes, 'Pinned K2 GGUF download is too large');
      hash.update(chunk);
      yield chunk;
    }
  }, createWriteStream(path, {flags: 'wx', mode: 0o600}));
  assert.equal(bytes, model.bytes, 'Incorrect K2 GGUF download size');
  assert.equal(hash.digest('hex'), sha256, 'Downloaded K2 GGUF does not match the pinned artifact');
}

async function serveModel(path, verifiedDownload) {
  const file = await openProbeModel(path, verifiedDownload);
  try {
    assert.equal((await file.stat()).size, model.bytes, 'Incorrect K2 GGUF size');
    if (!verifiedDownload) {
      const hash = createHash('sha256');
      for await (const chunk of file.createReadStream({autoClose: false})) hash.update(chunk);
      assert.equal(hash.digest('hex'), sha256, 'K2 GGUF does not match the pinned artifact');
    }
    const server = createServer((request, response) => serveModelRange(file, request, response));
    const url = new URL(modelPath, await listen(server));
    return {url, async stop() {
      try { await stop(server); }
      finally { await file.close(); }
    }};
  } catch (error) {
    await file.close();
    throw error;
  }
}

function serveModelRange(file, request, response) {
  const headers = {
    ...cors,
    'access-control-allow-headers': 'range, if-range',
    'access-control-allow-methods': 'GET, HEAD, OPTIONS',
    'access-control-expose-headers': 'content-range, etag',
    'cross-origin-resource-policy': 'cross-origin',
    'accept-ranges': 'bytes',
    etag: `"${sha256}"`,
  };
  if (request.url !== modelPath) return response.writeHead(404, headers).end();
  if (request.method === 'OPTIONS') return response.writeHead(204, headers).end();
  if (request.method !== 'GET' && request.method !== 'HEAD') return response.writeHead(405, headers).end();
  const range = request.headers.range;
  const match = range?.match(/^bytes=(\d+)-(\d*)$/);
  const start = match ? Number(match[1]) : 0;
  const end = match?.[2] ? Math.min(Number(match[2]), model.bytes - 1) : model.bytes - 1;
  if ((range && !match) || start > end) {
    return response.writeHead(416, {...headers, 'content-range': `bytes */${model.bytes}`}).end();
  }
  if (match) headers['content-range'] = `bytes ${start}-${end}/${model.bytes}`;
  response.writeHead(match ? 206 : 200, {
    ...headers, 'content-type': 'application/octet-stream', 'content-length': end - start + 1,
  });
  if (request.method === 'HEAD') return response.end();
  void pipeline(file.createReadStream({start, end, autoClose: false}), response)
    .catch(error => response.destroy(error));
}

// Chromium proxies even implicit loopback destinations. Workers and service
// workers cannot bypass the observer by skipping Playwright request routes.
async function allowlistedProxy(modelURL, controls) {
  const pending = new Set();
  const denied = new Set();
  let online = true;
  const server = createServer((incoming, outgoing) => {
    let target;
    try { target = new URL(incoming.url); }
    catch { return outgoing.writeHead(403).end(); }
    if (target.protocol !== 'http:' || target.username || target.password
      || (target.origin !== appURL.origin && target.href !== modelURL.href)
      || !['GET', 'HEAD', 'OPTIONS'].includes(incoming.method)) {
      if (controls.includes(target.href)) denied.add(target.href);
      return outgoing.writeHead(403).end();
    }
    if (!online) return outgoing.writeHead(503).end();
    const headers = {...incoming.headers, host: target.host};
    delete headers['proxy-connection'];
    delete headers['proxy-authorization'];
    const upstream = requestHTTP(target, {method: incoming.method, headers, agent: false}, response => {
      outgoing.writeHead(response.statusCode, response.headers);
      response.on('error', error => outgoing.destroy(error));
      response.pipe(outgoing);
    });
    pending.add(upstream);
    upstream.once('close', () => pending.delete(upstream));
    upstream.on('error', () => {
      if (outgoing.headersSent) outgoing.destroy();
      else outgoing.writeHead(502).end();
    });
    outgoing.on('close', () => upstream.destroy());
    upstream.end();
  });
  const rejectTunnel = (_request, socket) => socket.end('HTTP/1.1 403 Forbidden\r\nConnection: close\r\n\r\n');
  server.on('connect', rejectTunnel);
  server.on('upgrade', rejectTunnel);
  return {
    url: await listen(server), denied,
    cut() {
      online = false;
      for (const upstream of pending) upstream.destroy();
    },
    stop: () => stop(server),
  };
}

const requests = new Set();
const workers = [];
const errors = [];
const diagnostics = [];
const network = {trustedProxy: loopback, deniedExternal: false, deniedOtherLoopback: false,
  originBefore: null, originCutoff: null, originAfter: null};
let scratch, localModel, proxy, context, page;
let browserRoots = [];
let browserDescendants = [];
let browserLaunchAttempted = false;
let primaryError;
let teardownFailures = [];
try {
  scratch = await mkdtemp(join(tmpdir(), 'webllm-omp-probe-'));
  const modelFile = gguf ?? join(scratch, 'pinned-k2.gguf');
  if (!gguf) await downloadModel(modelFile);
  localModel = await serveModel(modelFile, !gguf);
  const nonce = randomUUID();
  const controls = [`http://probe-denied.invalid/${nonce}`, `http://127.0.0.1:65534/${nonce}`];
  if (loopback) proxy = await allowlistedProxy(localModel.url, controls);
  // Use a disposable normal profile so OPFS gets the normal browser quota.
  const childrenBeforeBrowser = await snapshotChildPids();
  browserLaunchAttempted = true;
  try {
    context = await chromium.launchPersistentContext(join(scratch, 'profile'), {
      executablePath: process.env.CHROMIUM_PATH,
      chromiumSandbox,
      args: proxy ? [
        `--proxy-server=${proxy.url.origin}`,
        '--proxy-bypass-list=<-loopback>',
        '--host-resolver-rules=EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE [::1], MAP * ~NOTFOUND',
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
        '--disable-quic',
      ] : [],
      viewport: {width: 1440, height: 960},
    });
  } finally {
    browserRoots = (await snapshotChildPids())
      .filter(record => !childrenBeforeBrowser.some(before => before.pid === record.pid));
    browserDescendants = await descendantPids(browserRoots);
  }
  console.error('Browser OMP probe: owned browser pids ' +
    (browserRoots.map(record => record.pid).join(' ') || '(none discovered)'));
  context.setDefaultNavigationTimeout(timeout);
  context.on('request', request => requests.add(request.url()));
  // Redirect just the pinned artifact transport. The browser still downloads,
  // stores, loads and runs the model through its production path.
  await context.route(model.url, route => route.fulfill({status: 302, headers: {
    ...cors, location: localModel.url.href,
  }}));
  await context.route(model.url.replace('/resolve/', '/raw/'), route => route.fulfill({
    headers: cors, contentType: 'text/plain',
    body: `version https://git-lfs.github.com/spec/v1\noid sha256:${sha256}\nsize ${model.bytes}\n`,
  }));

  page = context.pages()[0] ?? await context.newPage();
  const observer = await context.newPage();
  const cdp = await context.newCDPSession(observer);
  await cdp.send('Network.enable');
  await cdp.send('Network.setBypassServiceWorker', {bypass: true});
  if (proxy) {
    for (const target of controls) {
      assert.equal((await observer.goto(target)).status(), 403, `Browser reached forbidden origin: ${target}`);
      assert.ok(proxy.denied.has(target), `Origin was not rejected by the trusted proxy: ${target}`);
    }
    network.deniedExternal = network.deniedOtherLoopback = true;
  }

  const file = 'smoke-input.txt';
  const marker = `kiln-panda-${randomInt(100_000, 1_000_000)}`;
  page.on('pageerror', error => errors.push(error.message));
  context.on('requestfailed', request => {
    diagnostics.push(`Request failed: ${request.url()} ${request.failure()?.errorText}`);
  });
  context.on('response', response => {
    if (response.status() >= 400) {
      diagnostics.push(`HTTP ${response.status()}: ${response.url()}`);
    }
  });
  page.on('console', message => {
    if (message.type() === 'error') diagnostics.push(message.text());
    if (message.text().startsWith('OMP probe phase:')) console.error(message.text());
  });
  page.on('worker', worker => {
    const url = worker.url();
    workers.push(page.evaluate(async workerURL => {
      if (!workerURL.startsWith('blob:')) return /v86|omp-guest/.test(workerURL);
      const body = await fetch(workerURL).then(response => response.text());
      return /\bimport\s*\{\s*V86\s*\}|\bnew\s+V86\s*\(/.test(body);
    }, url).then(linuxVM => ({url, linuxVM}), error => ({url, error: error.message})));
  });
  await page.addInitScript(({file, marker, origin}) => {
    if (location.origin !== origin) return;
    // Observe native chunks and bridge metadata without consuming either
    // stream. The only changes for the scaled test are upstream CLI flags.
    if (window === window.top) {
      window.ompProbe = {scaled: false, turns: [], starts: []};
      const parse = JSON.parse;
      JSON.parse = function (text, reviver) {
        const value = parse.call(this, text, reviver);
        if (typeof text !== 'string' ||
            (!text.includes('"prompt_progress"') && !text.includes('"choices"'))) {
          return value;
        }
        const turn = window.ompProbe.turns.at(-1);
        if (!turn) return value;
        for (const chunk of Array.isArray(value) ? value : [value]) {
          const progress = chunk?.prompt_progress;
          if (progress) {
            const {processed, total, cache} = progress;
            if (turn.processed === undefined || processed === total ||
                processed >= turn.processed + 256) {
              turn.processed = processed;
              console.log(`OMP probe phase: native prefill ${processed}/${total} (cache ${cache})`);
            }
          } else if (!turn.generated && chunk?.choices?.some(({delta}) =>
            delta?.content || delta?.tool_calls?.length)) {
            turn.generated = true;
            console.log('OMP probe phase: first generated content or tool delta');
          }
          if (!turn.toolDelta && chunk?.choices?.some(({delta}) => delta?.tool_calls?.length)) {
            turn.toolDelta = true;
            console.log('OMP probe phase: native K2 emitted a tool call');
          }
        }
        return value;
      };
    }
    const post = MessagePort.prototype.postMessage;
    MessagePort.prototype.postMessage = function (data, ...transfer) {
      const probe = window.top.ompProbe;
      if (probe && window === window.top && data?.type === 'start' &&
          data.value?.entry?.startsWith('node_modules/@oh-my-pi/pi-coding-agent/')) {
        probe.starts.push([...data.value.args]);
        const mounted = data.value.files.get(`workspace/${file}`);
        probe.stagedMarker = typeof mounted === 'string' ? mounted.trim() :
          mounted && new TextDecoder().decode(mounted).trim();
        if (probe.scaled) {
          data = {...data, value: {...data.value, args: [
            ...data.value.args, '--no-tools', '--tools', 'read', '--no-title',
            '--no-judge', '--no-spotlight',
            '--system-prompt', 'Call read before writing any text. After the tool result, ' +
              'reply REPORT followed by the exact file text.',
          ]}};
        }
      } else if (probe && data?.type === 'model' &&
          data.request?.url === 'https://webllm-model.invalid/v1/chat/completions') {
        const request = JSON.parse(new TextDecoder().decode(data.request.body));
        const tools = request.tools?.map(({function: fn}) => fn.name) ?? [];
        const toolResult = request.messages?.some(({role, content}) =>
          role === 'tool' && JSON.stringify(content).includes(marker)) ?? false;
        const lastTool = request.messages.findLast(message => message.role === 'tool');
        const turn = {tools, toolResult};
        if (lastTool && !toolResult) {
          const details = JSON.stringify(lastTool.content).slice(0, 400);
          turn.toolError = `Read did not return the staged marker: ${details}`;
          console.log(`OMP probe phase: ${turn.toolError}`);
        }
        probe.turns.push(turn);
        console.log(`OMP probe phase: CLI requested local K2 completion (tools ${tools.length}, ` +
          `project read result ${toolResult ? 'present' : 'not present'})`);
      } else if (probe && data?.status && Array.isArray(data.headers) &&
          data.headers.some(([key, value]) => key === 'content-type' &&
            value.startsWith('text/event-stream'))) {
        const turn = probe.turns.at(-1);
        if (turn && !turn.headers) {
          turn.headers = data.status;
          console.log(`OMP probe phase: model bridge sent SSE headers HTTP ${data.status}`);
        }
      }
      return post.call(this, data, ...transfer);
    };

    // Headless Chromium cannot drive the OS picker. The app still receives
    // a real directory handle and performs its normal permission-bound read.
    window.showDirectoryPicker = async () => {
      const root = await navigator.storage.getDirectory();
      const project = await root.getDirectoryHandle('omp-smoke-project', {create: true});
      const handle = await project.getFileHandle(file, {create: true});
      const writer = await handle.createWritable();
      await writer.write(`${marker}\n`);
      await writer.close();
      return project;
    };
  }, {file, marker, origin: appURL.origin});

  await page.goto(appURL.href);
  await page.waitForFunction(() => Boolean(navigator.serviceWorker.controller),
    undefined, {timeout});
  await page.locator('#terminal-tab').click();
  assert.equal(await page.locator('#terminal-mode-omp').isChecked(), true,
    'Browser OMP was not the default terminal mode');
  await page.locator('#terminal-project').click();
  await page.waitForFunction(() =>
    document.querySelector('#folder-status')?.textContent.includes('omp-smoke-project'));
  await page.locator('#terminal-device').selectOption('cpu');
  console.error('Browser OMP probe: preparing K2 Q4 on CPU');
  const {quota} = await page.evaluate(() => navigator.storage.estimate());
  console.error(`Browser OMP probe: OPFS quota reports ${quota} bytes`);
  await page.locator('#terminal-prepare').click();
  await page.waitForFunction(() => {
    const text = document.querySelector('#terminal-model-status')?.textContent;
    return text && /ready for OMP|unavailable/i.test(text) && text;
  }, undefined, {timeout});
  assert.equal((await page.locator('#terminal-model-status').textContent()).trim(),
    'K2 Q4 is ready for OMP.');
  const reachOrigin = async () => {
    const target = new URL(`browser-omp-probe-uncached-${randomUUID()}`, appURL);
    try {
      return (await observer.goto(target.href)).status();
    } catch (error) {
      if (error.message.includes('net::ERR_INTERNET_DISCONNECTED')) return null;
      throw error;
    }
  };
  network.originBefore = await reachOrigin();
  if (proxy) {
    assert.equal(network.originBefore, 404, 'Fresh observer did not reach the app origin before handoff');
    proxy.cut();
    network.originCutoff = await reachOrigin();
    assert.equal(network.originCutoff, 503, 'Trusted proxy did not cut app origin forwarding');
  } else assert.ok(network.originBefore !== null, 'App origin unreachable before handoff');
  // Keep Chromium offline as well as cutting origin forwarding. The observer
  // bypasses the app worker, so its failure cannot be a cached mock response.
  await context.setOffline(true);
  network.originAfter = await reachOrigin();
  assert.equal(network.originAfter, null, 'App origin still reachable at handoff');
  // The offline assertions above are already recorded. A close that never
  // answers must not stall the probe before CLI launch: bound it, report
  // it, and let the verified final teardown reap the owned browser if
  // the page is still open.
  const observerClose = await closePageBounded(observer, closeTimeout);
  if (observerClose.status === 'fulfilled') {
    console.error('Browser OMP probe: observer page closed');
  } else {
    console.error(`Browser OMP probe: observer close ${observerClose.status} within ${closeTimeout}ms` +
      `${observerClose.error ? `: ${observerClose.error.message}` : ''}; continuing to CLI launch`);
  }

  const start = page.locator('#omp-trust-start');
  const stop = page.locator('#terminal-omp-stop');
  const input = page.locator('#terminal-omp-screen .xterm-helper-textarea');
  async function launch() {
    await start.waitFor({state: 'visible'});
    assert.equal(await start.isEnabled(), false, 'Start OMP must require consent');
    await page.locator('#omp-trust-accept').check();
    await start.click();
    const ready = await page.waitForFunction(() => {
      const status = document.querySelector('#status');
      if (status?.hasAttribute('data-error')) return status.textContent.trim();
      return status?.textContent.trim() === 'OMP is running.' &&
        document.querySelector('#terminal-omp-screen .xterm-rows')
          ?.textContent.trim() && 'ready';
    }, undefined, {timeout});
    assert.equal(await ready.jsonValue(), 'ready', 'OMP did not become interactive');
    await input.focus();
  }
  console.error('Browser OMP probe: starting the stock CLI in xterm');
  await launch();
  console.error('Browser OMP probe: invoking /hotkeys');

  const rows = page.locator('#terminal-omp-screen .xterm-rows');
  await page.keyboard.type('/hotkeys');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() =>
    /Keyboard shortcuts/i.test(document.querySelector(
      '#terminal-omp-screen .xterm-rows')?.textContent ?? ''),
  undefined, {timeout});
  const slash = (await rows.textContent()).match(/Keyboard shortcuts/i)?.[0];
  assert.ok(slash, 'The real CLI did not display its keyboard shortcuts');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() =>
    !/Keyboard shortcuts/i.test(document.querySelector(
      '#terminal-omp-screen .xterm-rows')?.textContent ?? ''),
  undefined, {timeout});
  const ask = async text => {
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  };
  if (profile === 'cpu-read') {
    await stop.click();
    await page.evaluate(() => { window.ompProbe.scaled = true; });
    console.error('Browser OMP probe: starting the upstream read-only test profile');
    await launch();
  }
  console.error(`Browser OMP probe: asking K2 to read ${file}`);
  assert.equal(await page.evaluate(() => window.ompProbe.stagedMarker), marker,
    'The CLI did not receive the selected project file');
  await ask(profile === 'cpu-read' ? `Call the read tool with path ${file}.` :
    `Use your tool to open ${file} and tell me its exact contents.`);
  const evidence = await page.waitForFunction(file => {
    const status = document.querySelector('#status');
    if (status?.hasAttribute('data-error')) {
      return {error: status.textContent.trim()};
    }
    const rows = document.querySelector('#terminal-omp-screen .xterm-rows');
    if (!rows) return false;
    const turns = window.ompProbe.turns;
    const wrongTool = turns.at(-1)?.toolError;
    if (wrongTool) return {error: wrongTool};
    const escaped = file.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const readLabel = new RegExp(
      `(?:\\bRead\\s+|[✓✔]\\s+)(?:/?[A-Za-z0-9._-]+/|\\./)?${escaped}\\b`);
    const read = [...rows.children].map(row => row.textContent).find(line =>
      !line.includes('✘') && readLabel.test(line));
    // The completion after Read contains the actual tool result. The exact
    // follow-up prose or when K2 finishes writing it is not part of this test.
    return read && turns.some(turn => turn.toolResult) && {read: read.trim()};
  }, file, {timeout});
  const {read, error} = await evidence.jsonValue();
  assert.ifError(error);
  assert.ok(read, 'Missing the successful CLI read in xterm');

  await stop.click();
  await start.waitFor({state: 'visible'});
  assert.equal(await start.isEnabled(), false, 'Fresh OMP consent was not required');
  assert.ok([...requests].some(url =>
    new URL(url).pathname.endsWith('/runbun/omp-cli/manifest.json')),
  'Stock OMP CLI manifest request not observed');
  assert.ok(requests.has(model.url), 'Pinned K2 GGUF request not observed');
  assert.ok([...requests].some(url => /\/runtime\/wasm\/wllama\.wasm(?:\?|$)/.test(url)),
    'Wllama WASM request not observed');
  assert.deepEqual(errors, [], 'Uncaught page errors');
  assert.deepEqual([...requests].filter(url => linuxAsset.test(url)), [], 'Linux asset requests');
  const observedWorkers = await Promise.all(workers);
  assert.ok(observedWorkers.length > 0, 'No runtime workers observed');
  assert.deepEqual(observedWorkers.filter(({linuxVM, error}) => linuxVM || error), [],
    'Linux VM worker or unclassified worker');
  const {linuxPackages, cacheURLs} = await page.evaluate(async () => {
    const cacheURLs = (await Promise.all((await caches.keys()).map(async cache =>
      (await (await caches.open(cache)).keys()).map(request => request.url)))).flat();
    const name = 'webllm-terminal-packages';
    if (!(await indexedDB.databases()).some(db => db.name === name)) {
      return {linuxPackages: 0, cacheURLs};
    }
    const linuxPackages = await new Promise((resolve, reject) => {
      const open = indexedDB.open(name);
      open.onerror = () => reject(open.error);
      open.onsuccess = () => {
        const db = open.result;
        const transaction = db.transaction('packages');
        const count = transaction.objectStore('packages').count();
        count.onsuccess = () => resolve(count.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.oncomplete = transaction.onabort = () => db.close();
      };
    });
    return {linuxPackages, cacheURLs};
  });
  assert.equal(linuxPackages, 0, 'The Linux package store should be empty');
  assert.deepEqual(cacheURLs.filter(url => linuxAsset.test(url)), [], 'Cached Linux assets');
  await page.locator('#terminal-mode-linux').check();
  assert.equal(await page.locator('#terminal-linux').isVisible(), true,
    'Linux was not available as an explicit mode');
  assert.equal(await start.isVisible(), false, 'Linux showed Browser OMP controls');
  const phases = await page.evaluate(() => window.ompProbe);
  assert.deepEqual(phases.starts, Array.from({length: profile === 'stock' ? 1 : 2},
    () => ['--model', 'browser-k2/k2']), 'Unexpected shipped CLI launch arguments');
  if (profile === 'cpu-read') {
    assert.deepEqual(phases.turns[0]?.tools, ['read'], 'Scaled profile must offer read alone');
  }
  assert.ok(phases.turns.some(turn => turn.toolDelta), 'K2 did not generate a real tool call');
  console.log(JSON.stringify({profile, model: model.name, backend: 'cpu', file, slash,
    read, exactToolResult: marker, inference: phases.turns, linuxPackages, linuxAssetRequests: 0,
    linuxVMWorkers: 0, modelIntegrity: {sha256, bytes: model.bytes, source: gguf ? 'local' : 'download'},
    network}, null, 2));
} catch (error) {
  primaryError = error;
  if (page && !page.isClosed()) {
    const diagnostic = async (label, work, fallback) => {
      const settled = await settleBound(work, diagnosticTimeout);
      if (settled.status === 'timeout') {
        console.error(`Browser OMP probe: diagnostic ${label} timed out after ${diagnosticTimeout}ms`);
      }
      return settled.status === 'fulfilled' ? settled.value : fallback;
    };
    const details = await diagnostic('panel', () => page.evaluate(() => [
      '#offline-status', '#offline-detail', '#terminal-model-status', '#status',
    ].map(id => `${id}: ${document.querySelector(id)?.textContent.trim()}`).join('\n')),
      'Terminal panel not available');
    const progress = await diagnostic('model-transfer',
      () => page.locator('#terminal-model-transfer').evaluate(
        element => `${element.value} / ${element.max}`),
      'Model transfer unavailable');
    const rows = await diagnostic('terminal-rows',
      () => page.locator('#terminal-omp-screen .xterm-rows > div').allTextContents(), []);
    console.error(`${details}\nModel transfer: ${progress}\n${rows.join('\n')}` +
      `\n${[...errors, ...diagnostics].join('\n')}`);
  }
} finally {
  const step = (label, timeoutMs, run, extra = {}) => ({
    label, timeoutMs, run, ...extra,
    onSettled: record => console.error(
      `Browser OMP probe: teardown ${record.label} ${record.status}` +
      `${record.error ? `: ${record.error.message}` : ''}`),
  });
  let scratchSafe = false;
  const teardown = await runBoundedSteps([
    step('context close', closeTimeout + 45_000, async () => {
      const result = await closeContextVerified(context, browserRoots, {
        closeMs: closeTimeout, termMs: 5_000, killMs: 10_000, reapedMs: 10_000,
        launchAttempted: browserLaunchAttempted, extraTargets: browserDescendants,
      });
      scratchSafe = result.ok;
      if (!result.trackedClosed) {
        throw new Error(`browser context or recorded processes did not close ` +
          `(graceful=${result.graceful.status}, ownership=${result.ownership}, survivors=` +
          `${result.survivors.map(record => record.pid).join(' ') || 'none'})`);
      }
    }, {graceMs: 30_000}),
    step('proxy stop', closeTimeout, () => proxy?.stop(), {graceMs: 10_000}),
    step('local model stop', closeTimeout, () => localModel?.stop(), {graceMs: 10_000}),
    step('scratch removal', closeTimeout, () => {
      if (scratchSafe && scratch) return rm(scratch, {recursive: true, force: true});
    }, {graceMs: 30_000, requiresOk: ['context close']}),
  ]);
  // If the context step did not complete ok (timed out, possibly
  // abandoned while cleanup was still pending), clean up the recorded
  // processes within a separate budget before any forced exit
  // below can cut late reaping short. This never awaits the stuck
  // step itself; terminateOwnedPids works only on pid records.
  const contextRecord = teardown.results.find(record => record.label === 'context close');
  if (contextRecord && contextRecord.status !== 'fulfilled') {
    const emergency = await reapOwnedBounded(browserRoots, {
      termMs: 5_000, killMs: 10_000, budgetMs: 45_000, extraTargets: browserDescendants,
    });
    console.error('Browser OMP probe: teardown context emergency reap ' +
      `${emergency.recordedGone ? 'recorded processes gone' : emergency.status} ownership=${emergency.ownership} ` +
      `roots=${browserRoots.map(record => record.pid).join(' ') || 'none'} ` +
      `survivors=${emergency.survivors.map(record => record.pid).join(' ') || 'none'}`);
    if (!emergency.recordedGone) {
      teardown.failures.push({
        label: 'context emergency reap',
        status: emergency.status === 'fulfilled' ? 'rejected' : emergency.status,
        error: new Error('could not verify recorded browser processes gone after emergency cleanup'),
      });
    }
  }
  if (scratch && (!scratchSafe || contextRecord?.status !== 'fulfilled')) {
    console.error(`Browser OMP probe: retained scratch at ${scratch} (browser ownership unknown)`);
  }
  if (teardown.failures.length > 0) {
    console.error('Browser OMP probe: teardown incomplete: ' +
      teardown.failures.map(failure => failure.label).join(', '));
  }
  teardownFailures = teardown.failures;
}
// Bound process exit itself: if abandoned teardown work retains a
// handle (held-open server, stuck pipe), force exit after a grace
// window; if the loop drains first, natural exit wins. This is not
// evidence that browser processes exited.
armBoundedExit(primaryError || teardownFailures?.length > 0 ? 1 : 0);
if (primaryError) throw primaryError;
if (teardownFailures?.length > 0) {
  throw new Error('Browser OMP probe teardown incomplete: ' +
    teardownFailures.map(failure => `${failure.label} (${failure.status})`).join(', '));
}
