import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

const previousDir = process.env.WEBLLM_PREVIOUS_RELEASE_DIR;
const released = html => /offline-release" content="([a-f0-9]{64})"/
  .exec(html)?.[1];
const manifestValue = (script, name) => JSON.parse(script
  .split('\n').find(line => line.startsWith('const ' + name + ' = '))
  .slice(('const ' + name + ' = ').length, -1));

test('installed Terminal does not discover its runtime over Tailnet',
  { timeout: 30000 }, async t => {
    const child = spawn(process.execPath, ['server.mjs'],
      { env: { ...process.env, PORT: '0' } });
    t.after(() => child.kill());
    const [address] = await once(child.stdout, 'data');
    const upstream = 'http://' + String(address).match(/127\.0\.0\.1:\d+/)[0];
    const disc = '/wllama/omp-runtime/release.json';
    const downloads = [];
    const previous = new Map();
    const upgradeKeys = [];
    const nextId = released(await readFile('public/index.bundled.html', 'utf8'));
    if (previousDir) {
      const oldHTML = await readFile(join(previousDir, 'index.bundled.html'));
      const oldSW = await readFile(join(previousDir, 'sw.bundled.js'), 'utf8');
      const nextSW = await readFile('public/sw.bundled.js', 'utf8');
      assert.ok(released(oldHTML.toString()));
      assert.notEqual(released(oldHTML.toString()), nextId);
      previous.set('/wllama/', [oldHTML, 'text/html']);
      previous.set('/wllama/sw.js', [oldSW, 'text/javascript']);
      for (const path of manifestValue(oldSW, 'shellAssets')) {
        if (!path.startsWith('assets/')) continue;
        const bytes = await readFile(join(previousDir, path));
        previous.set('/wllama/' + path, [bytes, 'text/javascript']);
      }
      // Isolate shell handoff from actual large runtime downloads. Verify
      // compatible manifests, then simulate already-saved content keys.
      const oldInfo = manifestValue(oldSW, 'fileInfo');
      const newInfo = manifestValue(nextSW, 'fileInfo');
      for (const key of manifestValue(nextSW, 'runtimeAssets')) {
        assert.deepEqual(oldInfo[key], newInfo[key]);
        upgradeKeys.push(key + '?version=' + newInfo[key].hash);
      }
    }
    let servePrevious = previous.size > 0;
    let shellOriginUp = true;
    let serverDescriptorRequests = 0;
    const front = createServer((incoming, response) => {
      const path = new URL(incoming.url, upstream).pathname;
      if (path === disc) serverDescriptorRequests++;
      const asset = path !== disc &&
        /^\/wllama\/(?:omp-runtime\/|onnx\/|linux\/|runtime\/)/.test(path);
      if (asset) downloads.push(path);
      if (!shellOriginUp) return response.destroy();
      const old = servePrevious && previous.get(path);
      if (old) return response.writeHead(200, {
        'Content-Type': old[1],
        'Cache-Control': 'no-cache',
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      }).end(old[0]);
      // Install the real shell without downloading any runtime or model.
      if (asset) return response.writeHead(503).end();
      const proxy = request(new URL(incoming.url, upstream),
        { method: incoming.method }, res => {
          response.writeHead(res.statusCode, res.headers);
          res.pipe(response);
        });
      proxy.on('error', () => response.destroy());
      proxy.end();
    });
    const other = createServer((req, res) => {
      res.writeHead(200, {
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
      }).end('different origin remains available');
    });
    for (const server of [front, other]) {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      t.after(() => server.close());
    }
    const root = 'http://127.0.0.1:' + front.address().port + '/wllama/';
    const provider = 'http://127.0.0.1:' + other.address().port + '/ping';
    const browser = await chromium.launch({
      executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
      args: ['--no-sandbox'],
    });
    t.after(() => browser.close());
    const ctx = await browser.newContext();
    await ctx.addInitScript(() => {
      window.showDirectoryPicker ??= async () => undefined;
    });
    const descAttempts = [];
    const modelAttempts = [];
    ctx.on('request', req => {
      const path = new URL(req.url()).pathname;
      if (path === disc) descAttempts.push(req.url());
      if (/\.gguf$/.test(path)) modelAttempts.push(path);
    });

    const install = await ctx.newPage();
    await install.goto(root);
    await install.waitForFunction(() =>
      navigator.serviceWorker.controller?.scriptURL.endsWith('/wllama/sw.js'));
    await install.getByText('App saved. Offline files incomplete.', {
      exact: false,
    }).waitFor();
    if (servePrevious) {
      const oldId = released(previous.get('/wllama/')[0].toString());
      assert.equal(await install.locator('meta[name="offline-release"]')
        .getAttribute('content'), oldId);
      await install.evaluate(async keys => {
        const cache = await caches.open('k2-horizon-runtimes:/wllama/');
        for (const key of keys) {
          await cache.put(new URL(key, document.baseURI),
            new Response('runtime cache fixture'));
        }
      }, upgradeKeys);
      servePrevious = false;
      await install.evaluate(async () => {
        const registration = await navigator.serviceWorker.getRegistration();
        await registration.update();
      });
      const installedId = await install.evaluate(async next => {
        let id;
        for (let i = 0; i < 120; i++) {
          id = await new Promise(resolve => {
            const channel = new MessageChannel();
            channel.port1.onmessage = ({ data }) => {
              channel.port1.close();
              resolve(data);
            };
            navigator.serviceWorker.controller.postMessage('offline-release',
              [channel.port2]);
          });
          if (id === next) return id;
          await new Promise(resolve => setTimeout(resolve, 50));
        }
        return id;
      }, nextId);
      assert.equal(installedId, nextId,
        'the candidate worker must claim the previously installed page');
      assert.equal(await install.locator('meta[name="offline-release"]')
        .getAttribute('content'), oldId);
      descAttempts.length = 0;
      await install.reload();
      assert.equal(await install.locator('meta[name="offline-release"]')
        .getAttribute('content'), nextId);
      await install.close();
    } else {
      await install.close();
    }
    const initial = descAttempts.length;
    const downloadsBeforeHandoff = downloads.length;

    shellOriginUp = false;
    const saved = await ctx.newPage();
    await saved.goto(root);
    await saved.locator('#terminal-tab').waitFor();
    assert.equal(await saved.evaluate(() => navigator.onLine), true);
    // Positive control: prove both this observer and the dead route see a
    // real descriptor request, without counting it as production behavior.
    const beforeProbe = descAttempts.length;
    const beforeProbeServer = serverDescriptorRequests;
    assert.equal(await saved.evaluate(path =>
      fetch(path).then(() => 'unexpected success', () => 'blocked'), disc),
    'blocked');
    assert.equal(descAttempts.length, beforeProbe + 1);
    assert.ok(serverDescriptorRequests > beforeProbeServer);
    const handoffStartup = beforeProbe - initial;

    await saved.locator('#prompt').fill('Unsaved local draft');
    await saved.locator('#terminal-tab').click();
    assert.ok(await saved.locator('#terminal-panel').isVisible(),
      'the saved shell must open Terminal, not just skip the request');
    assert.equal(await saved.evaluate(url => fetch(url).then(r => r.text()),
      provider), 'different origin remains available');
    assert.equal(descAttempts.length - beforeProbe - 1, 0,
      'opening Terminal must not ask the app origin for its descriptor');
    assert.equal(handoffStartup, 0,
      'booting the installed shell must not ask for its descriptor');
    assert.equal(initial, 0, 'initial install must not ask for its descriptor');
    assert.equal(downloads.slice(downloadsBeforeHandoff).filter(path =>
      /\/omp-runtime\/|\.gguf$/.test(path)).length, 0,
    'navigating into Terminal must not preflight guest assets or a model');
    assert.equal(modelAttempts.length, 0);
    await saved.locator('#terminal-mode-linux').click();
    await saved.getByRole('button', {name: 'Install Linux package'}).waitFor();
    await saved.locator('#terminal-packages-settings').click();
    assert.ok(await saved.locator('#settings-dialog').isVisible());
    await saved.getByText('No Terminal runtime installed.').waitFor();
    assert.equal(descAttempts.length - beforeProbe - 1, 0);
    assert.equal(modelAttempts.length, 0);
    await saved.locator('#settings-close').click();
    await saved.locator('#terminal-tab').click();
    assert.equal(await saved.locator('#prompt').inputValue(),
      'Unsaved local draft');
  });
