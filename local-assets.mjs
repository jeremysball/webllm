import { readFile, stat } from 'node:fs/promises';

export async function optionalFile(read) {
  try {
    return await read();
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return null;
  }
}

export async function availableFiles(entries, inspect = stat) {
  const assets = await Promise.all(entries.map(async (asset) => {
    const info = await optionalFile(() => inspect(
      new URL(asset.source, import.meta.url)));
    if (!info) return null;
    if (!info.isFile() || !info.size ||
        (asset.bytes !== undefined && info.size !== asset.bytes)) {
      throw new Error('Invalid local asset: ' + asset.source);
    }
    return { ...asset, bytes: info.size };
  }));
  return assets.every(Boolean) ? assets : [];
}

const binary = 'application/octet-stream';
const wasm = 'application/wasm';
const javascript = 'text/javascript; charset=utf-8';
const text = 'text/plain; charset=utf-8';
const json = 'application/json';

export function linuxAssets() {
  return availableFiles([
    ...['seabios.bin', 'vgabios.bin', 'buildroot-bzimage68.bin']
      .map(path => ({ path, source: 'public/linux/' + path, type: binary })),
    ...[['v86.wasm', wasm], ['v86-fallback.wasm', wasm],
      ['libv86.mjs', javascript]].map(([path, type]) => ({
      path, source: 'node_modules/v86/build/' + path, type,
    })),
  ]);
}

export const int4Directory = 'onnx-export/k2-horizon-0.9b-int4/';

export async function onnxAssets() {
  const directory = 'onnx-export/k2-horizon-0.9b-fp16/';
  const { tensors } = JSON.parse(await readFile(
    new URL('public/k2-tensors.json', import.meta.url), 'utf8'));
  return availableFiles([
    ...['model.onnx', 'tokenizer.json', 'tokenizer_config.json'].map(path => ({
      path, source: directory + path, type: path.endsWith('.json') ? json : binary,
    })),
    ...Object.entries(tensors).map(([path, [start, end]]) => ({
      path, source: directory + path, type: binary, bytes: end - start,
    })),
  ]);
}

export async function ompAssets() {
  const asset = (path, type) => ({
    path, type, source: 'vendor/omp-runtime/' + path,
  });
  const files = await availableFiles([
    asset('release.json', json), asset('NOTICES.txt', text),
    asset('libv86.mjs', javascript), asset('v86.wasm', wasm),
    ...['seabios.bin', 'vgabios.bin', 'linux', 'omp-private.initrd.gz']
      .map(path => asset(path, binary)),
  ]);
  const descriptor = await optionalFile(() => readFile(
    new URL('vendor/omp-runtime/release.json', import.meta.url), 'utf8'));
  if (descriptor === null) return { files: [], capabilities: null };
  const release = JSON.parse(descriptor);
  if (!files.length || release?.version !== 'omp-read-1') {
    return { files: [], capabilities: null };
  }
  // Terminal boots from the browser-imported package, not this route.
  const terminal = await availableFiles([asset('terminal-layer.gz', binary)]);
  return {
    files: [...files, ...terminal],
    capabilities: { version: 'omp-read-1', terminal: release.terminal === true },
  };
}

// A source-only build contains no generated INT4 graph/layout asset.
export function missingInt4Layout() {
  const path = '../onnx-export/k2-horizon-0.9b-int4/layout.json';
  return {
    name: 'optional-int4-layout',
    setup(builder) {
      builder.onResolve({filter: /layout[.]json$/}, request =>
        request.path === path
          ? {path: 'missing-int4', namespace: 'local-artifact'}
          : undefined);
      builder.onLoad({filter: /^missing-int4$/, namespace: 'local-artifact'},
        () => ({contents: 'export default null;'}));
    },
  };
}
