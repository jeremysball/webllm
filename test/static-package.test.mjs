import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {readFile, stat} from 'node:fs/promises';
import {extname, join} from 'node:path';
import {test} from 'node:test';

// Plain-static acceptance for the canonical build output (dist/):
// an ordinary static file server with extension-based MIME only — no
// custom routing, no dynamic decompression, no injected COOP/COEP, no
// backend endpoint. Run after `npm run build` (same pattern as
// test/pages-packaged.test.mjs). The Pages base mount is /webllm/ in
// that workflow; here dist/ is mounted at the default /wllama/ base the
// build was produced with, exactly as a static host mount would be.
const dist = new URL('../dist/', import.meta.url);
const mime = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.wasm': 'application/wasm',
  '.woff2': 'font/woff2', '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8', '.bin': 'application/octet-stream',
};

async function servePlainStatic() {
  const server = createServer(async (request, response) => {
    const path = decodeURIComponent(new URL(request.url, 'http://x').pathname);
    if (!path.startsWith('/wllama/')) { response.writeHead(404).end(); return; }
    const rel = path.slice('/wllama/'.length) || 'index.html';
    if (rel.split('/').includes('..')) { response.writeHead(404).end(); return; }
    try {
      const body = await readFile(new URL(rel, dist));
      response.writeHead(200, {'Content-Type': mime[extname(rel)] ?? 'application/octet-stream'});
      response.end(body);
    } catch { response.writeHead(404).end(); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  return {server, origin: 'http://127.0.0.1:' + server.address().port};
}

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');

test('canonical dist/ is a complete plain-static shell at the built URLs', async t => {
  const {server, origin} = await servePlainStatic();
  t.after(() => server.close());
  const manifest = JSON.parse(await readFile(new URL('build-manifest.json', dist), 'utf8'));
  assert.equal(manifest.schema, 1);
  assert.deepEqual(manifest.missingRequired, [],
    'required inputs must be present or the build must fail: ' +
    JSON.stringify(manifest.missingRequired));
  assert.equal(manifest.completeShell, true);
  for (const missing of manifest.missingPinned ?? []) {
    assert.ok(missing.path && missing.feature,
      'every absent pinned input needs explicit path+feature evidence: ' + JSON.stringify(missing));
  }
  const byPath = new Map(manifest.files.map(file => [file.path, file]));
  // No private runtime bytes in the distributable manifest.
  for (const path of byPath.keys()) {
    assert.ok(!path.startsWith('omp-runtime/'), 'private omp-runtime packaged: ' + path);
    assert.ok(!path.includes('.initrd'), 'private initrd packaged: ' + path);
    assert.ok(!path.startsWith('onnx-int4/'), 'packed INT4 weights packaged: ' + path);
    assert.ok(!path.endsWith('.wasm.bin'), 'compressed wasm stand-in packaged: ' + path);
  }
  // Every manifest file exists in dist/ with the recorded hash.
  for (const file of manifest.files) {
    const bytes = await readFile(join(dist.pathname, file.path));
    assert.equal(bytes.length, file.bytes, file.path);
    assert.equal(sha256(bytes), file.sha256, file.path);
  }
  const sw = await (await fetch(origin + '/wllama/sw.js')).text();
  const release = sw.match(/^const release = "([a-f0-9]{64})";$/m)[1];
  assert.equal(manifest.release, release);
  const fileInfo = JSON.parse(sw.match(/^const fileInfo = (\{.*\});$/m)[1]);
  // Every SW-pinned file (shell + runtime) is present at its final URL.
  for (const [path, pin] of Object.entries(fileInfo)) {
    const entry = byPath.get(path);
    assert.ok(entry, 'SW pin missing from build manifest: ' + path);
    assert.equal(entry.bytes, pin.bytes, path);
    if (pin.hash) assert.equal(entry.sha256, pin.hash, path);
  }
  const home = await fetch(origin + '/wllama/');
  assert.equal(home.status, 200);
  const html = await home.text();
  assert.equal(html.match(/offline-release" content="([a-f0-9]{64})"/)[1], release);
  for (const path of [
    'runtime/ort-wasm-simd-threaded.jsep.wasm',
    'runtime/wasm/wllama.wasm',
    'linux/v86.wasm', 'linux/v86-fallback.wasm', 'linux/libv86.mjs',
    'manifest.webmanifest', 'icon-192.png',
  ]) {
    const response = await fetch(origin + '/wllama/' + path);
    assert.equal(response.status, 200, path + ' must be staged at its final URL');
    assert.equal(await stat(new URL(path, dist)).then(s => s.size),
      Number(response.headers.get('content-length') ?? await response.arrayBuffer().then(b => b.byteLength)), path);
    const bytes = Buffer.from(await (await fetch(origin + '/wllama/' + path)).arrayBuffer());
    if (path.endsWith('.wasm')) {
      assert.deepEqual([...bytes.subarray(0, 4)], [0x00, 0x61, 0x73, 0x6d],
        path + ' must contain real WASM magic bytes, not a compressed stand-in');
    }
    assert.equal(sha256(bytes), fileInfo[path].hash, path + ' hash at final URL');
  }
  // Plain static host: headers are a host feature, not app bytes. The
  // app must not require a backend search endpoint to exist.
  assert.equal((await fetch(origin + '/wllama/api/search?provider=you&query=x')).status, 404);
  const indexStat = await stat(new URL('index.html', dist));
  assert.ok(indexStat.size > 0);
});

// The RunBun worker installs by fetching every __SHELL__ asset from its
// scope directory and verifying its truncated SHA-256. If the pinned
// worker was present at build time, every listed asset must therefore
// be in dist/ at runbun/<path> with bytes matching the shipped worker's
// own manifest (self-consistent at any pages base; the build verifies
// the pinned digests before rebasing the baked /wllama/runbun/ prefix).
test('dist ships every RunBun __SHELL__ asset its worker will fetch', async t => {
  const manifest = JSON.parse(await readFile(new URL('build-manifest.json', dist), 'utf8'));
  const byPath = new Map(manifest.files.map(file => [file.path, file]));
  if (!byPath.has('runbun/sw.js')) {
    t.skip('pinned RunBun input was absent at build time (missingPinned)');
    return;
  }
  const worker = await readFile(new URL('runbun/sw.js', dist), 'utf8');
  const shell = JSON.parse(worker.match(/^var __SHELL__ = (\{.*\});$/m)[1]);
  const names = Object.keys(shell);
  assert.ok(names.length > 0, 'RunBun __SHELL__ must not be empty');
  const pinnedBase = '/wllama/runbun/';
  const shippedBase = manifest.base + 'runbun/';
  for (const name of names) {
    const path = 'runbun/' + name;
    const entry = byPath.get(path);
    assert.ok(entry, 'RunBun shell asset missing from build manifest: ' + path);
    const bytes = await readFile(join(dist.pathname, path));
    assert.equal(sha256(bytes).slice(0, 16), shell[name],
      path + ' must match the shipped worker manifest');
    if (shippedBase !== pinnedBase &&
        /\.(?:js|html|json|txt|md)$/.test(name)) {
      assert.ok(!bytes.toString('utf8').includes(pinnedBase),
        path + ' still bakes the prepare-time base');
    }
  }
});
