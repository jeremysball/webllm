// Guarded Chrome runner for the Phase A device probe. Loopback-only
// server over the staged directory. Routing discipline: non-loopback
// requests are BLOCKED ALWAYS (even before lock); loopback resources
// load until the runner calls the page's lock() binding — only after
// the bundled script has loaded and runDeviceProbe is defined — and
// every request is blocked after lock. No timers/background scheduling
// here (by direction) and no watchdog. Timeouts: navigation and the
// script-loaded wait carry explicit bounded timeouts (30 s);
// page.evaluate (the probe compute) is NOT bounded by Playwright's
// default timeout — a hanging device/browser must be cancelled
// manually (Ctrl-C / kill the process). Known limitation, accepted
// because timers/watchdogs are not allowed here.
// Scratch staging is transient only; the final reproducible bundle +
// this runner are preserved beside the brief under
// evidence/device/bundle/ (no dependency or model copies). Phase A
// needs no ORT staging — the probe is raw WebNN only.
//
// Usage (in the staged dir, after bundling probe.mjs to checked.js):
//   node device-runner.mjs [out.json] [trace-output.json]
// Chrome path: CHROMEPATH env, else /usr/bin/chromium if present,
// else the Windows Chrome path used on the test laptop.
//
// Trace capture is same-run CDP (clean cutover: the second argument is
// a trace OUTPUT path; there is no trace input semantics anymore, and
// no trace file needs to exist beforehand). When given, the runner
// starts CDP Tracing (transferMode ReturnAsStream) before the compute
// evaluate, brackets the compute with run markers
// (console.timeStamp + performance.mark/measure), ends tracing after,
// then pumps the returned stream via IO.read sequentially to the
// output file with backpressure (Chrome's native flat trace JSON
// verbatim; hashing + rolling marker scan while streaming, bounded
// runner memory), and calls
// window.attachDeviceTrace({sha256, bytes, markerFound}) so the record
// reclassifies in-page to at most COLLECTED. The trace itself may lack
// physical-device proof: COLLECTED/UNKNOWN stands until independent
// external validation on the target — this runner never self-validates
// correlation. Without the second argument, no tracing runs and runs
// classify UNKNOWN (graph.devices alone is insufficient), by design.
import {createServer} from 'node:http';
import {
  createWriteStream, readFileSync, writeFileSync, existsSync, readlinkSync, realpathSync, statSync,
} from 'node:fs';
import {createHash} from 'node:crypto';
import {once} from 'node:events';
import {finished} from 'node:stream/promises';
import {StringDecoder} from 'node:string_decoder';
import os from 'node:os';
import {basename, dirname, isAbsolute, join, sep} from 'node:path';
import {chromium} from 'playwright-core';
import {makeMarkerScanner, pumpChunks} from './core.mjs';

// Second CLI argument: trace OUTPUT path (created by this run; no
// preexisting trace file is read or required).
const [outPath = 'device-phaseA.json', traceOutPath] = process.argv.slice(2);
function outputDestination(path) {
  try {
    return realpathSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  const parent = realpathSync(dirname(path));
  let target;
  try {
    target = readlinkSync(path);
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return join(parent, basename(path));
  }
  return outputDestination(isAbsolute(target) ? target : `${parent}${sep}${target}`);
}

function requireDistinctOutputs() {
  const report = outputDestination(outPath);
  const trace = outputDestination(traceOutPath);
  const a = statSync(report, {throwIfNoEntry: false, bigint: true});
  const b = statSync(trace, {throwIfNoEntry: false, bigint: true});
  if (report === trace || (a && b && a.dev === b.dev && a.ino === b.ino)) {
    throw new Error('Report and trace output paths must be distinct');
  }
}
if (traceOutPath) requireDistinctOutputs();
const entry = readFileSync('checked.js', 'utf8');
const TRACE_CATEGORIES =
  'devtools.timeline,blink.user_timing,blink,cc,gpu,viz,media,loading,scheduler';
const RUN_MARKER = 'device-probe-phaseA';
let traceBytes = 0;
let traceFailure = null;
let markerFound = false;
const pageHtml = '<html><body><pre id="out">running</pre>' +
  '<script type=module src="/entry.js"></script></body></html>';
const server = createServer((req, res) => {
  const p = new URL(req.url, 'http://127.0.0.1').pathname;
  const h = {'Cache-Control': 'no-store',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Embedder-Policy': 'require-corp'};
  if (p === '/') return res.writeHead(200, {...h, 'Content-Type': 'text/html'}).end(pageHtml);
  if (p === '/entry.js') return res.writeHead(200, {...h, 'Content-Type': 'text/javascript'}).end(entry);
  return res.writeHead(404).end();
});
server.listen(0, '127.0.0.1'); await once(server, 'listening');
const chromePath = process.env.CHROMEPATH ||
  (existsSync('/usr/bin/chromium') ? '/usr/bin/chromium'
    : 'C:/Program Files/Google/Chrome/Application/chrome.exe');
let browser, page;
console.log('CPU', os.cpus()[0].model);
console.log('START', process.version, 'chromepath', chromePath,
  'trace', traceOutPath ? 'cdp-output' : 'none');

try {
  const host = 'http://127.0.0.1:' + server.address().port;
  browser = await chromium.launch({
    executablePath: chromePath,
    chromiumSandbox: true,
    args: ['--enable-features=WebMachineLearningNeuralNetwork',
      '--enable-experimental-web-platform-features',
      '--disk-cache-size=1', '--disable-background-networking']});
  page = await browser.newPage({serviceWorkers: 'block'});
  // No page.setDefaultTimeout: it does not bound page.evaluate, and
  // claiming otherwise would hide the manual-cancel limitation.
  let locked = false; const blocked = [];
  await page.exposeBinding('lock', async () => { locked = true; });
  await page.route('**/*', r => {
    const url = r.request().url();
    let hostname = null;
    try { hostname = new URL(url).hostname; } catch { /* blocked below */ }
    const isLoopback = hostname === '127.0.0.1' || hostname === 'localhost';
    // External requests blocked ALWAYS; after lock, everything blocked.
    // Only initial loopback resources (the page + bundled script) may
    // load, and only before lock().
    if (!isLoopback || locked) { blocked.push(url); return r.abort(); }
    return r.continue();
  });
  page.on('pageerror', e => {
    console.log('PAGE', e.message.slice(0, 350));
  });
  page.on('console', m => {
    const text = m.text();
    if (text.startsWith('TEST ')) console.log(text);
  });
  await page.goto(host, {timeout: 30000});
  // Bundled script loaded -> lock the network BEFORE running the probe.
  await page.waitForFunction(
    () => typeof window.runDeviceProbe === 'function', null, {timeout: 30000});
  await page.evaluate(() => window.lock());
  // Same-run CDP capture: start BEFORE compute with ReturnAsStream.
  // After Tracing.end, tracingComplete yields a stream handle; the
  // runner then pumps IO.read chunks sequentially to the output file
  // (backpressure-respecting; Chrome's native flat trace JSON is
  // written verbatim — never re-serialized batch arrays), hashing and
  // marker-scanning while streaming. Bounded runner memory.
  let cdp = null;
  if (traceOutPath) {
    cdp = await page.context().newCDPSession(page);
    await cdp.send('IO.enable').catch(() => {});
    await cdp.send('Tracing.start', {
      categories: TRACE_CATEGORIES, transferMode: 'ReturnAsStream'});
    await page.evaluate(marker => {
      try { console.timeStamp(marker + ':start'); } catch {}
      try { performance.mark(marker + ':start'); } catch {}
    }, RUN_MARKER);
  }
  // Probe compute. NOTE: this evaluate is not timeout-bounded (see
  // header); a hang here requires manual cancel.
  let record = await page.evaluate(
    args => window.runDeviceProbe({
      hostClass: args.hostClass,
      hostLabel: args.hostLabel,
      sessionRunId: args.sessionRunId,
    }),
    {hostClass: process.env.DEVICE_HOST_CLASS || 'unknown',
     hostLabel: process.env.DEVICE_HOST_LABEL || null,
     sessionRunId: process.env.DEVICE_SESSION_ID || 'local'});
  // Save the completed probe before optional trace collection or cleanup.
  writeFileSync(outPath, JSON.stringify(record, null, 1));
  if (cdp) {
    let handle;
    let traceStream;
    const hash = createHash('sha256');
    const scanner = makeMarkerScanner(RUN_MARKER);
    const decoder = new StringDecoder('utf8');
    try {
      await page.evaluate(marker => {
        try { performance.mark(marker + ':end'); } catch {}
        try { console.timeStamp(marker + ':end'); } catch {}
        try { performance.measure(marker, marker + ':start', marker + ':end'); } catch {}
      }, RUN_MARKER);
      const complete = new Promise(resolve => cdp.once('Tracing.tracingComplete', event => {
        handle = event.stream;
        resolve();
      }));
      await cdp.send('Tracing.end');
      await complete;
      // New case aliases may only resolve once the report exists.
      requireDistinctOutputs();
      traceStream = createWriteStream(traceOutPath);
      const drain = new AbortController();
      const output = finished(traceStream, {cleanup: true}).catch(error => {
        drain.abort(error);
        throw error;
      });
      const pump = pumpChunks(
        async () => {
          const r = await cdp.send('IO.read', {handle, size: 1 << 20});
          drain.signal.throwIfAborted();
          return {
            data: r.data ? Buffer.from(r.data, r.base64Encoded ? 'base64' : 'utf8') : null,
            eof: r.eof,
          };
        },
        chunk => traceStream.write(chunk),
        () => once(traceStream, 'drain', {signal: drain.signal}),
        chunk => {
          scanner.push(decoder.write(chunk));
          hash.update(chunk);
          traceBytes += chunk.length;
        });
      // Observe output failure even while IO.read is pending. A late
      // read must not write or wait for drain on an aborted stream.
      await Promise.race([output, pump.then(() => traceStream.end())]);
      await output;
      scanner.push(decoder.end());
      markerFound = scanner.found;
      const traceRef = {
        attached: true, kind: 'cdp-tracing',
        sha256: hash.digest('hex'), bytes: traceBytes, markerFound,
      };
      console.log('TRACE', JSON.stringify({
        out: traceOutPath, bytes: traceBytes, markerFound}));
      // Post-capture attachment only: reclassifies in-page to at most
      // COLLECTED (marker/sha/bytes bound; correlation never self-validated).
      record = await page.evaluate(ref => window.attachDeviceTrace(ref), traceRef);
    } catch (e) {
      traceFailure = e;
      console.log('TRACE_ERROR', JSON.stringify({
        name: e?.name ?? 'Error', message: String(e?.message ?? e).slice(0, 300)}));
    } finally {
      traceStream?.destroy();
      if (handle != null) await cdp.send('IO.close', {handle}).catch(() => {});
      await cdp.detach().catch(() => {});
    }
    if (!traceFailure) writeFileSync(outPath, JSON.stringify(record, null, 1));
  }
  console.log('RESULT', JSON.stringify({
    out: outPath,
    schema: record?.schema,
    hybridClaim: record?.hybridClaim,
    crossEngine: record?.crossEngine,
    summary: record?.summary,
    blocked: blocked.length,
    trace: traceOutPath
      ? {out: traceOutPath, bytes: traceBytes, markerFound,
         error: traceFailure ? String(traceFailure.message ?? traceFailure).slice(0, 300) : null}
      : null,
  }));
} finally {
  await browser?.close().catch(() => {});
  server.close();
}
