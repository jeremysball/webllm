import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { shellFiles } from './shell-files.mjs';
import {applyPagesBase, resolvePagesBase} from './pages-base.mjs';
import {terminalDefines} from './scripts/terminal-loader.mjs';

// Resolve the served base before any bundle, HTML, or release hashing so
// every artifact agrees on it (see pages-base.mjs).
const pagesBase = resolvePagesBase();

const builtAt = new Date().toISOString();
const buildTimestamp = '<time datetime="' + builtAt + '">' + builtAt.slice(0, 19).replace('T', ' ') + ' UTC</time>';

const onnxDirectory = new URL('./onnx-export/k2-horizon-0.9b-fp16/', import.meta.url);
// The FP16 export is gitignored and absent from clean checkouts (for
// example the Pages workflow); build an empty ONNX catalog then.
const onnxNames = await readdir(onnxDirectory).catch(error => {
  if (error.code !== 'ENOENT') throw error;
  return [];
});
const weights = onnxNames
  .filter((name) => /^model\.[a-z0-9_.]+\.weight$/.test(name)).sort();
const manifest = await Promise.all(['model.onnx', 'tokenizer.json', 'tokenizer_config.json', ...weights]
  .filter(path => onnxNames.includes(path)).map(async (path) => ({
  path,
  bytes: (await stat(new URL(path, onnxDirectory))).size,
})));

const publicDirectory = new URL('./public/', import.meta.url);
const assetsDirectory = new URL('assets/', publicDirectory);
const runBunWorker = await readFile(new URL('runbun/sw.js', publicDirectory))
  .catch(error => {
    if (error.code !== 'ENOENT') throw error;
    return null;
  });
const runBunVersion = runBunWorker
  ? createHash('sha256').update(runBunWorker).digest('hex') : null;
const cliBase = 'runbun/omp-cli/';
const cliFiles = [];
if (runBunVersion) {
  const cli = JSON.parse(await readFile(
    new URL(cliBase + 'manifest.json', publicDirectory), 'utf8'));
  if (!Array.isArray(cli.files) || !cli.files.includes(cli.entry) ||
      cli.files.some(path => typeof path !== 'string' ||
        !path.split('/').every(segment => /^[\w.-]+$/.test(segment) &&
          segment !== '.' && segment !== '..'))) {
    throw new Error('Invalid prepared Browser OMP manifest.');
  }
  for (const file of ['manifest.json', ...cli.files]) {
    const path = cliBase + file;
    cliFiles.push([path, 'public/' + path]);
  }
}
const releaseShellFiles = [...shellFiles, ...cliFiles];
// Bundled Linux files are likewise absent from clean checkouts;
// omit whichever are missing instead of failing the build.
const linuxFiles = (await Promise.all([
  ['seabios.bin', 'public/linux/'], ['vgabios.bin', 'public/linux/'],
  ['buildroot-bzimage68.bin', 'public/linux/'], ['v86.wasm', 'node_modules/v86/build/'],
].map(async ([path, directory]) => {
  try {
    return { path, bytes: (await stat(new URL(directory + path, import.meta.url))).size };
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}))).filter(Boolean);
// The INT4 layout JSON is gitignored like the FP16 export above.
// Stub it when absent so clean checkouts still bundle; packing then
// has no projections and fails closed at use.
const optionalLayout = {
  name: 'optional-int4-layout',
  setup(b) {
    b.onResolve({ filter: /k2-horizon-0.9b-int4\/layout\.json$/ }, args => {
      const target = resolvePath(dirname(args.importer), args.path);
      return existsSync(target) ? undefined :
        { path: 'layout', namespace: 'int4-layout-stub' };
    });
    b.onLoad({ filter: /.*/, namespace: 'int4-layout-stub' }, () => ({
      contents: 'export default {"weights":{}};',
      loader: 'js',
    }));
  },
};
const workerBuild = await build({
  entryPoints: ['public/linux-worker.js', 'public/onnx-pack-worker.js',
    'public/components/int4-verify-worker.ts'], outdir: fileURLToPath(assetsDirectory),
  entryNames: '[name]-[hash]', bundle: true, format: 'esm', minify: true, write: false,
  define: { __LINUX_FILES__: JSON.stringify(linuxFiles),
    __APP_BASE__: JSON.stringify(pagesBase) },
  plugins: [optionalLayout],
});
const workerURL = name => './assets/' + basename(workerBuild.outputFiles
  .find(file => basename(file.path).startsWith(name + '-')).path);
const uiBuild = await build({
  entryPoints: ['public/components/ui.ts'],
  outdir: fileURLToPath(assetsDirectory),
  entryNames: '[name]-[hash]', bundle: true, format: 'esm', minify: true, write: false,
  define: { __APP_BASE__: JSON.stringify(pagesBase) },
  legalComments: 'inline',
});
// Project only public capability bits, never the runtime file list or URLs.
let ompCapabilities = null;
try {
  const descriptorPath = './vendor/omp-runtime/release.json';
  const descriptor = JSON.parse(await readFile(
    new URL(descriptorPath, import.meta.url), 'utf8'));
  if (descriptor?.version === 'omp-read-1') {
    ompCapabilities = {
      version: 'omp-read-1',
      terminal: descriptor.terminal === true,
    };
  }
} catch (error) {
  if (error.code !== 'ENOENT' && !(error instanceof SyntaxError)) throw error;
}
const entryPoints = ['public/pwa.ts', 'public/app.js', 'public/photo.js', 'public/npu.js', 'public/vision-toys.js'];
const { outputFiles, metafile } = await build({
  absWorkingDir: fileURLToPath(new URL('.', import.meta.url)),
  entryPoints,
  outdir: fileURLToPath(assetsDirectory),
  entryNames: '[name]-[hash]',
  chunkNames: '[name]-[hash]',
  bundle: true,
  splitting: true,
  format: 'esm',
  minify: true,
  define: {
    __ONNX_FILES__: JSON.stringify(manifest),
    __LINUX_WORKER_URL__: JSON.stringify(workerURL('linux-worker')),
    __INT4_PACK_WORKER_URL__: JSON.stringify(workerURL('onnx-pack-worker')),
    __INT4_VERIFY_WORKER_URL__: JSON.stringify(workerURL('int4-verify-worker')),
    __OMP_CAPABILITIES__: JSON.stringify(ompCapabilities),
    __BROWSER_OMP_WORKER_VERSION__: JSON.stringify(runBunVersion),
    __APP_BASE__: JSON.stringify(pagesBase),
    ...terminalDefines(),
  },
  legalComments: 'inline',
  metafile: true,
  write: false,
  plugins: [optionalLayout],
});

async function publish(url, content) {
  const pending = new URL(url.href + '.tmp');
  await writeFile(pending, content);
  await rename(pending, url);
}

await mkdir(assetsDirectory, { recursive: true });
const bundles = [...workerBuild.outputFiles, ...outputFiles, ...uiBuild.outputFiles];
await Promise.all(bundles.map(({ path, contents }) =>
  publish(new URL(basename(path), assetsDirectory), contents)
));
// Hashed bundle names change every build. Remove previous releases so the
// assets directory holds exactly the current shell, nothing stale.
const currentBundles = new Set(bundles.map(({ path }) => basename(path)));
for (const name of await readdir(assetsDirectory)) {
  if (!currentBundles.has(name)) {
    await rm(new URL(name, assetsDirectory), { force: true });
  }
}

const scripts = Object.entries(metafile.outputs)
  .filter(([, metadata]) => entryPoints.includes(metadata.entryPoint))
  .map(([path]) => `<script type="module" src="./assets/${basename(path)}"></script>`)
  .concat(uiBuild.outputFiles.map(({ path }) => `<script type="module" src="./assets/${basename(path)}"></script>`))
  .join('\n');
const template = await readFile(new URL('index.html', publicDirectory), 'utf8');
// Lustreware foundations at d68a99ce. Embed its two vendored faces in the offline shell.
let foundations = await readFile(new URL('./vendor/lustreware/foundations.css', import.meta.url), 'utf8');
for (const [reference, local] of [
  ['../specimens/offhand/extended/Offhand-Regular.woff2', './vendor/fonts/offhand/Offhand-Regular.woff2'],
  ['../specimens/register-press/RegisterPress-Regular.woff2', './vendor/fonts/register-press/RegisterPress-Regular.woff2'],
]) {
  const font = await readFile(new URL(local, import.meta.url));
  foundations = foundations.replace(reference, 'data:font/woff2;base64,' + font.toString('base64'));
}
const terminalCSS = await readFile(new URL('./vendor/xterm/xterm.css', import.meta.url), 'utf8');
const html = applyPagesBase(template, pagesBase).replace('<!-- lustreware-foundations -->', () => '<style>' + foundations + '\n' + terminalCSS + '</style>')
  .replace('<!-- build-timestamp -->', () => buildTimestamp)
  .replace('<!-- app-scripts -->', () => scripts);
const worker = await readFile(new URL('sw.js', publicDirectory), 'utf8');
const runtimeFiles = [
  ...['seabios.bin', 'vgabios.bin', 'buildroot-bzimage68.bin'].map((name) => ['linux/' + name, 'public/linux/' + name]),
  ...['v86.wasm', 'v86-fallback.wasm', 'libv86.mjs'].map((name) => ['linux/' + name, 'node_modules/v86/build/' + name]),
  ['runtime/wasm/wllama.wasm', 'node_modules/@wllama/wllama/esm/wasm/wllama.wasm'],
  ['runtime/ort-wasm-simd-threaded.jsep.wasm', 'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm'],
  ...['model.onnx', 'tokenizer.json', 'tokenizer_config.json'].map((name) =>
    ['onnx/' + name, 'onnx-export/k2-horizon-0.9b-fp16/' + name]),
].filter(([, source]) => existsSync(new URL(source, import.meta.url)));
const shellAssets = [...releaseShellFiles.map(([path]) => path),
  ...bundles.map(({ path }) => 'assets/' + basename(path))].sort();
const runtimeAssets = runtimeFiles.map(([path]) => path);
const fileInfo = Object.fromEntries(bundles.map(({ path, contents }) =>
  ['assets/' + basename(path), { bytes: contents.byteLength }]));
for (const [path, source] of [...releaseShellFiles, ...runtimeFiles]) {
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
