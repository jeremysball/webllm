import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

// Runs only the explicitly supplied CLI and never runs project scripts.
const [runtimeArg, cliArg, terminalArg, mode] = process.argv.slice(2);
if (!runtimeArg || !cliArg || (mode && !['--interactive', '--interactive-proof', '--sqlite', '--fs', '--stream', '--ps', '--offline-frame'].includes(mode))) {
  throw Error('Usage: node scripts/runbun/test/probe.mjs RUNTIME_DIR CLI_DIR [TERMINAL_WASM] [--interactive|--interactive-proof|--sqlite|--fs|--stream|--ps|--offline-frame]');
}
const runtime = resolve(runtimeArg);
const cli = resolve(cliArg);
const terminal = terminalArg && resolve(terminalArg);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const types = { '.html': 'text/html', '.js': 'text/javascript', '.wasm': 'application/wasm', '.json': 'application/json', '.css': 'text/css' };

async function probeOfflineFrame(page) {
  await page.evaluate(async () => {
    const { connectRunBun } = await import('/wllama/components/runbun/session.js');
    window.probeConnect = connectRunBun;
    const registration = await navigator.serviceWorker.register('/wllama/runbun/sw.js?version=probe', {
      scope: '/wllama/runbun/',
    });
    const worker = registration.installing ?? registration.waiting ?? registration.active;
    if (!worker) throw Error('Nested worker registration did not start');
    await new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(Error('Nested worker activation timed out')), 30_000);
      function check() {
        if (worker.state !== 'activated' && worker.state !== 'redundant') return;
        clearTimeout(timer);
        worker.removeEventListener('statechange', check);
        if (worker.state === 'activated') resolve();
        else reject(Error('Nested worker offline install failed'));
      }
      worker.addEventListener('statechange', check);
      check();
    });
  });
  await page.context().setOffline(true);
  await page.evaluate(async () => {
    const session = await window.probeConnect();
    await session.close();
  });
  process.stdout.write('Offline nested Run Bun frame handshake: OK\n');
  return { code: 0 };
}

const server = createServer(async (request, response) => {
  response.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  response.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  response.setHeader('Cross-Origin-Resource-Policy', 'same-origin');
  try {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (path === '/wllama/') {
      response.writeHead(200, { 'Content-Type': 'text/html' });
      response.end('<!doctype html><title>Run Bun browser probe</title>');
      return;
    }
    let base;
    let name;
    if (path.startsWith('/wllama/components/runbun/')) {
      base = join(root, 'public/components/runbun');
      name = path.slice('/wllama/components/runbun/'.length);
    } else if (path.startsWith('/wllama/runbun/omp-cli/')) {
      base = cli;
      name = path.slice('/wllama/runbun/omp-cli/'.length);
    } else if (path === '/wllama/terminal.wasm' && terminal) {
      base = terminal;
      name = '';
    } else if (path.startsWith('/wllama/runbun/')) {
      base = runtime;
      name = path.slice('/wllama/runbun/'.length) || 'index.html';
    } else {
      response.writeHead(404).end();
      return;
    }
    const file = resolve(base, name);
    if (file !== base && !file.startsWith(base + sep)) throw Error('Invalid path');
    const bytes = await readFile(file);
    response.writeHead(200, { 'Content-Type': types[extname(file)] ?? 'application/octet-stream' });
    response.end(bytes);
  } catch (error) {
    response.writeHead(404).end(String(error));
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const browser = await chromium.launch({ executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true });
try {
  const page = await browser.newPage();
  page.on('console', message => process.stderr.write(`browser ${message.type()}: ${message.text()}\n`));
  page.on('pageerror', error => process.stderr.write(`browser error: ${error.stack}\n`));
  await page.exposeFunction('probeOutput', (fd, text) => (fd === 2 ? process.stderr : process.stdout).write(text));
  page.on('response', response => {
    if (response.status() >= 400) process.stderr.write(`HTTP ${response.status()} ${response.url()}\n`);
  });
  page.on('requestfailed', request => process.stderr.write(`request failed: ${request.url()} ${request.failure()?.errorText}\n`));
  page.on('worker', worker => worker.on('console', message => process.stderr.write(`worker ${message.type()}: ${message.text()}\n`)));
  if (mode === '--interactive') {
    if (process.stdin.isTTY) process.stdin.setRawMode(true);
    process.stdin.on('data', bytes => {
      void page.evaluate(data => window.probeStdin?.(new Uint8Array(data)), [...bytes]);
    });
    process.stdin.resume();
  }
  await page.goto(`http://127.0.0.1:${server.address().port}/wllama/`);
  const result = mode === '--offline-frame' ? await probeOfflineFrame(page) : await page.evaluate(async ({ terminal, interactive, proof, sqlite, fs, ipcCommand }) => {
    const { connectRunBun } = await import('/wllama/components/runbun/session.js');
    const manifestResponse = await fetch('/wllama/runbun/omp-cli/manifest.json');
    if (!manifestResponse.ok) throw Error(`CLI manifest: ${manifestResponse.status}`);
    const manifest = await manifestResponse.json();
    const mount = 'node_modules/@oh-my-pi/pi-coding-agent';
    const files = new Map();
    for (const path of manifest.files) {
      const response = await fetch(`/wllama/runbun/omp-cli/${path}`);
      if (!response.ok) throw Error(`CLI asset ${path}: ${response.status}`);
      files.set(path.startsWith('omp/native/') ? path : `${mount}/${path}`, new Uint8Array(await response.arrayBuffer()));
    }
    if (terminal) {
      const response = await fetch('/wllama/terminal.wasm');
      if (!response.ok) throw Error(`Terminal wasm: ${response.status}`);
      files.set('omp/native/terminal.wasm', new Uint8Array(await response.arrayBuffer()));
    }
    if (sqlite) {
      files.set('probe-sqlite.mjs', new TextEncoder().encode(`
import { Database } from "bun:sqlite";
const db = new Database("/workspace/probe.sqlite");
db.run("CREATE TABLE proof (value TEXT)");
db.query("INSERT INTO proof VALUES (?)").run("original-runbun");
db.close();
const reopened = new Database("/workspace/probe.sqlite");
const row = reopened.query("SELECT value FROM proof").get();
if (row?.value !== "original-runbun") throw new Error("SQLite VFS persistence failed");
reopened.close();
console.log("Run Bun SQLite file reopen: OK");
`));
    }
    if (fs) {
      files.set('probe-fs.mjs', new TextEncoder().encode(`
import { mkdirSync, lstatSync, writeFileSync, openSync, closeSync, chmodSync, renameSync } from "node:fs";
const privateDir = "/home/user/.omp/run/session-owners";
mkdirSync(privateDir, { recursive: true, mode: 0o700 });
mkdirSync("/workspace/public");
const sample = Bun.file("public/smoke-input.txt");
writeFileSync("/workspace/public/smoke-input.txt", "kiln-panda\\n", { mode: 0o600 });
const fileStat = await sample.slice(0, 3).stat();
if (!fileStat.isFile() || fileStat.isDirectory() || fileStat.size !== 11 || (fileStat.mode & 0o777) !== 0o600 ||
    !Number.isFinite(fileStat.mtimeMs) || await sample.text() !== "kiln-panda\\n") throw Error("Bun.file().stat() file metadata mismatch");
const dirStat = await Bun.file(new URL("file:///workspace/public")).stat();
if (!dirStat.isDirectory() || dirStat.isFile()) throw Error("Bun.file().stat() directory metadata mismatch");
await Bun.file("public/not-mounted.txt").stat().then(
  () => { throw Error("Bun.file().stat() accepted a missing file"); },
  error => {
    if (error.code !== "ENOENT" || error.syscall !== "stat" || error.path !== "public/not-mounted.txt") throw error;
  },
);
console.log("Run Bun Bun.file().stat() VFS file, directory and ENOENT: OK");
writeFileSync(privateDir + "/private", "a", { mode: 0o600 });
writeFileSync(privateDir + "/private", "b", { mode: 0o644 });
closeSync(openSync(privateDir + "/open", "w", 0o600));
renameSync(privateDir + "/open", privateDir + "/moved");
chmodSync(privateDir + "/moved", 0o640);
const bits = path => (lstatSync(path).mode & 0o777).toString(8);
const result = { privateDir: bits(privateDir), publicDir: bits("/workspace/public"), privateFile: bits(privateDir + "/private"), chmodFile: bits(privateDir + "/moved"), uid: lstatSync(privateDir).uid, processUid: process.getuid?.() };
console.log(JSON.stringify(result));
if (result.privateDir !== "700" || result.publicDir !== "755" || result.privateFile !== "600" || result.chmodFile !== "640" || result.uid !== result.processUid) throw Error("Virtual mode metadata mismatch");
`));
    }
    const decoder = { 1: new TextDecoder(), 2: new TextDecoder() };
    let finish;
    const exited = new Promise(resolve => { finish = resolve; });
    let finishProof;
    const proved = new Promise(resolve => { finishProof = resolve; });
    let sentProofInput = false;
    let proofOutput = '';
    let ipcOutput = '';
    let inputReady = false;
    const queued = [];
    window.probeStdin = bytes => {
      if (inputReady) session.stdin(bytes);
      else queued.push(bytes);
    };
    const session = await connectRunBun({
      onOutput(fd, bytes) {
        const text = decoder[fd].decode(bytes, { stream: true });
        void window.probeOutput(fd, text);
        if (ipcCommand) ipcOutput += text;
        if (!proof || fd !== 1) return;
        proofOutput = (proofOutput + text).slice(-131072);
        if (!sentProofInput && proofOutput.includes('Select provider to login')) {
          sentProofInput = true;
          proofOutput = '';
          window.probeStdin(new TextEncoder().encode('\x1b[B'));
        } else if (sentProofInput && /❯(?:\x1b\[[0-9;?]*[a-zA-Z]|\s)*OpenAI/.test(proofOutput)) {
          finishProof(0);
        }
      },
      onExit(code) { finish(code); },
      onFileChange(path, data) {
        if (path.includes('/.omp/logs/') && data != null) {
          void window.probeOutput(2, typeof data === 'string' ? data : new TextDecoder().decode(data));
        }
      },
      onInputReady(on) {
        inputReady = on;
        if (on) while (queued.length) session.stdin(queued.shift());
      },
    });
    try {
      const started = await session.start({
        entry: sqlite ? 'probe-sqlite.mjs' : fs ? 'probe-fs.mjs' : `${mount}/${manifest.entry}`,
        files,
        dirs: ['workspace', 'home/user/.omp/agent'],
        cwd: '/workspace',
        env: { HOME: '/home/user', PI_CODING_AGENT_DIR: '/home/user/.omp/agent', TERM: 'xterm-256color' },
        args: ipcCommand ? [ipcCommand] : interactive || sqlite || fs ? [] : ['--help'],
        allowProjectScripts: false,
      });
      if (proof && started.exitCode !== null) throw Error(`CLI exited ${started.exitCode} before interactive input proof`);
      const code = started.exitCode ?? await (proof ? Promise.race([
        proved,
        exited.then(code => { throw Error(`CLI exited ${code} before interactive input proof`); }),
        new Promise((_, reject) => setTimeout(() => reject(Error('Interactive input proof timed out')), 240_000)),
      ]) : interactive ? exited : Promise.race([
        exited,
        new Promise((_, reject) => setTimeout(() => reject(Error('CLI did not exit within 30 seconds')), 30_000)),
      ]));
      if (ipcCommand && (code === 0 || !ipcOutput.includes('requires Linux mode'))) {
        throw Error(`Expected ${ipcCommand} to report requires Linux mode and fail; got exit ${code}`);
      }
      return { code };
    } finally {
      await session.close();
    }
  }, { terminal: Boolean(terminal), interactive: mode === '--interactive' || mode === '--interactive-proof', proof: mode === '--interactive-proof', sqlite: mode === '--sqlite', fs: mode === '--fs', ipcCommand: mode === '--stream' ? 'stream' : mode === '--ps' ? 'ps' : null });
  process.stderr.write(mode === '--interactive-proof'
    ? '\nInteractive input proof: selection moved to OpenAI\n'
    : `\nOriginal OMP exit code: ${result.code}\n`);
  if (result.code !== 0 && mode !== '--stream' && mode !== '--ps') process.exitCode = 1;
} finally {
  if (mode === '--interactive') {
    process.stdin.pause();
    if (process.stdin.isTTY) process.stdin.setRawMode(false);
  }
  await browser.close();
  await new Promise(resolve => server.close(resolve));
}
