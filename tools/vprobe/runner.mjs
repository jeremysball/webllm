// Guarded Chrome runner for the V-projection probe. Adapted from the
// inference-perf collect.mjs runner (same launch flags, lock/GC gate,
// route blocking after lock, 500 ms memory watchdog, 185 s cutoff),
// serving only this probe's staged directory: checked.js (bundled
// probe.mjs), graphs/ (build_graphs.py output), and the ORT WASM pair
// under runtime/ (legacy flat ort.wasm still accepted). With an
// expected WASM sha256 argument the staged artifact is verified
// before launch and the run refuses to start on mismatch.
// Usage (in the staged dir): node vprobe-runner.mjs <wasm|webnn> <repeat> <timing 0|1> [kinds] [ortLabel] [expectedWasmSha256]
import {createHash} from 'node:crypto';
import {createServer} from 'node:http';
import {createReadStream, statSync, readFileSync, existsSync} from 'node:fs';
import {once} from 'node:events';
import os from 'node:os';
import {chromium} from 'playwright-core';
const [backend = 'wasm', repeat = '1', timing = '0', kinds = 'seeded,fp16deq,int4',
  ortLabel = '', expectedWasmSha256 = ''] = process.argv.slice(2);
const entry = readFileSync('checked.js', 'utf8');
const wasmFile = existsSync('runtime/ort-wasm-simd-threaded.jsep.wasm')
  ? 'runtime/ort-wasm-simd-threaded.jsep.wasm' : 'ort.wasm';
if (!existsSync(wasmFile)) {
  throw new Error('ort wasm missing in staged dir (runtime/ or ort.wasm)');
}
const wasmBytes = readFileSync(wasmFile);
const wasmSha256 = createHash('sha256').update(wasmBytes).digest('hex');
const checkedJsSha256 =
  createHash('sha256').update(entry, 'utf8').digest('hex');
console.log('ARTIFACTS', JSON.stringify({
  ortLabel: ortLabel || null, wasmFile, wasmBytes: wasmBytes.length,
  wasmSha256, expectedWasmSha256: expectedWasmSha256 || null,
  wasmMatch: expectedWasmSha256 ? wasmSha256 === expectedWasmSha256 : null,
  checkedJsBytes: Buffer.byteLength(entry), checkedJsSha256,
}));
if (expectedWasmSha256 && wasmSha256 !== expectedWasmSha256) {
  throw new Error(
    `staged wasm sha256 ${wasmSha256} != expected ${expectedWasmSha256}`);
}
const server = createServer((req, res) => {
  const p = new URL(req.url, 'http://127.0.0.1').pathname;
  const h = {'Cache-Control': 'no-store',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp'};
  if (p === '/') return res.writeHead(200, {...h, 'Content-Type': 'text/html'})
    .end('<script type=module src="/entry.js"></script>');
  if (p === '/entry.js') return res.writeHead(200,
    {...h, 'Content-Type': 'text/javascript'}).end(entry);
  if (p.startsWith('/runtime/')) {
    const name = p.slice('/runtime/'.length);
    const file = name.includes('/') || name.includes('..') ? null
      : existsSync('runtime/' + name) ? 'runtime/' + name
      : name === 'ort-wasm-simd-threaded.jsep.wasm' && existsSync('ort.wasm')
        ? 'ort.wasm' : null;
    if (!file || !statSync(file).isFile()) {
      return res.writeHead(404).end();
    }
    res.writeHead(200, {...h,
      'Content-Type': name.endsWith('.wasm')
        ? 'application/wasm' : 'text/javascript',
      'Content-Length': statSync(file).size});
    const stream = createReadStream(file);
    stream.once('close', () => stream.destroy());
    return stream.pipe(res);
  }
  if (p.startsWith('/graph/')) {
    const file = 'graphs/' + p.slice('/graph/'.length);
    if (!existsSync(file) || !statSync(file).isFile()) {
      return res.writeHead(404).end();
    }
    res.writeHead(200, {...h, 'Content-Type': 'application/octet-stream',
      'Content-Length': statSync(file).size});
    const stream = createReadStream(file);
    stream.once('close', () => stream.destroy());
    return stream.pipe(res);
  }
  return res.writeHead(404).end();
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
let browser, watch, page, collecting = false, ready = false;
let minimum = Infinity, low = 0, issue = null;
const started = Date.now(); console.log('CPU', os.cpus()[0].model);
console.log('START', process.version, backend, 'repeat', repeat,
  'timing', timing, 'available MiB', Math.round(os.freemem() / 1048576));

try {
  const host = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({
    executablePath: process.env.CHROMEPATH ||
      'C:/Program Files/Google/Chrome/Application/chrome.exe',
    chromiumSandbox: true,
    args: ['--enable-features=WebMachineLearningNeuralNetwork',
      '--enable-experimental-web-platform-features',
      '--disk-cache-size=1', '--disable-background-networking']});
  watch = setInterval(async () => {
    const mb = Math.round(os.freemem() / 1048576);
    minimum = Math.min(minimum, mb);
    low = mb < 600 ? low + 1 : 0;
    if (!ready && mb < 3200 && page && !collecting) {
      collecting = true;
      page.requestGC().catch(() => {}).finally(() => setTimeout(() => collecting = false, 3000));
    }
    if (mb < 1000) console.log('LOW', mb, Date.now() - started);
    if (low >= 6 || mb < 450 || Date.now() - started > 185000 || issue) {
      clearInterval(watch);
      console.log('STOP', mb, Date.now() - started, issue);
      await browser.close().catch(() => {});
    }
  }, 500);
  page = await browser.newPage({serviceWorkers: 'block'});
  let locked = false; const blocked = [];
  await page.exposeBinding('lock', async () => {
    if (ready) return;
    locked = true; ready = true;
    console.log('preGC', Math.round(os.freemem() / 1048576));
    for (let i = 0; i < 2; i++) {
      await page.requestGC();
      await new Promise(r => setTimeout(r, 650));
    }
    const avail = Math.round(os.freemem() / 1048576);
    console.log('postGC', avail);
    if (avail < 2350) throw Error('Low available memory, skipping probe');
  });
  await page.route('**/*', r => {
    let u = new URL(r.request().url());
    if (!locked && u.origin === host) return r.continue();
    blocked.push(u.pathname); return r.abort();
  });
  page.on('pageerror', e => { issue = e.message.slice(0, 350); console.log('PAGE', issue); });
  page.on('console', m => {
    if (m.text().startsWith('TEST') || /error|mismatch|[Ff]ail|[Oo]ut of memory/.test(m.text())) {
      console.log(m.text().slice(0, 750));
    }
  });
  await page.goto(host);
  const status = await page.evaluate(
    params => window.run(params),
    {backend, repeat: +repeat, timing: timing === '1', kinds,
     ortLabel: ortLabel || undefined});
  console.log('RESULT', JSON.stringify({status, blocked}));
} finally {
  clearInterval(watch);
  console.log('END', Date.now() - started, minimum);
  await browser?.close(); server.close();
}
