import assert from 'node:assert/strict';
import { once } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import { chromium } from 'playwright-core';

async function listen(harness, handler) {
  const server = createServer(handler);
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  harness.after(() => new Promise((resolve) => server.close(resolve)));
  return `http://127.0.0.1:${server.address().port}`;
}

const modelFiles = [
  { path: 'model.onnx', bytes: 5 },
  { path: 'model.embed.weight', bytes: 6 },
];

test('WebNN model source keeps validated assets across reload and does not require the app and mirror on the same origin', { timeout: 60_000 }, async (t) => {
  const modules = new Map(await Promise.all(['onnx-source.js', 'onnx-manifest.js', 'downloads.js', 'ui-checkpoint.js'].map(async (path) => [
    `/wllama/${path}`, await readFile(new URL(`../public/${path}`, import.meta.url)),
  ])));
  let appAvailable = true;
  const app = await listen(t, (request, response) => {
    if (!appAvailable) {
      response.destroy();
      return;
    }
    const module = modules.get(request.url);
    if (module) {
      response.writeHead(200, { 'Content-Type': 'application/javascript' }).end(module);
    } else if (request.url === '/wllama/') {
      response.writeHead(200, { 'Content-Type': 'text/html' }).end(`
        <select id="onnx-source"><option value="public">Public</option><option value="drive">Drive</option><option value="local">Local</option><option value="mirror">Mirror</option></select>
        <input id="onnx-mirror" type="url"><input id="onnx-folder" type="file" webkitdirectory multiple>
      `);
    } else {
      response.writeHead(404).end();
    }
  });
  const hits = [];
  let weight = 'SHORT';
  let mirrorAvailable = true;
  const mirror = await listen(t, (request, response) => {
    if (request.url.startsWith('/model/')) hits.push([request.url, request.headers.origin]);
    response.setHeader('Access-Control-Allow-Origin', app);
    if (!mirrorAvailable) response.writeHead(503).end();
    else if (request.url === '/model/model.onnx') response.end('GRAPH');
    else if (request.url === '/model/model.embed.weight') response.end(weight);
    else response.writeHead(404).end();
  });
  const browser = await chromium.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox', '--disable-dev-shm-usage'],
    timeout: 30_000,
  });
  // A hung close must not pin the file process: node --test waits for
  // exit, so an unbounded close froze the whole unit gate in CI. The
  // timer is unref'd so a fast close never keeps the process alive.
  t.after(async () => {
    await Promise.race([
      browser.close().catch(() => {}),
      new Promise(resolve => {
        const timer = setTimeout(resolve, 10_000);
        timer.unref();
      }),
    ]);
  });
  const context = await browser.newContext();
  const page = await context.newPage();
  await page.goto(`${app}/wllama/`);
  const stageMirror = (files) => page.evaluate(async ({ directory, files }) => {
    const { stageONNXFiles } = await import('./onnx-source.js');
    // The lab uses HTTP loopback ports; the production input requires HTTPS.
    const source = { id: directory, base: new URL(directory) };
    const read = await stageONNXFiles(source, files, () => {}, new AbortController().signal);
    return Promise.all(files.map(async ({ path }) => (await read(path)).text()));
  }, { directory: `${mirror}/model/`, files });

  assert.deepEqual(await stageMirror(modelFiles.slice(0, 1)), ['GRAPH']);
  appAvailable = false;
  await assert.rejects(stageMirror(modelFiles), /model\.embed\.weight download ended early/);
  weight = 'WEIGHT';
  assert.deepEqual(await stageMirror(modelFiles), ['GRAPH', 'WEIGHT']);
  assert.deepEqual(hits, [
    ['/model/model.onnx', app], ['/model/model.embed.weight', app], ['/model/model.embed.weight', app],
  ]);
  appAvailable = true;
  mirrorAvailable = false;
  await page.reload();
  assert.deepEqual(await stageMirror(modelFiles), ['GRAPH', 'WEIGHT']);
  assert.equal(hits.length, 3);

  const folder = await mkdtemp(join(tmpdir(), 'k2-export-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await writeFile(join(folder, 'model.onnx'), 'LOCAL');
  await writeFile(join(folder, 'model.embed.weight'), 'TENSOR');
  const select = () => page.evaluate(async () => {
    const { bindONNXSourceControls, mirrorDirectory } = await import('./onnx-source.js');
    bindONNXSourceControls();
    return mirrorDirectory('https://example.com/export').href;
  });
  assert.equal(await select(), 'https://example.com/export/');
  await page.locator('#onnx-source').selectOption('drive');
  await page.locator('#onnx-folder').setInputFiles(folder);
  const stageLocal = () => page.evaluate(async (files) => {
    const { selectedONNXSource, stageONNXFiles } = await import('./onnx-source.js');
    const read = await stageONNXFiles(selectedONNXSource(), files, () => {}, new AbortController().signal);
    return Promise.all(files.map(async ({ path }) => (await read(path)).text()));
  }, modelFiles);
  assert.deepEqual(await stageLocal(), ['LOCAL', 'TENSOR']);
  await page.reload();
  assert.deepEqual(await stageLocal(), ['LOCAL', 'TENSOR']);
  await page.locator('#onnx-source').selectOption('local');
  assert.deepEqual(await stageLocal(), ['LOCAL', 'TENSOR']);
});
