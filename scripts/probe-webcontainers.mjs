// npm ci && npm run --silent probe:webcontainers > result.json
// Linux: GNU cpio and Playwright's Chromium system dependencies.
// CHROMIUM_PATH overrides the Playwright-pinned browser for local comparisons.
// Exit 2: online control failed. Exit 3: only the offline restart failed.
import assert from 'node:assert/strict';
import {execFileSync, spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {createReadStream} from 'node:fs';
import {createServer} from 'node:http';
import {availableParallelism, cpus} from 'node:os';
import {pipeline} from 'node:stream/promises';
import {createGunzip} from 'node:zlib';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import lock from '../package-lock.json' with {type: 'json'};
import release from '../fixtures/runtime-descriptor.json' with {type: 'json'};

// Identify the actual executable without executing it, extracting files to
// disk, or making the private image available to the browser or a vendor.
async function inspectOMP() {
  const image = release.files.find(f => f.name === 'omp-private.initrd.gz');
  const digest = createHash('sha256');
  const input = createReadStream(`vendor/omp-runtime/${image.name}`);
  input.on('data', chunk => digest.update(chunk));
  const cpio = spawn('cpio', ['-i', '--quiet', '--to-stdout', 'staging/omp'],
    {stdio: ['pipe', 'pipe', 'inherit']});
  let bytes = 0;
  const header = Buffer.alloc(20);
  cpio.stdout.on('data', chunk => {
    if (bytes < header.length) chunk.copy(header, bytes);
    bytes += chunk.length;
  });
  const [[exit]] = await Promise.all([
    once(cpio, 'close'), pipeline(input, createGunzip(), cpio.stdin),
  ]);
  assert.equal(exit, 0);
  assert.equal(digest.digest('hex'), image.sha256);
  assert.ok(bytes >= header.length, 'Missing staging/omp');
  // ELF magic, 64-bit class, little-endian data and EM_X86_64.
  assert.equal(header.toString('hex', 0, 6), '7f454c460201');
  assert.equal(header.readUInt16LE(18), 62);
  const format = 'ELF64 x86-64';
  return {imageSha256: image.sha256, bytes, format};
}

// Cache the entire probe, including the SDK. Never intercept vendor requests.
const worker = `
self.addEventListener('install', event => {
  event.waitUntil(caches.open('probe').then(c => c.addAll(['/', '/sdk.js'])));
});
self.addEventListener('fetch', event => {
  if (new URL(event.request.url).origin === location.origin) {
    event.respondWith(caches.match(event.request).then(r => r || Response.error()));
  }
});`;

async function prepare(context) {
  const sdk = await build({
    stdin: {contents: `import {WebContainer} from '@webcontainer/api';
      globalThis.WebContainer = WebContainer;`, resolveDir: process.cwd()},
    bundle: true, write: false, platform: 'browser',
  });
  const files = new Map([
    ['/', '<!doctype html><script src="/sdk.js"></script>'],
    ['/sdk.js', sdk.outputFiles[0].contents], ['/sw.js', worker],
  ]);
  const server = createServer((req, res) => {
    res.writeHead(files.has(req.url) ? 200 : 404, {
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
      'Content-Type': req.url === '/' ? 'text/html' : 'text/javascript',
      'Cache-Control': 'no-store',
    });
    res.end(files.get(req.url));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const url = `http://127.0.0.1:${server.address().port}/`;
  const page = await context.newPage();
  try {
    await page.goto(url);
    await page.evaluate(async () => {
      await navigator.serviceWorker.register('/sw.js');
      await navigator.serviceWorker.ready;
    });
    return url;
  } finally {
    await page.close();
    await new Promise(resolve => server.close(resolve));
  }
}

// Runs inside a fresh document. A successful boot alone isn't useful evidence:
// the guest must consume mounted input and return the transformed result.
async function exercise() {
  const start = performance.now();
  const result = {stage: 'boot'};
  let timer;
  const deadline = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error('30s deadline')), 30000);
  });
  async function run() {
    const vm = await WebContainer.boot({coep: 'require-corp'});
    result.bootMs = Math.round(performance.now() - start);
    result.stage = 'mount';
    await vm.mount({'values.json': {file: {contents: '[7,11,19]'}}});
    async function command(name, args) {
      result.stage = name;
      const proc = await vm.spawn(name, args);
      let text = '';
      const [exit] = await Promise.all([proc.exit, proc.output.pipeTo(
        new WritableStream({write(chunk) { text += chunk; }}),
      )]);
      if (exit !== 0) throw new Error(`${name} exited ${exit}: ${text.slice(-200)}`);
      return text.trim();
    }
    const output = await command('node', ['-e', `
      const values = require('./values.json');
      console.log(JSON.stringify({sum:values.reduce((a,b)=>a+b),
        node:process.version, bun:typeof Bun, arch:process.arch}));
    `]);
    result.process = JSON.parse(output);
    if (result.process.sum !== 37) throw new Error('Incorrect guest result');
    result.nodeMs = Math.round(performance.now() - start);
    const shell = await command('jsh', ['-c', 'cat values.json']);
    if (shell !== '[7,11,19]') throw new Error(`Unexpected shell: ${shell}`);
    result.shellMs = Math.round(performance.now() - start);
    // A missing Bun global in Node doesn't tell us if a CLI is on PATH.
    try {
      result.bunVersion = await command('jsh', ['-c', 'bun --version']);
    } catch (error) {
      result.bunError = error.message;
    }
    result.stage = 'complete';
  }
  try {
    await Promise.race([run(), deadline]);
  } catch (error) {
    result.error = error.message;
  } finally {
    clearTimeout(timer);
  }
  return result;
}

async function probe(context, cdp, url, mode) {
  await context.setOffline(mode === 'offline');
  const page = await context.newPage();
  const network = new Set();
  const record = (address, status) => {
    const target = new URL(address);
    if (target.protocol === 'https:') {
      network.add(`${target.origin}${target.pathname} ${status}`);
    }
  };
  page.on('response', r => record(r.url(), r.status()));
  page.on('requestfailed', r => record(r.url(), r.failure()?.errorText));
  try {
    const response = await page.goto(url);
    assert.ok(response.fromServiceWorker(), 'Shell was not served from cache');
    assert.ok(await page.evaluate(() => crossOriginIsolated &&
      typeof WebContainer?.boot === 'function'), 'Missing isolation or SDK');
    const sample = async () => {
      const {processInfo} = await cdp.send('SystemInfo.getProcessInfo');
      return new Map(processInfo.map(p => [p.id, p.cpuTime]));
    };
    const before = await sample();
    const start = performance.now();
    const result = await page.evaluate(exercise);
    const wallMs = Math.round(performance.now() - start);
    // CDP omits processes that exited before the second sample.
    let seconds = 0;
    for (const [pid, time] of await sample()) {
      seconds += time - (before.get(pid) ?? 0);
    }
    return {mode, cachedShell: true, ...result, wallMs,
      browserCpuMs: Math.round(1000 * seconds), network: [...network].sort()};
  } finally {
    await page.close();
  }
}

const omp = await inspectOMP();
const executablePath = process.env.CHROMIUM_PATH;
if (!executablePath) {
  execFileSync(process.execPath, ['node_modules/playwright-core/cli.js',
    'install', 'chromium', '--only-shell'], {stdio: ['ignore', 2, 2]});
}
const browser = await chromium.launch({executablePath});
try {
  const context = await browser.newContext();
  const cdp = await browser.newBrowserCDPSession();
  const url = await prepare(context);
  const runs = [];
  for (const mode of ['origin-down-cold', 'origin-down-warm', 'offline']) {
    runs.push(await probe(context, cdp, url, mode));
  }
  console.log(JSON.stringify({
    sdk: lock.packages['node_modules/@webcontainer/api'].version,
    playwright: lock.packages['node_modules/playwright-core'].version,
    chromium: browser.version(), node: process.version,
    cpu: cpus()[0].model, parallelism: availableParallelism(), omp, runs,
  }, null, 2));
  if (runs.slice(0, 2).some(run => run.stage !== 'complete')) {
    process.exitCode = 2;
  } else if (runs[2].stage !== 'complete') {
    process.exitCode = 3;
  }
} finally {
  await browser.close();
}
