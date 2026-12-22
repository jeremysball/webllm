import {createReadStream} from 'node:fs';
import {execFileSync} from 'node:child_process';
import {mkdtemp, readFile, rm, stat, writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {build} from 'esbuild';
import {chromium} from 'playwright-core';
import {terminalDefines} from './terminal-loader.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const publicDir = resolve(root, 'public');
const legacy = process.env.V86_LEGACY_TRANSPORT;
const timeout = Number(process.env.V86_TIMEOUT_MS ?? 300_000);
if (!Number.isSafeInteger(timeout) || timeout <= 0) throw new Error('V86_TIMEOUT_MS must be a positive integer');
const ompJIT = process.env.V86_OMP_JIT ?? 'default';
if (ompJIT !== 'default' && ompJIT !== 'off') throw new Error('V86_OMP_JIT must be default or off');
const profileMode = process.env.V86_GUEST_PROFILE === '1';
if (profileMode && legacy) throw new Error('Guest profiling requires the split transport');
const profileDir = process.env.V86_GUEST_PROFILE_DIR || tmpdir();
let profileHelper;
if (profileMode) {
  const dir = await mkdtemp(resolve(tmpdir(), 'v86-profiler-'));
  try {
    const output = resolve(dir, 'sampler');
    execFileSync('x86_64-linux-gnu-gcc', ['-Os', '-s', '-Wall', '-Wextra', '-Werror',
      '-o', output, fileURLToPath(new URL('probe-v86-guest-profile.c', import.meta.url))]);
    profileHelper = (await readFile(output)).toString('base64');
  } finally {
    await rm(dir, {recursive: true, force: true});
  }
}
const assetFiles = {
  libv86: 'libv86.mjs', wasm: 'v86.wasm', bios: 'seabios.bin', vgaBios: 'vgabios.bin',
  kernel: 'linux', baseInitrd: 'omp-private.initrd.gz', terminalInitrd: 'terminal-layer.gz',
};

// This runs in the page, not in Node. Time input/output in one clock domain,
// without Playwright round trips or a polling interval in the latency path.
function browserProbe(openGuestTerminal, prepareTerminalRuntime, createTerminalScreen, cpio, files, timeout, ompJIT, profileHelper) {
  const controller = new AbortController();
  const screen = createTerminalScreen(document.querySelector('main'));
  const input = document.querySelector('.xterm-helper-textarea');
  const rows = document.querySelector('.xterm-rows');
  let assets, session, waiter, tail = '';
  let keyRender;
  const states = [];
  const id = crypto.randomUUID().replaceAll('-', '').slice(0, 8);
  const browserTimeline = [];
  const traceFile = `"$HOME/.omp-probe-${id}.csv"`;
  const profileBegin = `OMP_PROFILE_BEGIN_${id}`;
  const profileEnd = `OMP_PROFILE_END_${id}`;
  let lineTail = '', profileWire, profileExportBegan = false;
  function note(event, startMs = performance.now(), endMs = startMs, guestUptimeMs) {
    if (profileHelper) browserTimeline.push({event, startMs, endMs, guestUptimeMs});
  }
  const rendered = token => Array.from(rows.children).some(row => row.textContent.includes(token));
  function onData(data) {
    if (profileWire !== undefined) {
      profileWire += data;
      if (!profileExportBegan && profileWire.includes(`\n${profileBegin}\r\n`)) {
        profileExportBegan = true;
        note('profile export began');
      }
      if (profileWire.length > 2 * 1024 * 1024) waiter?.fail(new Error('Guest profile payload exceeds 2 MiB'));
    } else {
      screen.output(data);
      if (profileHelper) {
        const lines = (lineTail + data).split('\n');
        lineTail = lines.pop().slice(-8192);
        for (const line of lines) {
          const startup = /\[startup\] ([^\r\x1b]{1,160})$/.exec(line.trimEnd());
          if (startup) note(`startup:${startup[1]}`);
          const clock = /OMP_PROFILE_CLOCK (\d+)\r?$/.exec(line);
          if (clock) note('guestClock', undefined, undefined, Number(clock[1]));
        }
      }
    }
    tail = (tail + data).slice(-4096);
    if (!waiter) return;
    waiter.text = (waiter.text + data).slice(-16384);
    if (waiter.match(waiter.text)) waiter.resolve();
  }
  async function observe(label, match, send, limit = timeout) {
    const start = performance.now();
    let timer;
    try {
      return await new Promise((done, fail) => {
        waiter = {fail, text: '', match, resolve: () => done(performance.now() - start)};
        timer = setTimeout(() => fail(new Error(`No ${label} after ${limit} ms`)), limit);
        send();
      });
    } finally {
      clearTimeout(timer);
      waiter = undefined;
    }
  }
  const prefix = label => `${label}key${id}`;
  function watchRender(token, label, limit, send) {
    if (rendered(token)) throw new Error(`Stale terminal match for ${label}`);
    let start;
    const markStart = event => {
      if (event.target === input && event.isTrusted && event.key === token.at(-1)) {
        start ??= performance.now();
      }
    };
    return new Promise((done, fail) => {
      const observer = new MutationObserver(() => {
        if (start !== undefined && rendered(token)) {
          const end = performance.now();
          note(label, start, end);
          finish(done, end - start);
        }
      });
      const timer = setTimeout(() => finish(fail, new Error(
        `No rendered ${label} after ${limit} ms${start === undefined ? ' (no trusted keydown)' : ''}`,
      )), limit);
      function finish(settle, value) {
        clearTimeout(timer);
        observer.disconnect();
        document.removeEventListener('keydown', markStart, true);
        settle(value);
      }
      observer.observe(rows, {childList: true, characterData: true, subtree: true});
      if (send) {
        start = performance.now();
        try { send(); } catch (error) { finish(fail, error); }
      } else {
        document.addEventListener('keydown', markStart, true);
      }
    });
  }
  return {
    async load() {
      const start = performance.now();
      assets = Object.fromEntries(await Promise.all(Object.entries(files).map(async ([key, name]) => {
        const response = await fetch(`/assets/${name}`, {signal: controller.signal});
        if (!response.ok) throw new Error(`${name}: HTTP ${response.status}`);
        return [key, await response.blob()];
      })));
      return performance.now() - start;
    },
    async prepare() {
      const start = performance.now();
      assets = {...assets, ...await prepareTerminalRuntime(assets.baseInitrd, assets.wasm)};
      if (profileHelper) {
        const archive = cpio([{name: 'omp-probe-sampler', mode: 0o100755,
          data: Uint8Array.from(atob(profileHelper), c => c.charCodeAt(0))}]);
        assets.baseInitrd = new Blob([assets.baseInitrd, archive]);
      }
      return performance.now() - start;
    },
    async boot() {
      const start = performance.now();
      session = await openGuestTerminal({
        directory: null, assets, signal: controller.signal, onData,
        getModel() { throw new Error('Probe unexpectedly invoked the model'); },
        onState(state) {
          states.push(state);
          if (state.phase === 'error') waiter?.fail(new Error(state.message));
        },
      });
      screen.connect(session);
      // The complete marker can only appear as command output, not tty echo.
      const marker = `shell_ready_${id}`;
      await observe('shell command result', raw => raw.includes(`\n${marker}\r\n`) || raw.includes(`\n${marker}\n`),
        () => session.write(`printf '%s%s\\n' shell_ready_ ${id}\r`));
      return performance.now() - start;
    },
    typePrefix(label) {
      const token = prefix(label);
      return watchRender(token, `${label} typing prefix`, label === 'omp' ? 60_000 : 10_000,
        () => session.write(token));
    },
    armKey(label, keys) {
      keyRender = watchRender(prefix(label) + keys, `${label} typed key ${keys.at(-1)}`,
        label === 'omp' ? 30_000 : 10_000).then(ms => ({ms}), error => ({error: error.message}));
    },
    keyResult() { return keyRender; },
    async ompStart() {
      const start = performance.now();
      // Terminal mode changes can precede startup hooks and the first full render.
      // Wait for both before sending any composer input, with tty echo disabled.
      const assignment = 'PI_DEBUG_STARTUP=1 ' + (ompJIT === 'off' ? 'BUN_JSC_useJIT=false ' : '');
      const launch = profileHelper
        ? `${assignment}/omp-probe-sampler ${traceFile}; printf '\\n%s_%s\\n' OMP_PROFILE_BEGIN ${id}; ` +
          `/omp-probe-sampler collect ${traceFile}; ` +
          `printf '\\n%s_%s\\n' OMP_PROFILE_END ${id}`
        : assignment + 'omp';
      note('omp command');
      await observe('OMP initial render and bracketed paste', raw =>
        (profileHelper && raw.includes(profileEnd)) ||
        (raw.includes('InteractiveMode.renderInitialMessages:done') && raw.includes('\x1b[?2004h')),
      () => session.write(`\x15/usr/bin/busybox stty -echo && ${launch}\r`));
      if (profileHelper && tail.includes(profileEnd)) throw new Error('Profiled OMP exited before readiness');
      note('omp ready');
      return performance.now() - start;
    },
    async profileCollect() {
      profileWire = '';
      await observe('guest profile export', raw => raw.includes(profileEnd),
        () => session.write('\x15' + '\x7f'.repeat(32) + '/quit\r'), 120_000);
      note('profile export received');
      const marker = new RegExp(`\\n${profileBegin}\\r?\\n`);
      const start = marker.exec(profileWire);
      if (!start) throw new Error('Guest profile export start missing');
      const firstByte = start.index + start[0].length;
      const end = profileWire.indexOf(profileEnd, firstByte);
      const text = profileWire.slice(firstByte, end).replace(/\r\n/g, '\n');
      if (!text.startsWith('=== CLOCK ===')) throw new Error(`Invalid guest profile frame: ${text.slice(0, 400)}`);
      return {text, browserTimeline};
    },
    diagnostics() { return {states, serialTail: tail, browserTimeline}; },
    async close() {
      controller.abort();
      screen.dispose();
      await session?.close();
    },
  };
}

const {outputFiles: [bundle]} = await build({
  absWorkingDir: root,
  stdin: {
    resolveDir: publicDir,
    contents: `import {openGuestTerminal} from 'probe-transport';
import {createTerminalScreen} from './terminal-screen.js';
import {cpio} from './omp-snapshot.js';
${legacy ? 'const prepareTerminalRuntime = null;' : "import {prepareTerminalRuntime} from './components/terminal-runtime.ts';"}
window.probe = (${browserProbe.toString()})(openGuestTerminal, prepareTerminalRuntime, createTerminalScreen, cpio,
  ${JSON.stringify(assetFiles)}, ${timeout}, ${JSON.stringify(ompJIT)}, ${JSON.stringify(profileHelper ?? null)});`,
  },
  bundle: true, write: false, format: 'esm', platform: 'browser',
  define: legacy ? {} : terminalDefines(),
  plugins: [{name: 'probe-transport', setup(builder) {
    const transport = legacy ? resolve(legacy) : resolve(publicDir, 'guest-terminal-transport.js');
    builder.onResolve({filter: /^probe-transport$/}, () => ({path: transport}));
    if (legacy) {
      builder.onResolve({filter: /^\.\.?\//}, args =>
        args.importer === transport ? builder.resolve(args.path, {resolveDir: publicDir, kind: args.kind}) : undefined);
    }
  }}],
});

const assets = new Map(await Promise.all(Object.values(assetFiles).map(async name => {
  const path = resolve(root, 'vendor/omp-runtime', name);
  return [`/assets/${name}`, {path, bytes: (await stat(path)).size}];
})));
const css = resolve(root, 'vendor/xterm/xterm.css');
assets.set('/xterm.css', {path: css, bytes: (await stat(css)).size, type: 'text/css'});
const server = createServer((req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin');
  res.setHeader('Cross-Origin-Embedder-Policy', 'require-corp');
  if (req.url === '/') {
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.end('<!doctype html><meta charset=utf-8><title>v86 terminal probe</title><link rel=stylesheet href=/xterm.css><main style=\"height:90vh\"></main><script type=module src=/probe.js></script>');
  } else if (req.url === '/probe.js') {
    res.setHeader('Content-Type', 'text/javascript; charset=utf-8');
    res.end(bundle.contents);
  } else if (assets.has(req.url)) {
    const {path, bytes, type = 'application/octet-stream'} = assets.get(req.url);
    res.setHeader('Content-Type', req.url.endsWith('.wasm') ? 'application/wasm' : type);
    res.setHeader('Content-Length', bytes);
    const stream = createReadStream(path);
    stream.on('error', error => res.destroy(error));
    res.on('close', () => stream.destroy());
    stream.pipe(res);
  } else {
    res.writeHead(404).end();
  }
});
await new Promise((done, fail) => {
  server.once('error', fail);
  server.listen(0, '127.0.0.1', done);
});

async function bounded(label, fn, ms) {
  let timer;
  try {
    return await Promise.race([fn(), new Promise((_, fail) => {
      timer = setTimeout(() => fail(new Error(`${label} timed out after ${ms} ms`)), ms);
    })]);
  } finally { clearTimeout(timer); }
}

let browser, page;
const pageErrors = [];
const phases = {};
try {
  const origin = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({
    executablePath: process.env.CHROMIUM ?? '/usr/bin/chromium',
    args: ['--no-proxy-server', '--disable-background-networking'],
  });
  const context = await browser.newContext({serviceWorkers: 'block'});
  await context.route('**/*', route => {
    const url = route.request().url();
    return url.startsWith(`${origin}/`) || url.startsWith(`blob:${origin}/`) ? route.continue() : route.abort();
  });
  page = await context.newPage();
  page.on('pageerror', error => pageErrors.push(error.message));
  await page.goto(origin);
  await page.waitForFunction(() => window.probe, undefined, {timeout: 10_000});
  const cdp = await context.newCDPSession(page);
  const browserCDP = await browser.newBrowserCDPSession();
  await cdp.send('Performance.enable');
  async function metrics() {
    const {metrics} = await cdp.send('Performance.getMetrics');
    const {processInfo} = await browserCDP.send('SystemInfo.getProcessInfo');
    return {...Object.fromEntries(metrics.map(({name, value}) => [name, value])),
      cpu: new Map(processInfo.map(p => [p.id, p.cpuTime]))};
  }
  for (const phase of ['load', ...(legacy ? [] : ['prepare']), 'boot', 'shellTyping', 'ompStart', 'ompTyping']) {
    console.error(`v86 probe: ${phase}`);
    await bounded(phase, async () => {
      const typing = phase.endsWith('Typing');
      const target = phase.slice(0, -'Typing'.length);
      const prefixMs = typing ? await page.evaluate(label => window.probe.typePrefix(label), target) : undefined;
      if (typing) console.error(`v86 probe: ${target} first input rendered in ${prefixMs.toFixed(2)} ms`);
      const before = await metrics();
      const samplesMs = [];
      let wallMs;
      if (typing) {
        phases[phase] = {prefixMs, samplesMs};
        let keys = '';
        for (const key of 'zqxvj') {
          keys += key;
          await page.evaluate(({target, keys}) => window.probe.armKey(target, keys), {target, keys});
          await page.keyboard.press(key);
          const {ms, error} = await page.evaluate(() => window.probe.keyResult());
          if (error) throw new Error(error);
          samplesMs.push(ms);
        }
        wallMs = samplesMs.reduce((sum, ms) => sum + ms, 0);
      } else {
        wallMs = await page.evaluate(name => window.probe[name](), phase);
      }
      const after = await metrics();
      // CDP counters encompass the whole sample batch; each wall sample
      // excludes Playwright RPC and ends when xterm writes the updated row.
      phases[phase] = {
        wallMs,
        browserCpuMs: 1000 * [...after.cpu].reduce((sum, [pid, cpu]) =>
          sum + cpu - (before.cpu.get(pid) ?? 0), 0),
        rendererThreadCpuMs: (after.ThreadTime - before.ThreadTime) * 1000,
        rendererTaskMs: (after.TaskDuration - before.TaskDuration) * 1000,
      };
      if (!Object.values(phases[phase]).every(Number.isFinite)) throw new Error('Chromium did not return expected CPU metrics');
      if (typing) Object.assign(phases[phase], {prefixMs, samplesMs});
    }, timeout + 2000);
  }
  if (pageErrors.length) throw new Error('Unexpected browser page errors');
  let guestProfile;
  if (profileMode) {
    console.error('v86 probe: profileCollect');
    const {text, browserTimeline} = await bounded('profile export',
      () => page.evaluate(() => window.probe.profileCollect()), 122_000);
    const output = resolve(profileDir, 'omp-guest-profile.txt');
    const timeline = resolve(profileDir, 'omp-guest-timeline.json');
    await Promise.all([writeFile(output, text), writeFile(timeline, JSON.stringify(browserTimeline, null, 2))]);
    const processSamples = text.split('\n').filter(line => line.startsWith('process,')).length;
    const jsSampled = text.includes('=== JS SUMMARY ===\n') && !text.includes('Capture failed:') &&
      text.split('=== JS SUMMARY ===\n')[1].trim().length > 0;
    guestProfile = {output, timeline, processSamples, jsSampled};
    if (!processSamples || !jsSampled) {
      throw new Error(`Missing real process or JS samples: ${JSON.stringify(guestProfile)}`);
    }
  }
  console.log(JSON.stringify({mode: legacy ? 'legacy' : 'split', ompJIT, chromium: browser.version(), phases, guestProfile}, null, 2));
} catch (error) {
  process.exitCode = 1;
  console.error(error.stack);
  console.error(JSON.stringify({phases, pageErrors, diagnostics: await bounded('diagnostics',
    () => page?.evaluate(() => window.probe?.diagnostics()), 2000).catch(error => error.message)}, null, 2));
} finally {
  try {
    if (page) await bounded('guest close', () => page.evaluate(() => window.probe?.close()), 3000).catch(() => {});
    await browser?.close();
  } finally {
    server.closeAllConnections();
    await new Promise(done => server.close(done));
  }
}
