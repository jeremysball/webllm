import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createReadStream } from 'node:fs';
import { stat } from 'node:fs/promises';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { build } from 'esbuild';
import { chromium } from 'playwright-core';

const linuxPaths = Object.fromEntries([
  ...['seabios.bin', 'vgabios.bin', 'buildroot-bzimage68.bin'].map((name) => [name, `public/linux/${name}`]),
  ...['libv86.mjs', 'v86.wasm'].map((name) => [name, `node_modules/v86/build/${name}`]),
]);

async function browserOrigin(t) {
  const linuxAssets = await Promise.all(Object.entries(linuxPaths).map(async ([path, local]) => ({
    path, local, bytes: (await stat(local)).size,
  })));
  const [agent, worker] = await Promise.all([
    build({ entryPoints: ['public/agent.js'], bundle: true, format: 'esm', write: false,
      define: { __LINUX_WORKER_URL__: JSON.stringify('./guest.worker.js') } }),
    build({ entryPoints: ['public/linux-worker.js'], bundle: true, format: 'esm', write: false,
      define: { __LINUX_FILES__: JSON.stringify(linuxAssets.filter(({ path }) => path !== 'libv86.mjs')) } }),
  ]);
  const sources = new Map([
    ['/wllama/', ['text/html', '<!doctype html><title>Project guest integration fixture</title>']],
    ['/wllama/agent.js', ['text/javascript', agent.outputFiles[0].contents]],
    ['/wllama/guest.worker.js', ['text/javascript', worker.outputFiles[0].contents]],
  ]);
  const assets = new Map(linuxAssets.map((asset) => [`/wllama/linux/${asset.path}`, asset]));
  const server = createServer((request, response) => {
    const source = sources.get(request.url);
    const asset = assets.get(request.url);
    response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
    response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
    if (source) response.writeHead(200, { 'Content-Type': source[0] }).end(source[1]);
    else if (asset) {
      response.writeHead(200, {
        'Content-Type': asset.path.endsWith('.mjs') ? 'text/javascript'
          : asset.path.endsWith('.wasm') ? 'application/wasm' : 'application/octet-stream',
        'Content-Length': asset.bytes,
      });
      createReadStream(asset.local).pipe(response);
    } else response.writeHead(404).end();
  });
  server.listen(0, '127.0.0.1');
  t.after(() => server.close());
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}/wllama/`;
}

test('v86 agent runs the OPFS project, and approvals preserve guest-only work', { timeout: 90000 }, async (t) => {
  const url = await browserOrigin(t);
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  t.after(() => browser.close());
  const page = await browser.newPage();
  await page.goto(url);
  const result = await page.evaluate(async () => {
    const { agentTurn, openFolder, runShell } = await import(new URL('agent.js', document.baseURI).href);
    const root = await navigator.storage.getDirectory();
    const project = await root.getDirectoryHandle('example-project', { create: true });
    const nested = await project.getDirectoryHandle('nested', { create: true });
    const file = await nested.getFileHandle("source's.txt", { create: true });
    const writer = await file.createWritable();
    await writer.write('the original host text\n');
    await writer.close();
    const large = new Uint8Array(18 * 1024 * 1024 + 23);
    for (let i = 0; i < large.length; i++) large[i] = (i * 17 + (i >>> 12)) & 255;
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', large)).toHex();
    const largeFile = await project.getFileHandle('large.bin', { create: true });
    const largeWriter = await largeFile.createWritable();
    await largeWriter.write(large);
    await largeWriter.close();
    for (const excluded of ['.env', 'private.pem']) {
      const secretWriter = await (await project.getFileHandle(excluded, { create: true })).createWritable();
      await secretWriter.write('fixture must not appear in the guest');
      await secretWriter.close();
    }
    window.showDirectoryPicker = async () => project;
    await openFolder();
    const readScript = `cat "nested/source's.txt"`;

    async function callTool(name, args) {
      const messages = [];
      let payload;
      let offered;
      const engine = { async createChatCompletion() {
        return { choices: [{ message: messages.length ? {} : {
          tool_calls: [{ id: 'fixture-call', function: { name, arguments: JSON.stringify(args) } }],
        } }] };
      } };
      await agentTurn(engine, messages, {
        signal: new AbortController().signal,
        status() {},
        tool(tool, data) { if (tool === name) payload = data; },
        offerEdit(edit) { offered = edit; },
      });
      if (payload?.error) throw new Error(payload.error);
      return offered ?? payload;
    }

    const original = await callTool('run_linux', { command: `pwd; ${readScript}` });
    const largeResult = await runShell('sha256sum large.bin; wc -c < large.bin; '
      + 'if [ -e .env ] || [ -e private.pem ]; then echo exposed; else echo excluded; fi');
    await runShell('printf changed > large.bin');
    const hostSizeAfterGuestWrite = (await largeFile.getFile()).size;

    await runShell('echo guest-work > scratch.txt');
    const accepted = await callTool('propose_edit', {
      path: "nested/source's.txt", before: 'the original host text', after: 'approved host text',
    });
    const cleanWarning = await accepted.apply();
    const afterApproval = await runShell(`${readScript}; cat scratch.txt`);
    const hostAfterApproval = await (await file.getFile()).text();
    await runShell(`echo guest-diverged > "nested/source's.txt"`);
    const conflicting = await callTool('propose_edit', {
      path: "nested/source's.txt", before: 'approved host text', after: 'second host edit',
    });
    const conflictWarning = await conflicting.apply();
    const afterConflict = await runShell(`${readScript}; cat scratch.txt`);
    const hostAfterConflict = await (await file.getFile()).text();
    return { original, largeResult, digest, hostSizeAfterGuestWrite, cleanWarning, afterApproval, hostAfterApproval, conflictWarning, afterConflict, hostAfterConflict };
  });
  assert.deepEqual(result.original, { output: '/tmp/workspace\nthe original host text', exitCode: 0 });
  assert.equal(result.largeResult.exitCode, 0);
  const [guestHash, guestSize, secretStatus] = result.largeResult.output.split('\n');
  assert.equal(guestHash.split(/\s+/)[0], result.digest);
  assert.equal(Number(guestSize), 18 * 1024 * 1024 + 23);
  assert.equal(secretStatus, 'excluded');
  assert.equal(result.hostSizeAfterGuestWrite, 18 * 1024 * 1024 + 23);
  assert.equal(result.cleanWarning, undefined);
  assert.deepEqual(result.afterApproval, { output: 'approved host text\nguest-work', exitCode: 0 });
  assert.equal(result.hostAfterApproval, 'approved host text\n');
  assert.match(result.conflictWarning, /Linux file was changed or removed/);
  assert.deepEqual(result.afterConflict, { output: 'guest-diverged\nguest-work', exitCode: 0 });
  assert.equal(result.hostAfterConflict, 'second host edit\n');
});
