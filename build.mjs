import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import {
  availableFiles, int4Directory, linuxAssets, onnxAssets, ompAssets,
  missingInt4Layout,
} from './local-assets.mjs';

const epoch = process.env.SOURCE_DATE_EPOCH;
if (epoch !== undefined && !/^\d+$/.test(epoch)) {
  throw new Error('SOURCE_DATE_EPOCH must be Unix seconds.');
}
const builtAt = (epoch === undefined ? new Date() :
  new Date(Number(epoch) * 1000)).toISOString();
const buildTimestamp = '<time datetime="' + builtAt + '">' + builtAt.slice(0, 19).replace('T', ' ') + ' UTC</time>';

const publicDirectory = new URL('./public/', import.meta.url);
const assetsDirectory = new URL('assets/', publicDirectory);
const [onnx, linux, omp, int4] = await Promise.all([
  onnxAssets(), linuxAssets(), ompAssets(),
  availableFiles([{ source: int4Directory + 'layout.json' }]),
]);
const manifest = onnx.map(({ path, bytes }) => ({ path, bytes }));
const linuxFiles = linux
  .filter(({ path }) => path.endsWith('.bin') || path === 'v86.wasm')
  .map(({ path, bytes }) => ({ path, bytes }));
const workers = [
  ...(linux.length ? ['public/linux-worker.js'] : []),
  ...(onnx.length && int4.length ? ['public/onnx-pack-worker.js'] : []),
];
const workerFiles = workers.length ? (await build({
  entryPoints: workers, outdir: fileURLToPath(assetsDirectory),
  entryNames: '[name]-[hash]', bundle: true, format: 'esm', minify: true,
  write: false, define: { __LINUX_FILES__: JSON.stringify(linuxFiles) },
})).outputFiles : [];
function workerURL(name) {
  const file = workerFiles.find(({ path }) =>
    basename(path).startsWith(name + '-'));
  return file ? './assets/' + basename(file.path) : null;
}
const uiBuild = await build({
  entryPoints: ['public/components/ui.ts'],
  outdir: fileURLToPath(assetsDirectory),
  entryNames: '[name]-[hash]', bundle: true, format: 'esm', minify: true, write: false,
  legalComments: 'inline',
});
const entryPoints = ['public/pwa.js', 'public/app.js', 'public/photo.js', 'public/npu.js'];
const { outputFiles, metafile } = await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints,
  outdir: fileURLToPath(assetsDirectory),
  entryNames: '[name]-[hash]',
  chunkNames: '[name]-[hash]',
  bundle: true,
  splitting: true,
  plugins: int4.length ? [] : [missingInt4Layout()],
  format: 'esm',
  minify: true,
  define: {
    __ONNX_FILES__: JSON.stringify(manifest),
    __INT4_LAYOUT_AVAILABLE__: JSON.stringify(Boolean(int4.length)),
    __LINUX_WORKER_URL__: JSON.stringify(workerURL('linux-worker')),
    __INT4_PACK_WORKER_URL__: JSON.stringify(workerURL('onnx-pack-worker')),
    __OMP_CAPABILITIES__: JSON.stringify(omp.capabilities ??
      { version: 'omp-read-1', terminal: true }),
  },
  legalComments: 'inline',
  metafile: true,
  write: false,
});

async function publish(url, content) {
  const pending = new URL(url.href + '.tmp');
  await writeFile(pending, content);
  await rename(pending, url);
}

await mkdir(assetsDirectory, { recursive: true });
const bundles = [...workerFiles, ...outputFiles, ...uiBuild.outputFiles];
await Promise.all(bundles.map(({ path, contents }) =>
  publish(new URL(basename(path), assetsDirectory), contents)
));

const scripts = Object.entries(metafile.outputs)
  .filter(([, metadata]) => entryPoints.includes(metadata.entryPoint))
  .map(([path]) => `<script type="module" src="./assets/${basename(path)}"></script>`)
  .concat(uiBuild.outputFiles.map(({ path }) => `<script type="module" src="./assets/${basename(path)}"></script>`))
  .join('\n');
const template = await readFile(new URL('index.html', publicDirectory), 'utf8');
const terminalCSS = await readFile(
  new URL('./vendor/xterm/xterm.css', import.meta.url), 'utf8');
const publicBase = process.env.WEBLLM_PAGES_BASE;
if (publicBase !== undefined && publicBase !== '/webllm/') {
  throw new Error('Unexpected public Pages base');
}
const html = (publicBase ? template.replace('<base href="/wllama/">',
  '<base href="' + publicBase + '">') : template).replace('<!-- terminal-styles -->',
  () => '<style>' + terminalCSS + '</style>')
  .replace('<!-- build-timestamp -->', () => buildTimestamp)
  .replace('<!-- app-scripts -->', () => scripts);
const worker = await readFile(new URL('sw.js', publicDirectory), 'utf8');
const shellFiles = ['manifest.webmanifest', 'icon-192.png', 'icon-512.png']
  .map((path) => [path, 'public/' + path]);
const runtimeFiles = [
  ...linux.map(({ path, source }) => ['linux/' + path, source]),
  ['runtime/wasm/wllama.wasm',
    'node_modules/@wllama/wllama/esm/wasm/wllama.wasm'],
  ['runtime/ort-wasm-simd-threaded.jsep.wasm',
    'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm'],
  ...onnx.filter(({ path }) => !path.endsWith('.weight'))
    .map(({ path, source }) => ['onnx/' + path, source]),
];
const shellAssets = [...shellFiles.map(([path]) => path), ...bundles.map(({ path }) => 'assets/' + basename(path))].sort();
const runtimeAssets = runtimeFiles.map(([path]) => path);
const fileInfo = Object.fromEntries(bundles.map(({ path, contents }) =>
  ['assets/' + basename(path), { bytes: contents.byteLength }]));
for (const [path, source] of [...shellFiles, ...runtimeFiles]) {
  const fileHash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(new URL(source, import.meta.url))) {
    bytes += chunk.length;
    fileHash.update(chunk);
  }
  fileInfo[path] = { bytes, hash: fileHash.digest('hex') };
}
const hash = createHash('sha256').update(JSON.stringify([html, worker, shellAssets, runtimeAssets, fileInfo]));
const release = hash.digest('hex');
await publish(new URL('index.bundled.html', publicDirectory),
  html.replace('<head>', `<head>\n  <meta name="offline-release" content="${release}">`));
await publish(new URL('sw.bundled.js', publicDirectory),
  `const release = ${JSON.stringify(release)};\nconst shellAssets = ${JSON.stringify(shellAssets)};\nconst runtimeAssets = ${JSON.stringify(runtimeAssets)};\nconst fileInfo = ${JSON.stringify(fileInfo)};\n${worker}`);
