import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { extname, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const [runtimeArg] = process.argv.slice(2);
if (!runtimeArg) throw Error('Usage: node scripts/omp-native/search/probe.mjs RUNBUN_DIR');
const runtime = resolve(runtimeArg);
const root = fileURLToPath(new URL('../../../', import.meta.url));
const sessionAssets = resolve(root, 'public/components/runbun');
const bundle = execFileSync('bun', [
  'build', '--target=bun', fileURLToPath(new URL('./test/fixture.mjs', import.meta.url)),
], { encoding: 'utf8' });
const headers = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
  'Cross-Origin-Resource-Policy': 'same-origin',
};
const types = new Map([
  ['.html', 'text/html'], ['.js', 'text/javascript'], ['.wasm', 'application/wasm'],
  ['.json', 'application/json'], ['.css', 'text/css'],
]);
const routes = new Map([
  ['/wllama/components/runbun/', sessionAssets], ['/wllama/runbun/', runtime],
]);
const server = createServer(async (request, response) => {
  try {
    const path = decodeURIComponent(new URL(request.url, 'http://localhost').pathname);
    if (path === '/wllama/') {
      response.writeHead(200, { ...headers, 'Content-Type': 'text/html' });
      response.end('<!doctype html><title>Run Bun VFS search probe</title>');
      return;
    }
    for (const [prefix, base] of routes) {
      if (!path.startsWith(prefix)) continue;
      const file = resolve(base, path.slice(prefix.length) || 'index.html');
      if (!file.startsWith(base + sep)) break;
      const bytes = await readFile(file);
      response.writeHead(200, {
        ...headers, 'Content-Type': types.get(extname(file)) ?? 'application/octet-stream',
      });
      response.end(bytes);
      return;
    }
    response.writeHead(404).end();
  } catch (error) {
    response.writeHead(404).end(String(error));
  }
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
let browser;
try {
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium', headless: true,
  });
  const page = await browser.newPage();
  const output = [];
  page.on('pageerror', error => console.error(error));
  await page.exposeFunction('probeOutput', (fd, text) => {
    output.push(text);
    (fd === 2 ? process.stderr : process.stdout).write(text);
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/wllama/`);
  const code = await page.evaluate(async source => {
    const { connectRunBun } = await import('/wllama/components/runbun/session.js');
    const files = new Map(Object.entries({
      'fixtures/search.js': source,
      'workspace/.gitignore': '*.ts\n!a.ts\n!z.ts\n!binary.ts\n!src/*.ts\n!node_modules/**/*.ts\nignored/\n',
      'workspace/.git/info/exclude': 'private.log\n',
      'workspace/.hidden.ts': 'needle hidden\n',
      'workspace/{rule}-guide.md': 'a documentation page',
      'workspace/a.ts': 'prefix\nfirst NEEDLE\nsuffix line\n',
      'workspace/binary.ts': '\u0000needle binary\n',
      'workspace/ignored/secret.ts': 'never find needle\n',
      'workspace/private.log': 'never find needle\n',
      'workspace/private.ts': 'never find needle\n',
      'workspace/node_modules/dep/main.ts': 'dependency needle\n',
      'workspace/sizes/aaa.log': `needle oversized\n${'filler '.repeat(650_000)}`,
      'workspace/sizes/zzz.log': 'needle run-bun\n',
      'workspace/src/.ignore': 'drop.ts\n',
      'workspace/src/drop.ts': 'never find needle\n',
      'workspace/src/keep.ts': 'before\nneedle retained\nafter\n',
      'workspace/src/nested.ts': 'needle in nested\n',
      'workspace/z.ts': 'needle first\nline in between\nneedle last\n',
    }));
    const decoder = new TextDecoder();
    const exited = Promise.withResolvers();
    const session = await connectRunBun({
      onOutput(fd, bytes) { void window.probeOutput(fd, decoder.decode(bytes, { stream: true })); },
      onExit: exited.resolve,
    });
    try {
      const started = await session.start({
        entry: 'fixtures/search.js', files, dirs: ['workspace'], cwd: '/workspace',
        allowProjectScripts: false,
      });
      const timeout = setTimeout(() => exited.reject(Error('Search fixture timed out')), 15_000);
      try { return started.exitCode ?? await exited.promise; }
      finally { clearTimeout(timeout); }
    } finally {
      await session.close();
    }
  }, bundle);
  if (code !== 0 || !output.join('').includes('Run Bun VFS search fixture passed')) {
    throw Error(`Search fixture exited ${code} without its success marker`);
  }
} finally {
  await browser?.close();
  await new Promise(resolve => server.close(resolve));
}
