import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { createReadStream } from 'node:fs';
import { cp, mkdir, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, resolve as resolvePath } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';
import { shellFiles } from './shell-files.mjs';
import {applyPagesBase, resolvePagesBase} from './pages-base.mjs';
import {terminalDefines} from './scripts/terminal-loader.mjs';

// Resolve the served base before any bundle, HTML, or release hashing so
// every artifact agrees on it (see pages-base.mjs).
const pagesBase = resolvePagesBase();

// Explicit input inventory (brief §6/§7): required inputs fail the
// build loudly, listing every missing input at once. Pinned inputs
// below (model/Linux/Browser-OMP bytes) are restored independently by
// Kit and never fetched here; their absence is recorded in the build
// manifest as missingPinned evidence, not silently dropped.
const requiredInputs = [
  'node_modules/@wllama/wllama/esm/wasm/wllama.wasm',
  'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm',
  'node_modules/v86/build/v86.wasm',
  'node_modules/v86/build/v86-fallback.wasm',
  'node_modules/v86/build/libv86.mjs',
  'public/index.html', 'public/sw.js', 'public/manifest.webmanifest',
  'public/icon-192.png', 'public/icon-512.png',
  'vendor/lustreware/foundations.css', 'vendor/xterm/xterm.css',
  'vendor/fonts/offhand/Offhand-Regular.woff2',
  'vendor/fonts/register-press/RegisterPress-Regular.woff2',
  ...shellFiles.map(([, source]) => Array.isArray(source) ? source[0] : source),
];
const missingRequired = [...new Set(requiredInputs)]
  .filter(path => !existsSync(new URL(path, import.meta.url)));
if (missingRequired.length) {
  throw new Error('Missing required build inputs (run `npm ci` and ' +
    'restore the inputs above):\n' + missingRequired.map(path => '  ' + path).join('\n'));
}
const missingPinned = [];
function notePinned(path, feature) {
  if (!existsSync(new URL(path, import.meta.url))) missingPinned.push({path, feature});
}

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
for (const name of ['model.onnx', 'tokenizer.json', 'tokenizer_config.json']) {
  if (!onnxNames.includes(name)) {
    notePinned('onnx-export/k2-horizon-0.9b-fp16/' + name, 'K2 FP16 model (onnx/)');
  }
}
notePinned('onnx-export/k2-horizon-0.9b-int4/model.lm_head.weight.q4',
  'Packed INT4 model (onnx-int4/)');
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
if (!runBunVersion) notePinned('public/runbun/sw.js', 'Browser OMP (runbun/)');
notePinned('vendor/omp-runtime/release.json', 'Browser OMP native runtime (omp-runtime/)');
const xetPaths = ['xet-stream.js', 'hf_xet_wasm.js', 'hf_xet_wasm_bg.wasm',
  'xet-pin.json', 'LICENSE.xet-core'].map(name => [`xet/${name}`, `public/xet/${name}`]);
const hasXet = xetPaths.every(([, source]) => existsSync(new URL(source, import.meta.url)));
const xetFiles = hasXet ? xetPaths : [];
if (hasXet) {
  const pin = JSON.parse(await readFile(new URL('./public/xet/xet-pin.json', import.meta.url)));
  for (const [name, source] of xetFiles.slice(1, 3)) {
    const bytes = await readFile(new URL(source, import.meta.url));
    const digest = createHash('sha256').update(bytes).digest('hex');
    if (pin.sha256[basename(name)] !== digest) throw new Error(`Xet artifact hash mismatch: ${name}`);
  }
} else {
  for (const [, path] of xetPaths) notePinned(path, 'Optional native GGUF Xet transport (xet/)');
}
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
// Reviewed RunBun frame manifest: the pinned worker's __SHELL__ lists every
// asset its install fetches from its scope directory and verifies against a
// truncated SHA-256 (first 8 bytes, hex). Ship exactly those entries as lazy
// same-origin dist assets — never bulk-copy public/runbun/, and never fetch
// them at app startup: the RunBun worker fetches each one at Prepare time.
// The pinned bytes bake the prepare-time base `/wllama/runbun/`; the app
// registers the worker at `${pagesBase}runbun/`, so at any other base the
// baked absolute URLs escape the scope and the frame's registration /
// controller identity check fails closed ("needs its own active service
// worker"). Rebase that one literal prefix in text assets to this build's
// base and rewrite the copied worker's __SHELL__ digests to match the
// rebased bytes. At the default `/wllama/` base this is a no-op and every
// pinned digest is preserved verbatim. Pinned digests are verified against
// the source bytes before any rewrite; a missing or changed asset fails
// the build instead of shipping a worker that cannot install.
const runBunShellFiles = [];
let runBunWorkerBytes = null;
if (runBunVersion) {
  const truncatedSha256 = bytes => createHash('sha256')
    .update(bytes).digest('hex').slice(0, 16);
  const workerText = runBunWorker.toString('utf8');
  const shellMatch = workerText.match(/^var __SHELL__ = (\{.*\});$/m);
  if (!shellMatch) throw new Error('Invalid Run Bun shell manifest.');
  let shell;
  try {
    shell = JSON.parse(shellMatch[1]);
  } catch {
    throw new Error('Invalid Run Bun shell manifest.');
  }
  const shellEntries = Object.entries(shell ?? {});
  const safeShellPath = path => typeof path === 'string' && path.length > 0 &&
    !path.startsWith('/') && !path.includes('\\') &&
    path.split('/').every(segment => /^[\w.-]+$/.test(segment) &&
      segment !== '.' && segment !== '..');
  if (!shellEntries.length ||
      shellEntries.some(([path, hash]) => !safeShellPath(path) ||
        typeof hash !== 'string' || !/^[0-9a-f]{16}$/.test(hash))) {
    throw new Error('Invalid Run Bun shell manifest.');
  }
  const pinnedBase = '/wllama/runbun/';
  const rebasedBase = pagesBase + 'runbun/';
  const textAsset = /\.(?:js|html|json|txt|md)$/;
  const missingShell = [];
  const changedShell = [];
  const rebasedHashes = {};
  for (const [path, hash] of shellEntries) {
    let bytes;
    try {
      bytes = await readFile(new URL('runbun/' + path, publicDirectory));
    } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      missingShell.push(path);
      continue;
    }
    if (truncatedSha256(bytes) !== hash) {
      changedShell.push(path);
      continue;
    }
    if (rebasedBase !== pinnedBase && textAsset.test(path)) {
      const text = bytes.toString('utf8');
      if (text.includes(pinnedBase)) {
        bytes = Buffer.from(text.split(pinnedBase).join(rebasedBase), 'utf8');
        rebasedHashes[path] = truncatedSha256(bytes);
      }
    }
    runBunShellFiles.push({path: 'runbun/' + path, bytes});
  }
  if (missingShell.length || changedShell.length) {
    throw new Error('Run Bun shell assets do not match the pinned manifest: ' +
      [...missingShell.map(path => 'missing runbun/' + path),
        ...changedShell.map(path => 'changed runbun/' + path)].join(', '));
  }
  let rebasedWorker = workerText;
  if (rebasedBase !== pinnedBase && rebasedWorker.includes(pinnedBase)) {
    rebasedWorker = rebasedWorker.split(pinnedBase).join(rebasedBase);
  }
  if (Object.keys(rebasedHashes).length) {
    const rebasedShell = Object.fromEntries(shellEntries
      .map(([path, hash]) => [path, rebasedHashes[path] ?? hash]));
    rebasedWorker = rebasedWorker.replace(shellMatch[1],
      JSON.stringify(rebasedShell));
  }
  runBunWorkerBytes = Buffer.from(rebasedWorker, 'utf8');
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
for (const name of ['seabios.bin', 'vgabios.bin', 'buildroot-bzimage68.bin']) {
  notePinned('public/linux/' + name, 'Linux/v86 guest boot (linux/)');
}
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
    'public/components/int4-verify-worker.ts', 'public/testing-inference-worker.js'], outdir: fileURLToPath(assetsDirectory),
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
  // The pinned Linux installer ships independently of private guest files.
  if (error.code === 'ENOENT') ompCapabilities = {version: 'omp-read-1', terminal: true};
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
    __TEST_INFERENCE_WORKER_URL__: JSON.stringify(workerURL('testing-inference-worker')),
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
  // FP16 model files are deliberately NOT runtimeFiles: gitignored
  // weights must not ship in the distributable just because they
  // exist on disk. They are provisioned in-browser (Prepare model)
  // or supplied by an explicitly approved pin; see excludedPresent.
].filter(([, source]) => existsSync(new URL(source, import.meta.url)));
const unshippedModelFiles = ['model.onnx', 'tokenizer.json', 'tokenizer_config.json']
  .filter(name => onnxNames.includes(name))
  .map(name => ({
    path: 'onnx-export/k2-horizon-0.9b-fp16/' + name,
    reason: 'model weights provisioned in browser; not distributable',
  }));
const shellAssets = [...releaseShellFiles.map(([path]) => path),
  ...bundles.map(({ path }) => 'assets/' + basename(path))].sort();
const runtimeAssets = runtimeFiles.map(([path]) => path);
const fileInfo = Object.fromEntries(bundles.map(({ path, contents }) =>
  ['assets/' + basename(path), { bytes: contents.byteLength }]));
for (const [path, source] of [...releaseShellFiles, ...runtimeFiles, ...xetFiles]) {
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
const finalHtml = html.replace('<head>', `<head>
  <meta name="offline-release" content="${release}">
  <meta name="gguf-runtime-version" content="${fileInfo['runtime/wasm/wllama.wasm'].hash}">
  <meta name="onnx-runtime-version" content="${wasmHash}">`);
const finalWorker = `const release = ${JSON.stringify(release)};\nconst shellAssets = ${JSON.stringify(shellAssets)};\nconst runtimeAssets = ${JSON.stringify(runtimeAssets)};\nconst fileInfo = ${JSON.stringify(fileInfo)};\n${worker}`;
await publish(new URL('index.bundled.html', publicDirectory), finalHtml);
await publish(new URL('sw.bundled.js', publicDirectory), finalWorker);

// Canonical static output: one plain directory (dist/) holding exactly
// the manifest files at their final URLs — real WASM bytes staged, no
// server mapping or gzip .wasm.bin expansion required at any host.
// Absent pinned features stay absent here and are named in
// missingPinned; nothing private (omp-runtime/, initrds, packed INT4)
// is ever materialized into this distributable directory.
const distDirectory = new URL('./dist/', import.meta.url);
await rm(distDirectory, {recursive: true, force: true});
await mkdir(distDirectory, {recursive: true});
const distFiles = new Set();
async function distWrite(path, content) {
  const target = new URL(path, distDirectory);
  await mkdir(dirname(fileURLToPath(target)), {recursive: true});
  await publish(target, content);
  distFiles.add(path);
}
async function distCopy(path, source) {
  const target = new URL(path, distDirectory);
  await mkdir(dirname(fileURLToPath(target)), {recursive: true});
  await cp(new URL(source, import.meta.url), target, {recursive: false});
  distFiles.add(path);
}
await distWrite('index.html', finalHtml);
await distWrite('latest/index.html', finalHtml);
await distWrite('sw.js', finalWorker);
for (const {path, contents} of bundles) {
  await distWrite('assets/' + basename(path), contents);
}
for (const [path, source] of [...releaseShellFiles, ...runtimeFiles, ...xetFiles]) {
  if (!distFiles.has(path)) await distCopy(path, source);
}
// Explicit approved Browser OMP artifacts only (manifest-hashable):
// the service-worker entry, its reviewed __SHELL__ frame assets, and
// the validated omp-cli file list already in releaseShellFiles. Never
// bulk-copy public/runbun/ — unreviewed or private content may exist
// there. Frame assets stay out of the parent shell precache: they are
// lazy, fetched and hash-verified by the RunBun worker at Prepare.
if (runBunVersion) {
  await distWrite('runbun/sw.js', runBunWorkerBytes);
  for (const {path, bytes} of runBunShellFiles) {
    if (!distFiles.has(path)) await distWrite(path, bytes);
  }
}
const manifestFiles = [];
for (const path of [...distFiles].sort()) {
  const bytes = await readFile(new URL(path, distDirectory));
  manifestFiles.push({path, bytes: bytes.length,
    sha256: createHash('sha256').update(bytes).digest('hex')});
}
await distWrite('build-manifest.json', JSON.stringify({
  schema: 1, release, base: pagesBase, builtAt,
  completeShell: true, missingRequired: [], missingPinned,
  excludedPresent: unshippedModelFiles, files: manifestFiles,
}, null, 1) + '\n');
console.log('Canonical static build: dist/ with', manifestFiles.length, 'files;',
  missingPinned.length ? 'missing pinned: ' + missingPinned.map(f => f.path).join(', ')
    : 'no pinned inputs missing');
