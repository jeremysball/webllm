import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { basename } from 'node:path';
import { build } from 'esbuild';
import { models } from '../../public/model-catalog.js';

const catalogSizes = Object.fromEntries(
  models.map(entry => [entry.url, entry.bytes]));

const javascript = 'text/javascript; charset=utf-8';
const inputs = ['app.js', 'pwa.ts', 'photo.js', 'npu.js']
  .map(input => 'public/' + input);
const release = 'f'.repeat(64);
const digest = body => createHash('sha256').update(body).digest('hex');
const read = (path, encoding) => readFile(new URL('../../' + path, import.meta.url), encoding);

export const streamingModel = {
  name: 'streaming-model-fixture',
  setup(builder) {
    builder.onResolve({ filter: /^@wllama\/wllama$/ }, () => ({
      path: 'wllama', namespace: 'streaming-model',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'streaming-model' }, () => ({
      contents: `const saved = Object.entries(${JSON.stringify(catalogSizes)})
        .map(([url, size]) => ({url, size, validate: () => 'valid', files: [], loraUrls: []}));
      export class ModelManager {
        async getModels() { return saved; }
      }
      export class Wllama {
        modelManager = new ModelManager();
        async loadModel() {}
        async exit() {}
        getChatTemplate() { return 'fixture'; }
        createChatCompletion(options) { return window.streamChat(options); }
      }`,
    }));
  },
};

export async function serveBrowserEntry(t, {
  capabilities = null, offline = true, plugins = [streamingModel],
} = {}) {
  const [bundle, ui, template, foundations, terminalCSS, worker, offhand, press] =
    await Promise.all([
      build({
        entryPoints: inputs, metafile: true,
        outdir: 'browser-entry', entryNames: '[name]-[hash]', chunkNames: '[name]-[hash]', bundle: true,
        splitting: true, format: 'esm', write: false, logLevel: 'silent',
        define: {
          __ONNX_FILES__: '[]', __INT4_PACK_WORKER_URL__: '"fixture-worker"',
          __OMP_CAPABILITIES__: JSON.stringify(capabilities),
        },
        plugins,
      }),
      // Production bundles ui.ts separately. A shared test bundle can
      // mask duplicate custom element registrations.
      build({
        entryPoints: ['public/components/ui.ts'],
        outdir: 'browser-entry', entryNames: '[name]-[hash]', bundle: true,
        format: 'esm', write: false, logLevel: 'silent',
        define: { __APP_BASE__: '"/wllama/"' },
      }),
      read('public/index.html', 'utf8'),
      read('vendor/lustreware/foundations.css', 'utf8'),
      read('vendor/xterm/xterm.css', 'utf8'),
      read('public/sw.js', 'utf8'),
      read('vendor/fonts/offhand/Offhand-Regular.woff2'),
      read('vendor/fonts/register-press/RegisterPress-Regular.woff2'),
    ]);
  const css = foundations
    .replace('../specimens/offhand/extended/Offhand-Regular.woff2',
      'data:font/woff2;base64,' + offhand.toString('base64'))
    .replace('../specimens/register-press/RegisterPress-Regular.woff2',
      'data:font/woff2;base64,' + press.toString('base64'));
  const files = new Map();
  const scripts = Object.entries(bundle.metafile.outputs)
    .filter(([, output]) => inputs.includes(output.entryPoint))
    .map(([path]) => path)
    .concat(ui.outputFiles.map(({path}) => path))
    .map(path => `<script type="module" src="./assets/${basename(path)}"></script>`);
  for (const { path, contents } of [...bundle.outputFiles, ...ui.outputFiles]) {
    const name = basename(path);
    files.set('assets/' + name, [contents, javascript]);
  }
  for (const [path, type] of [
    ['manifest.webmanifest', 'application/manifest+json'],
    ['icon-192.png', 'image/png'], ['icon-512.png', 'image/png'],
  ]) {
    files.set(path, [await read('public/' + path), type]);
  }
  const html = template
    .replace('<!-- lustreware-foundations -->', () => `<style>${css}\n${terminalCSS}</style>`)
    .replace('<!-- app-scripts -->', () => scripts.join('\n'));
  if (offline) {
    const shellAssets = [...files.keys()];
    // A small synthetic runtime exercises the real worker without loading a model.
    const runtime = 'runtime/fixture.bin';
    const bytes = Buffer.from('offline fixture runtime');
    files.set(runtime, [bytes, 'application/octet-stream']);
    const fileInfo = Object.fromEntries([...files].map(([path, [body]]) => [
      path, { bytes: body.byteLength, hash: digest(body) },
    ]));
    files.set('sw.js', [
      `const release = '${release}';\n` +
      `const shellAssets = ${JSON.stringify(shellAssets)};\n` +
      `const runtimeAssets = ${JSON.stringify([runtime])};\n` +
      `const fileInfo = ${JSON.stringify(fileInfo)};\n` + worker,
      javascript,
    ]);
  }
  files.set('', [offline ? html.replace('<head>',
    `<head><meta name="offline-release" content="${release}">`) : html,
  'text/html; charset=utf-8']);

  const server = createServer((request, response) => {
    const path = new URL(request.url, 'http://localhost').pathname;
    const entry = path.startsWith('/wllama/') && files.get(path.slice(8));
    if (!entry) {
      response.writeHead(404).end();
      return;
    }
    response.writeHead(200, {
      'Content-Type': entry[1], 'Cache-Control': 'no-store',
      'Cross-Origin-Opener-Policy': 'same-origin',
      'Cross-Origin-Embedder-Policy': 'require-corp',
    }).end(entry[0]);
  }).listen(0, '127.0.0.1');
  t.after(() => { server.close(); server.closeAllConnections(); });
  await once(server, 'listening');
  return `http://127.0.0.1:${server.address().port}/wllama/`;
}
