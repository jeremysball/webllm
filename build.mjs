import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { shellFiles } from './shell-files.mjs';

const builtAt = new Date().toISOString();
const buildTimestamp = '<time datetime="' + builtAt + '">' + builtAt.slice(0, 19).replace('T', ' ') + ' UTC</time>';

const manifest = [];

const publicDirectory = new URL('./public/', import.meta.url);
const assetsDirectory = new URL('assets/', publicDirectory);
const layoutBytes = await readFile(new URL('pages-int4-layout.json', publicDirectory));
if (createHash('sha256').update(layoutBytes).digest('hex') !==
    '4a8dcbd8aa253d8ec2a2e4fb08b98600ba324b8dad983677b343b2d9975ff987')
  throw new Error('Pages INT4 graph metadata does not match the public exporter pin.');
const pagesInt4Layout = {
  name: 'pinned-pages-int4-layout',
  setup(builder) {
    builder.onResolve({filter: /layout[.]json$/}, ({path}) =>
      path === '../onnx-export/k2-horizon-0.9b-int4/layout.json'
        ? {path, namespace: 'pages-int4'} : undefined);
    builder.onLoad({filter: /.*/, namespace: 'pages-int4'}, () => ({
      contents: layoutBytes, loader: 'json',
    }));
  },
};
const k2License = await readFile(new URL('packed-notices/LICENSE', import.meta.url), 'utf8');
const pagesK2Notice = [
  'K2 Horizon 0.9B — Pages INT4 preparation',
  'Upstream: Institute of Foundation Models (IFM)',
  'https://huggingface.co/IFM/K2-Horizon-0.9B/tree/6b4f28e81b8a77c8b44465a93a452eea198d4ceb',
  'Apache License 2.0; the pinned upstream text follows.',
  'Pages distributes derivative INT4 graph metadata, not model weights.',
  'Prepare downloads pinned IFM BF16 ranges and tokenizers. It converts the',
  'weights and normalizes the tokenizers locally for this derivative export.',
  'This is not an official IFM INT4 distribution or an IFM endorsement.',
].join('\n');
const workerBuild = await build({
  entryPoints: {
    'onnx-pack-worker': 'public/onnx-pack-worker.js',
    'int4-verify-worker': 'public/components/int4-verify-worker.ts',
  },
  outdir: fileURLToPath(assetsDirectory),
  entryNames: '[name]-[hash]', bundle: true, format: 'esm', minify: true,
  legalComments: 'inline',
  banner: {js: '/*! ' + pagesK2Notice + '\n\n' + k2License + '*/'},
  write: false,
});
const workerURL = name => './assets/' + basename(workerBuild.outputFiles
  .find(({path}) => basename(path).startsWith(name + '-')).path);
const uiBuild = await build({
  entryPoints: ['public/components/ui.ts'],
  outdir: fileURLToPath(assetsDirectory),
  entryNames: '[name]-[hash]', bundle: true, format: 'esm', minify: true, write: false,
  legalComments: 'inline',
});
// Does not embed or distribute a guest; the browser verifies the pinned public package.
const ompCapabilities = { version: 'omp-read-1', terminal: true };
const isolation = await build({
  entryPoints: ['public/components/pages-isolation.ts'],
  outdir: fileURLToPath(assetsDirectory),
  entryNames: '[name]-[hash]', bundle: true, format: 'esm', minify: true,
  write: false,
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
  plugins: [pagesInt4Layout],
  format: 'esm',
  minify: true,
  define: {
    __ONNX_FILES__: JSON.stringify(manifest),
    __PAGES_INT4__: 'true',
    __LINUX_WORKER_URL__: 'null',
    __INT4_PACK_WORKER_URL__: JSON.stringify(workerURL('onnx-pack-worker')),
    __INT4_VERIFY_WORKER_URL__: JSON.stringify(workerURL('int4-verify-worker')),
    __OMP_CAPABILITIES__: JSON.stringify(ompCapabilities),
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
const bundles = [...workerBuild.outputFiles, ...outputFiles, ...uiBuild.outputFiles, ...isolation.outputFiles];
await Promise.all(bundles.map(({ path, contents }) =>
  publish(new URL(basename(path), assetsDirectory), contents)
));

const scripts = Object.entries(metafile.outputs)
  .filter(([, metadata]) => entryPoints.includes(metadata.entryPoint))
  .map(([path]) => `<script type="module" src="./assets/${basename(path)}"></script>`)
  .concat(uiBuild.outputFiles.map(({ path }) => `<script type="module" src="./assets/${basename(path)}"></script>`))
  .concat(isolation.outputFiles.map(({path}) =>
    '<script type="module" src="./assets/' + basename(path) + '"></script>'))
  .join('\n');
const template = await readFile(new URL('index.html', publicDirectory), 'utf8');
const foundations = await readFile(
  new URL('./vendor/lustreware/foundations.css', import.meta.url), 'utf8');
const terminalCSS = await readFile(new URL('./vendor/xterm/xterm.css', import.meta.url), 'utf8');
const html = template.replace('<!-- lustreware-foundations -->', () => '<style>' + foundations + '\n' + terminalCSS + '</style>')
  .replace('<!-- build-timestamp -->', () => buildTimestamp)
  .replace('<!-- app-scripts -->', () => scripts);
const workerSource = await readFile(new URL('sw.js', publicDirectory), 'utf8');
const seam = 'event.respondWith(/* pages-isolation */';
if (workerSource.split(seam).length !== 2)
  throw new Error('Expected exactly one mapped Pages worker response hook.');
const { outputFiles: [wrapper] } = await build({
  entryPoints: ['public/components/pages-isolation-response.ts'],
  bundle: true, format: 'iife', globalName: 'pagesIsolation', minify: true,
  write: false,
});
const worker = wrapper.text + workerSource.replace(seam,
  'pagesIsolation.respond(event, path, ');

const runtimeFiles = [
  ['runtime/wasm/wllama.wasm',
    'node_modules/@wllama/wllama/esm/wasm/wllama.wasm'],
  ['runtime/ort-wasm-simd-threaded.jsep.wasm',
    'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm'],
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
const wasmHash = fileInfo['runtime/ort-wasm-simd-threaded.jsep.wasm'].hash;
await publish(new URL('index.bundled.html', publicDirectory),
  html.replace('<head>', `<head>
  <meta name="offline-release" content="${release}">
  <meta name="gguf-runtime-version" content="${fileInfo['runtime/wasm/wllama.wasm'].hash}">
  <meta name="onnx-runtime-version" content="${wasmHash}">`));
await publish(new URL('sw.bundled.js', publicDirectory),
  `const release = ${JSON.stringify(release)};\nconst shellAssets = ${JSON.stringify(shellAssets)};\nconst runtimeAssets = ${JSON.stringify(runtimeAssets)};\nconst fileInfo = ${JSON.stringify(fileInfo)};\n${worker}`);
