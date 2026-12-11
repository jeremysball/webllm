import { createServer } from 'node:http';
import { createReadStream } from 'node:fs';
import { lstat, readFile, stat } from 'node:fs/promises';
import { searchWeb } from './search.mjs';
import { linuxAssets, onnxAssets, ompAssets } from './local-assets.mjs';

const files = new Map([
  ['', ['public/index.bundled.html', 'text/html; charset=utf-8']],
  ['manifest.webmanifest', ['public/manifest.webmanifest', 'application/manifest+json']],
  ['sw.js', ['public/sw.bundled.js', 'text/javascript; charset=utf-8']],
  ['icon-192.png', ['public/icon-192.png', 'image/png']],
  ['icon-512.png', ['public/icon-512.png', 'image/png']],
  ['runtime/wasm/wllama.wasm', ['node_modules/@wllama/wllama/esm/wasm/wllama.wasm', 'application/wasm']],
  ['runtime/ort-wasm-simd-threaded.jsep.wasm', ['node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm', 'application/wasm']],
]);
const [linux, onnx, omp] = await Promise.all([
  linuxAssets(), onnxAssets(), ompAssets(),
]);
for (const [directory, available] of [
  ['linux', linux], ['onnx', onnx], ['omp-runtime', omp.files],
]) {
  for (const {path, source, type} of available) {
    files.set(directory + '/' + path, [source, type]);
  }
}
// This route is opt-in and registers only canonical model pins, never a directory listing.
let packedMarker;
try { packedMarker = await readFile(new URL('packed-notices/ENABLED', import.meta.url), 'utf8'); }
catch (error) { if (error.code !== 'ENOENT') throw error; }
if (process.env.WEBLLM_ENABLE_PREPACKED === '1' || packedMarker === 'k2-horizon-09b-int4-v1\n') {
  const manifestPath = 'public/k2-packed-manifest.json';
  const manifest = JSON.parse(await readFile(new URL(manifestPath, import.meta.url), 'utf8'));
  const root = 'onnx-int4/k2-horizon-09b-int4-v1/';
  const directory = 'onnx-export/k2-horizon-0.9b-int4/';
  if (manifest.schema !== 1 || root !== 'onnx-int4/' + manifest.version + '/' ||
      manifest.files.length !== 257 || manifest.total !== 753487285 ||
      manifest.files.reduce((sum,file)=>sum+file.bytes,0) !== manifest.total) throw new Error('Invalid prepacked ONNX manifest.');
  const seen = new Set();
  for (const {path,bytes,sha256} of manifest.files) {
    if (seen.has(path) || !/^(?:model\.[a-z0-9_.]+\.weight(?:\.q4)?|tokenizer(?:_config)?\.json)$/.test(path) ||
        !Number.isSafeInteger(bytes) || bytes < 1 || !/^[a-f0-9]{64}$/.test(sha256)) throw new Error('Invalid prepacked ONNX asset.');
    const rel = directory + path;
    const info = await lstat(new URL(rel, import.meta.url));
    if (!info.isFile() || info.size !== bytes) throw new Error('Missing pinned prepacked ONNX file '+path);
    seen.add(path);
    files.set(root+path,[rel,path.endsWith('.json')?'application/json':'application/octet-stream']);
  }
  files.set(root+'manifest.json',[manifestPath,'application/json']);
  for (const name of ['LICENSE','NOTICE']) {
    const rel='packed-notices/'+name;
    if (!(await lstat(new URL(rel, import.meta.url))).isFile()) throw new Error('Missing prepacked model '+name);
    files.set(root+name,[rel,'text/plain; charset=utf-8']);
  }
}
const weightManifest = JSON.stringify(onnx
  .filter(({path}) => path === 'model.onnx' || path.endsWith('.weight'))
  .map(({path, bytes}) => ({path, bytes})));
const isolationHeaders = {
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cross-Origin-Embedder-Policy': 'require-corp',
};

const server = createServer(async (request, response) => {
  const url = new URL(request.url, 'http://localhost');
  const path = url.pathname;
  const key = path.replace(/^\/(?:wllama\/)?/, '');
  const terminalOutsideApp = key === 'omp-runtime/terminal-layer.gz' && !['/wllama/omp-runtime/terminal-layer.gz','/omp-runtime/terminal-layer.gz'].includes(path);
  const asset = (!terminalOutsideApp ? files.get(key === 'latest' ? '' : key) : undefined) ?? (/^assets\/[A-Za-z0-9._-]+-[A-Z0-9]{8}\.js$/.test(key)
    ? ['public/' + key, 'text/javascript; charset=utf-8']
    : undefined);
  if (path === '/wllama') {
    response.writeHead(308, { Location: '/wllama/' }).end();
  } else if (!['GET', 'HEAD'].includes(request.method)) {
    response.writeHead(404).end();
  } else if (key === 'api/search' && request.method === 'GET') {
    const provider = url.searchParams.get('provider');
    const query = url.searchParams.get('query')?.trim();
    try {
      const result = await searchWeb(provider, query);
      response.writeHead(200, { ...isolationHeaders, 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
      response.end(JSON.stringify(result));
    } catch (error) {
      response.writeHead(400, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ error: error.message }));
    }
  } else if (key === 'onnx/weights.json' && onnx.length) {
    response.writeHead(200, { ...isolationHeaders, 'Content-Type': 'application/json' });
    response.end(request.method === 'HEAD' ? undefined : weightManifest);
  } else if (!asset) {
    response.writeHead(404).end();
  } else {
    const [file, contentType] = asset;
    const url = new URL(file, import.meta.url);
    try {
      const { size } = await stat(url);
      const isPacked = key.startsWith('onnx-int4/k2-horizon-09b-int4-v1/') && file.startsWith('onnx-export/k2-horizon-0.9b-int4/');
      const range = isPacked && request.headers.range;
      const m = range && /^bytes=(\d+)-(\d+)$/.exec(range);
      const start = m ? Number(m[1]) : 0;
      const end = m ? Number(m[2]) : size - 1;
      if (range && (!m || !Number.isSafeInteger(start) || !Number.isSafeInteger(end) || start > end || end >= size)) {
        response.writeHead(416, {'Content-Range':'bytes */' + size, ...isolationHeaders}).end();
        return;
      }
      response.writeHead(range ? 206 : 200, {
        'Content-Type': contentType,
        'Content-Length': end - start + 1,
        ...(isPacked ? {'Accept-Ranges':'bytes'} : {}),
        ...(range ? {'Content-Range': 'bytes ' + start + '-' + end + '/' + size} : {}),
        ...(key === 'latest' ? { 'Cache-Control': 'no-store' }
          : key === '' || key === 'sw.js' ? { 'Cache-Control': 'no-cache' } : {}),
        ...isolationHeaders,
      });
      if (request.method === 'HEAD') response.end();
      else createReadStream(url, range ? {start,end} : undefined).on('error', () => response.destroy()).pipe(response);
    } catch {
      response.writeHead(500).end('Could not load asset.');
    }
  }
});
server.listen(Number(process.env.PORT ?? 18774), '127.0.0.1', () =>
  console.log('wllama listening on 127.0.0.1:' + server.address().port));
