import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { chromium } from 'playwright-core';

const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
const types = {
  '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm',
  '.json': 'application/json', '.css': 'text/css', '.mjs': 'text/javascript',
};

async function runGuest(browser, origin, wasm, args) {
  const label = args ? `omp ${args.join(' ')}` : 'fixture';
  const context = await browser.newContext();
  let phase = 'loading probe page';
  const diagnostics = [];
  let timeout;
  try {
    await context.route('**/*', route => new URL(route.request().url()).origin === origin ?
      route.continue() : route.abort());
    const page = await context.newPage();
    await page.exposeFunction('parityPhase', value => { phase = value; });
    page.on('crash', () => diagnostics.push('Chromium renderer crashed'));
    page.on('pageerror', error => diagnostics.push(error.stack ?? String(error)));
    page.on('requestfailed', request => {
      diagnostics.push(`${request.url()} failed: ${request.failure()?.errorText}`);
    });
    page.on('response', response => {
      if (response.status() >= 400) diagnostics.push(`HTTP ${response.status()}: ${response.url()}`);
    });
    await page.goto(`${origin}/wllama/`);
    const evaluation = page.evaluate(async ({ wasm, args }) => {
      await globalThis.parityPhase('loading fixture assets');
      const { connectRunBun } = await import('/wllama/components/runbun/session.js');
      const mount = 'node_modules/@oh-my-pi/pi-coding-agent';
      const files = new Map();
      let entry = 'fixtures/parity.js';
      let assets = wasm;
      const checked = path => {
        if (typeof path !== 'string' || path.split('/').some(part =>
          !part || part === '.' || part === '..' || /[\\?#%]/.test(part))) {
          throw Error(`Invalid Gate B asset path: ${path}`);
        }
        return path;
      };
      const fetchOk = async path => {
        const response = await fetch(path);
        if (!response.ok) throw Error(`Gate B asset request failed (${response.status}): ${path}`);
        return response;
      };
      if (args) {
        const manifest = await (await fetchOk('/wllama/runbun/omp-cli/manifest.json')).json();
        entry = `${mount}/${checked(manifest.entry)}`;
        assets = manifest.files;
      } else {
        files.set(entry, await (await fetchOk('/wllama/parity.js')).text());
      }
      for (const path of assets) {
        const response = await fetchOk(`/wllama/runbun/omp-cli/${checked(path)}`);
        const destination = !args || path.startsWith('omp/native/') ? path : `${mount}/${path}`;
        files.set(destination, new Uint8Array(await response.arrayBuffer()));
      }
      const exited = Promise.withResolvers();
      const decoders = { 1: new TextDecoder(), 2: new TextDecoder() };
      const text = { 1: '', 2: '' };
      await globalThis.parityPhase('connecting to Run Bun');
      const session = await connectRunBun({
        onOutput(fd, bytes) { text[fd] += decoders[fd].decode(bytes, { stream: true }); },
        onExit(code) { exited.resolve(code); },
      });
      const home = '/home/user';
      try {
        await globalThis.parityPhase('starting Run Bun');
        const started = await session.start({
          entry, cwd: '/workspace', files, dirs: ['workspace', 'home/user/.omp/agent'],
          env: { LANG: 'C.UTF-8', LC_ALL: 'C.UTF-8', TERM: 'xterm-256color',
            HOME: home, PI_CODING_AGENT_DIR: `${home}/.omp/agent` },
          args: args ?? [], allowProjectScripts: false,
        });
        files.clear();
        const code = started.exitCode ?? await exited.promise;
        for (const fd of [1, 2]) text[fd] += decoders[fd].decode();
        await globalThis.parityPhase('closing Run Bun');
        return { code, stdout: text[1], stderr: text[2] };
      } finally {
        await session.close();
      }
    }, { wasm, args });
    return await Promise.race([evaluation, new Promise((_, reject) => {
      timeout = setTimeout(() => reject(Error('Gate B worker timed out')), 30_000);
    })]);
  } catch (error) {
    throw Error([`${label}: ${phase}`, String(error), ...diagnostics].join('\n'), { cause: error });
  } finally {
    clearTimeout(timeout);
    await context.close();
  }
}

export async function runChromium(project, runtime, bundle, nativeFiles, {
  cliCommands, returnResult = false,
} = {}) {
  const routes = await Promise.all([
    ['/wllama/components/runbun/', resolve(project, 'public/components/runbun')],
    ['/wllama/runbun/', resolve(runtime)],
  ].map(async ([prefix, base]) => [prefix, await realpath(base)]));
  const server = createServer(async (request, response) => {
    try {
      // Do not serve any forwarded request; this endpoint is not a relay.
      const host = `127.0.0.1:${server.address().port}`;
      if (!request.url.startsWith('/') || request.url.startsWith('//') ||
          request.headers.host !== host) return response.writeHead(403).end();
      const path = decodeURIComponent(new URL(request.url, `http://${host}`).pathname);
      if (path === '/wllama/') {
        response.writeHead(200, { ...headers, 'Content-Type': 'text/html' });
        return response.end('<!doctype html><title>Run Bun native parity probe</title>');
      }
      if (path === '/wllama/parity.js' && bundle != null) {
        response.writeHead(200, { ...headers, 'Content-Type': 'text/javascript' });
        return response.end(bundle);
      }
      for (const [prefix, base] of routes) {
        if (!path.startsWith(prefix)) continue;
        const candidate = resolve(base, path.slice(prefix.length) || 'index.html');
        if (!candidate.startsWith(base + sep)) break;
        const file = await realpath(candidate);
        if (!file.startsWith(base + sep)) break;
        const info = await stat(file);
        if (!info.isFile()) break;
        response.writeHead(200, {
          ...headers, 'Content-Type': types[extname(file)] ?? 'application/octet-stream',
          'Content-Length': info.size,
        });
        await pipeline(createReadStream(file), response);
        return;
      }
      response.writeHead(404).end();
    } catch {
      if (!response.headersSent) response.writeHead(404).end();
    }
  });
  await new Promise((ok, fail) => server.once('error', fail).listen(0, '127.0.0.1', ok));
  const origin = `http://127.0.0.1:${server.address().port}`;
  const launch = {
    executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true,
    chromiumSandbox: process.env.OMP_CI_CHROMIUM_SANDBOX === '1',
    args: [
      `--proxy-server=${origin}`,
      `--proxy-bypass-list=<-loopback>;${new URL(origin).host}`,
      '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
      '--force-webrtc-ip-handling-policy=disable_non_proxied_udp',
      '--disable-quic',
    ],
  };
  async function invoke(args) {
    const browser = await chromium.launch(launch);
    try {
      return await runGuest(browser, origin, nativeFiles, args);
    } finally {
      await browser.close();
    }
  }
  try {
    if (cliCommands) {
      const results = [];
      // Stock CLI boots are memory-intensive. Closing a context does not
      // retire Chromium's process-wide caches or utility processes; await
      // complete process shutdown before starting the next invocation.
      for (const args of cliCommands) results.push(await invoke(args));
      return results;
    }
    const result = await invoke();
    if (returnResult) return result;
    if (result.code !== 0) throw Error(`Run Bun worker exited ${result.code}\n${result.stderr}`);
    return result.stdout;
  } finally {
    await new Promise(ok => server.close(ok));
  }
}
