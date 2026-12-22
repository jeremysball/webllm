// Guarded Chrome runner for the interop probe. Adapted from the
// V-projection probe runner (tools/vprobe/runner.mjs): same launch
// flags, lock/GC gate, route blocking after lock, 500 ms memory
// watchdog and 185 s cutoff; serves only the staged directory:
// checked.js (bundled probe.mjs), graphs/, ort.wasm.
// Usage (in the staged dir): node interop-runner.mjs [pairs] [families csv] [payloads csv]
// Chrome path: CHROMEPATH env or 'C:/Program Files/Google/Chrome/
// Application/chrome.exe' (test laptop Windows Chrome); on Linux pass
// CHROMEPATH=/usr/bin/chromium (or the local Chrome binary) instead.
import {createServer} from 'node:http';
import {createReadStream, statSync, readFileSync, existsSync} from 'node:fs';
import {once} from 'node:events';
import os from 'node:os';
import {chromium} from 'playwright-core';
const [pairs = '5', families = 'raw,ort', payloads = '3KiB,96KiB'] =
  process.argv.slice(2);
const entry = readFileSync('checked.js', 'utf8');
if (!existsSync('ort.wasm')) throw new Error('ort.wasm missing in staged dir');
const pageHtml = '<html><body><pre id="out">running</pre>' +
  '<script type=module src="/entry.js"></script></body></html>';
const server = createServer((req, res) => {
  const p = new URL(req.url, 'http://127.0.0.1').pathname;
  const h = {'Cache-Control': 'no-store',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp'};
  if (p === '/') return res.writeHead(200, {...h, 'Content-Type': 'text/html'})
    .end(pageHtml);
  if (p === '/entry.js') return res.writeHead(200,
    {...h, 'Content-Type': 'text/javascript'}).end(entry);
  if (p === '/runtime/ort-wasm-simd-threaded.jsep.wasm') {
    res.writeHead(200, {...h, 'Content-Type': 'application/wasm',
      'Content-Length': statSync('ort.wasm').size});
    const stream = createReadStream('ort.wasm');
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
console.log('START', process.version, 'pairs', pairs, 'families', families,
  'payloads', payloads, 'available MiB', Math.round(os.freemem() / 1048576));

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
      console.log(m.text().slice(0, 4000));
    }
  });
  await page.goto(host);
  const status = await page.evaluate(
    params => window.runInterop(params),
    {pairs: +pairs, families: families.split(','),
      payloads: payloads.split(',')});
  console.log('RESULT', JSON.stringify({
    status: status?.status, placement: status?.placement,
    observed: status?.observed, familyStatus: status?.familyStatus,
    negativeControls: status?.negativeControls,
    summaries: status?.summaries, blocked}));
} finally {
  clearInterval(watch);
  console.log('END', Date.now() - started, minimum);
  await browser?.close(); server.close();
}
