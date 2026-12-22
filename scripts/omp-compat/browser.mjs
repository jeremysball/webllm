import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join, resolve} from 'node:path';
import {parseArgs} from 'node:util';
import {chromium} from 'playwright-core';
import {buildBrowserFixture} from './browser-fixture.mjs';
import {startBrowserServer} from './browser-server.mjs';

const {values} = parseArgs({options: {
  'project-root': {type: 'string'}, url: {type: 'string'}, fixture: {type: 'string'},
  version: {type: 'string'}, report: {type: 'string'},
}});
const local = Boolean(values['project-root']);
assert.ok((local ? !values.url && !values.fixture : values.url && values.fixture) && values.version && values.report,
  'Usage: browser.mjs (--project-root <staged> | --url <loopback /wllama/ URL> --fixture <trusted JS>) --version <version> --report <file>');

const timeout = 22_000;
const linux = /\/linux(?:[/?]|$)|webllm-terminal-assets|WebLLM-terminal-.*\.zip|\/(?:omp-guest-[^/]*\.js|libv86\.mjs|v86(?:-fallback)?\.wasm|seabios\.bin|vgabios\.bin|buildroot-bzimage[^/]*\.bin|omp-private\.initrd\.gz|terminal-layer\.gz)(?:\?|$)/i;
const inference = /\.(?:gguf|onnx)(?:\?|$)|\/v1\/chat\/completions|\/wasm\/wllama\.wasm|\/onnx\/|\/onnx-int4\//i;
const generation = /\.(?:gguf|weight|q4)(?:\?|$)|\/v1\/chat\/completions|\/onnx\/weights\.json(?:\?|$)/i;
const report = {schemaVersion: 1, ok: false, upstreamVersion: values.version, phases: {}};
const recent = [];
const requests = new Set();
const pageModelRequests = new Set();
const workers = [];
const diagnostics = item => {
  recent.push(item.slice(0, 700));
  if (recent.length > 24) recent.shift();
};
let page, context, profile, server;
let phase = 'setup';

function step(name, evidence) {
  report.phases[name] = evidence;
  console.error(`Gate C ${name}: passed`);
}

try {
  const root = values['project-root'] && resolve(values['project-root']);
  if (root) server = await startBrowserServer({root, diagnostics});
  const url = server?.url ?? new URL(values.url);
  assert.ok(url.protocol === 'http:' && ['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname) &&
    url.pathname === '/wllama/' && !url.search && !url.hash && !url.username && !url.password,
  'Gate C accepts a loopback HTTP /wllama/ application URL');
  const toolSource = await readFile(new URL('browser-tools.js', import.meta.url), 'utf8');
  const fixtureSource = root ? await buildBrowserFixture(root) : await readFile(values.fixture, 'utf8');
  profile = await mkdtemp(join(tmpdir(), 'webllm-gate-c-'));
  context = await chromium.launchPersistentContext(profile, {
    executablePath: process.env.CHROMIUM_PATH,
    args: [
      ...(!local ? [
        `--proxy-server=${url.origin}`,
        `--proxy-bypass-list=<-loopback>;${url.host}`,
        '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      ] : []),
      '--host-resolver-rules=EXCLUDE 127.0.0.1, EXCLUDE localhost, EXCLUDE [::1], MAP * ~NOTFOUND',
    ],
    chromiumSandbox: process.env.OMP_CI_CHROMIUM_SANDBOX === '1',
    viewport: {width: 1280, height: 860},
  });
  context.setDefaultTimeout(timeout);
  context.on('request', request => {
    const url = request.url();
    requests.add(url);
    if (inference.test(url) && !request.serviceWorker()) pageModelRequests.add(url);
  });
  await context.route(target => /^https?:$/.test(target.protocol) && target.origin !== url.origin,
    route => route.abort());
  page = context.pages()[0] ?? await context.newPage();
  page.on('crash', () => diagnostics('Chromium page renderer crashed'));
  page.on('console', message => {
    if (message.type() === 'error' || message.type() === 'warning') diagnostics(message.text());
  });
  page.on('pageerror', error => diagnostics(error.message));
  const cdp = await context.newCDPSession(page);
  cdp.on('ServiceWorker.workerErrorReported', ({errorMessage}) => {
    if (errorMessage) diagnostics(`${errorMessage.sourceURL}:${errorMessage.lineNumber}: ${errorMessage.errorMessage}`);
  });
  await cdp.send('ServiceWorker.enable');
  context.on('requestfailed', request => diagnostics(`${request.failure()?.errorText} ${request.url()}`));
  context.on('response', response => {
    if (response.status() >= 400) diagnostics(`HTTP ${response.status()} ${response.url()}`);
  });
  page.on('worker', worker => {
    const workerURL = worker.url();
    const inspection = workerURL.startsWith('blob:') ?
      page.evaluate(async url => (await (await fetch(url)).text()), workerURL)
        .then(source => /\bimport\s*\{\s*V86\s*\}|\bnew\s+V86\s*\(/.test(source), error => {
          diagnostics(`Worker inspection: ${error.message}`);
          return null;
        }) : Promise.resolve(linux.test(workerURL));
    workers.push({url: workerURL, inspection});
  });

  async function install() {
    await page.evaluate(source => {
      const url = URL.createObjectURL(new Blob([source], {type: 'text/javascript'}));
      return import(url).then(fixture => { globalThis.gate = fixture; })
        .finally(() => URL.revokeObjectURL(url));
    }, fixtureSource);
  }
  async function navigate() {
    const response = await page.goto(url.href, {waitUntil: 'domcontentloaded'});
    assert.equal(response.status(), 200, 'The app document did not load');
    await page.waitForFunction(() => navigator.serviceWorker.controller && crossOriginIsolated);
    assert.equal(await page.locator('#terminal-mode-omp').isChecked(), true,
      'Browser OMP must be the default terminal mode');
    await install();
    return response;
  }
  async function launch(mode) {
    await page.evaluate(([mode, source]) => globalThis.gate.start(mode, source), [mode, toolSource]);
  }
  const rows = page.locator('#gate-browser-terminal .xterm-rows');
  const input = page.locator('#gate-browser-terminal .xterm-helper-textarea');
  const readRows = () => rows.textContent();
  async function waitForText(text, errorText = '') {
    await page.waitForFunction(({text, errorText}) => {
      const state = globalThis.gate?.observation;
      if (state?.exit && state.exit.code !== 0) throw new Error(`CLI ended: ${JSON.stringify(state.exit)}`);
      const displayed = document.querySelector('#gate-browser-terminal .xterm-rows')?.textContent ?? '';
      if (displayed.includes('Failed to load extension')) {
        throw new Error(displayed.match(/Failed to load extension.{0,250}/)?.[0]);
      }
      if (state?.modelRequests.length) throw new Error('Deterministic Gate C sent a model request');
      return displayed.includes(text) || (errorText && displayed.includes(errorText));
    }, {text, errorText});
    const displayed = await readRows();
    assert.ok(displayed.includes(text), `Missing ${text}: ${displayed.trim().slice(-1800)}`);
  }
  async function enter(text) {
    await input.focus();
    await page.keyboard.type(text);
    await page.keyboard.press('Enter');
  }
  async function ready() {
    await page.waitForFunction(() => {
      const state = globalThis.gate.observation;
      if (state.exit) throw new Error(`CLI exited before becoming interactive: ${JSON.stringify(state.exit)}`);
      return state.status === 'OMP is running.' &&
        document.querySelector('#gate-browser-terminal .xterm-rows')?.textContent.trim();
    });
  }

  phase = 'prepare';
  await navigate();
  await page.evaluate(() => globalThis.gate.seed());
  const prepared = await page.evaluate(() => globalThis.gate.prepare());
  const manifest = await page.evaluate(async () => (await fetch('runbun/omp-cli/upstream.json')).json());
  assert.equal(manifest.version, values.version, 'Version in the release metadata differs');
  step(phase, prepared);

  phase = 'stock-version';
  await launch('version');
  await waitForText(values.version);
  await page.waitForFunction(() => globalThis.gate.observation.exit?.code === 0);
  step(phase, {stdout: (await readRows()).trim(), exitCode: 0, commit: manifest.commit});

  phase = 'offline-handoff';
  const sentinel = `gate-c-uncached-${randomUUID()}`;
  const reach = () => page.evaluate(path => fetch(path, {cache: 'no-store'})
    .then(response => response.status, () => null), sentinel);
  const before = await reach();
  assert.equal(before, 404, 'Uncached origin control did not reach the server before handoff');
  await context.setOffline(true);
  await server?.stop();
  const after = await reach();
  assert.equal(after, null, 'Uncached probe still reaches app origin after handoff');
  await page.evaluate(() => globalThis.gate.stop());
  const offlineApp = await navigate();
  assert.equal(offlineApp.fromServiceWorker(), true, 'Offline app was not served by its app worker');
  step(phase, {uncachedBefore: before, uncachedAfter: after, cachedNavigation: true});

  phase = 'stock-interactive';
  await launch('stock');
  await ready();
  const [stock] = await page.evaluate(() => globalThis.gate.observation.launches);
  assert.equal(stock.entry, 'node_modules/@oh-my-pi/pi-coding-agent/dist/cli.js');
  assert.deepEqual(stock.args, ['--model', 'browser-k2/k2']);
  assert.equal(stock.cwd, '/workspace');
  assert.equal(stock.allowProjectScripts, false);
  step(phase, stock);

  async function hotkeys() {
    await enter('/hotkeys');
    // The pinned CLI renders this footer inside the keyboard dialog; the
    // heading can be clipped when the xterm pane is narrow.
    await waitForText('to close');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('#gate-browser-terminal .xterm-rows')
      ?.textContent.includes('to close'));
  }
  phase = 'keyboard-slash';
  await hotkeys();
  step(phase, {command: '/hotkeys', closedWith: 'Escape'});

  phase = 'resize';
  await page.setViewportSize({width: 930, height: 660});
  await page.waitForFunction(([cols, rows]) => globalThis.gate.observation.sizes
    .some(([c, r]) => c < cols && r < rows), [stock.cols, stock.rows]);
  await hotkeys();
  const size = await page.evaluate(() => globalThis.gate.observation.sizes.at(-1));
  step(phase, {original: [stock.cols, stock.rows], requested: size, slashAfterResize: true});

  phase = 'shell';
  await enter("!echo 'GATE-SH''ELL-DONE'");
  await waitForText('GATE-SHELL-DONE');
  step(phase, {stdout: 'GATE-SHELL-DONE'});

  phase = 'shell-cancel';
  await enter("!echo 'GATE-SH''ELL-STARTED'; yes > /dev/null; echo 'GATE-SH''ELL-ESCAPED'");
  await waitForText('GATE-SHELL-STARTED');
  await page.keyboard.press('Escape');
  await waitForText('cancelled');
  assert.ok(!(await readRows()).includes('GATE-SHELL-ESCAPED'), 'Shell completed despite cancellation');
  await enter("!echo 'GATE-SH''ELL-RECOVERED'");
  await waitForText('GATE-SHELL-RECOVERED');
  step(phase, {started: true, cancelled: true, recovered: true});

  phase = 'tools-start';
  await launch('tools');
  await ready();
  step(phase, {explicitStockExtension: true});
  async function tool(name) {
    phase = `tool-${name}`;
    const success = `GATE-TOOLS-OK-${name}`;
    await enter(`/gate-tools ${name}`);
    await waitForText(success, `GATE-TOOLS-ERROR-${name}`);
    step(phase, {stdout: success});
  }
  for (const name of ['read', 'isolation', 'write', 'edit', 'grep']) await tool(name);
  await launch('tools');
  await ready();
  await tool('fresh');
  phase = 'ephemeral-project';
  const originals = await page.evaluate(() => globalThis.gate.sourceState());
  assert.deepEqual(originals, {names: ['gate.txt'], original: 'gate-original-87e1\n', sibling: 'gate-host-secret-87e1\n'});
  step(phase, {sourceUnchanged: true, nextSessionDidNotInheritWrites: true});

  phase = 'no-linux-or-model';
  const runBun = [...requests].filter(url => url.includes('/runbun/'));
  assert.ok(runBun.some(url => new URL(url).pathname.endsWith('/runbun/omp-cli/dist/cli.js')),
    'No real CLI asset request was observed');
  assert.ok(linux.test(new URL('linux/v86.wasm', url).href), 'Linux request detector positive control failed');
  assert.deepEqual([...requests].filter(url => linux.test(url)), [], 'Linux assets were requested');
  assert.deepEqual(await Promise.all(workers.map(async ({url, inspection}) =>
    ({url, linux: await inspection}))).then(items => items.filter(item => item.linux !== false)), [],
  'A Linux or unverified worker started');
  // The app worker may cache small shared inference files independently of
  // this gate. The terminal must not request model assets or generation.
  assert.deepEqual([...requests].filter(url => generation.test(url)), [], 'Generation assets were requested');
  assert.deepEqual([...pageModelRequests], [], 'The page requested model assets');
  assert.deepEqual(await page.evaluate(() => globalThis.gate.observation.modelRequests), [],
    'Deterministic CLI requested the model');
  step(phase, {runBunAssets: runBun.length, linuxAssets: 0, modelRequests: 0});
  report.ok = true;
} catch (error) {
  report.failedPhase = phase;
  report.error = error.message;
  report.diagnostics = recent;
  report.runtimeRequests = [...requests].filter(url => url.includes('/runbun/')).slice(-16);
  report.workerURLs = workers.map(worker => worker.url);
  if (page && !page.isClosed()) {
    report.runtime = await page.evaluate(() => globalThis.gate?.observation).catch(() => null);
    report.terminal = (await page.locator('#gate-browser-terminal .xterm-rows').textContent({timeout: 400})
      .catch(() => '') ?? '').slice(-4500).trim();
  }
  process.exitCode = 1;
  console.error(`Gate C ${phase}: ${error.message}`);
} finally {
  await context?.close();
  await server?.stop();
  if (profile) await rm(profile, {recursive: true, force: true});
  await writeFile(values.report, `${JSON.stringify(report, null, 2)}\n`);
}
