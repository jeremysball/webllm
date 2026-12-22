import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import {promisify} from 'node:util';

const runner = fileURLToPath(new URL('../tools/device-probe/runner.mjs', import.meta.url));
const trace = JSON.stringify({name: 'device-probe-phaseA'}).padEnd(65536);
const splitTrace = Buffer.from(JSON.stringify({url: '/€', name: 'device-probe-phaseA'}));
const cuts = [splitTrace.indexOf('€') + 1, splitTrace.indexOf('device-probe') + 6];
const splitChunks = [0, ...cuts].map((start, i) => ({
  data: splitTrace.subarray(start, cuts[i]).toString('base64'),
  base64Encoded: true,
  eof: i === cuts.length,
}));
const browser = `
  import {existsSync, linkSync} from 'node:fs';
  import {EventEmitter} from 'node:events';
  import {setTimeout} from 'node:timers/promises';
  const splitChunks = ${JSON.stringify(splitChunks)};
  const cdp = Object.assign(new EventEmitter(), {
    async send(method, args) {
      if (method === 'Tracing.end') {
        // Reproduce case-insensitive lookup on case-sensitive filesystems too.
        if (process.argv[3] === 'REPORT.json' && !existsSync('REPORT.json')) {
          linkSync('report.json', 'REPORT.json');
        }
        this.emit('Tracing.tracingComplete', {stream: 'trace-1'});
      }
      if (method === 'IO.read') {
        if (process.argv[3] === 'split.json') return splitChunks.shift();
        await setTimeout(100);
        return {data: ${JSON.stringify(trace.trimEnd())}.padEnd(65536), eof: true};
      }
      if (method === 'IO.close') console.log('CLOSED', args.handle);
    },
    async detach() { console.log('DETACHED'); },
  });
  const page = {
    async exposeBinding() {}, async route() {}, on() {}, async goto() {}, async waitForFunction() {},
    context: () => ({newCDPSession: async () => cdp}),
    async evaluate(fn, arg) {
      if (fn.toString().includes('window.runDeviceProbe')) return {schema: 'fixture', hybridClaim: 'UNKNOWN'};
      if (fn.toString().includes('window.attachDeviceTrace')) return {schema: 'fixture', traceRef: arg};
    },
  };
  export const chromium = {launch: async () => ({newPage: async () => page, async close() {}})};
`;
const dataModule = source => `data:text/javascript,${encodeURIComponent(source)}`;
const loader = dataModule(`
  import {registerHooks} from 'node:module';
  registerHooks({resolve(specifier, context, next) {
    if (specifier === 'playwright-core') return {url: ${JSON.stringify(dataModule(browser))}, shortCircuit: true};
    return next(specifier, context);
  }});
`);

test('F10: runner preserves split UTF-8 trace bytes, digest, and marker', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'device-probe-runner-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  await writeFile(join(cwd, 'checked.js'), '');
  await promisify(execFile)(process.execPath,
    ['--import', loader, runner, 'report.json', 'split.json'], {cwd, timeout: 2500});
  const report = JSON.parse(await readFile(join(cwd, 'report.json'), 'utf8'));
  assert.deepEqual(await readFile(join(cwd, 'split.json')), splitTrace);
  assert.deepEqual(report.traceRef, {
    attached: true, kind: 'cdp-tracing', markerFound: true,
    bytes: splitTrace.length, sha256: createHash('sha256').update(splitTrace).digest('hex'),
  });
});

test('runner preserves the completed report and closes CDP on trace output failure', async t => {
  const cwd = await mkdtemp(join(tmpdir(), 'device-probe-runner-'));
  t.after(() => rm(cwd, {recursive: true, force: true}));
  await writeFile(join(cwd, 'checked.js'), '');
  const run = async path => {
    const result = await promisify(execFile)(process.execPath,
      ['--import', loader, runner, 'report.json', path], {cwd, timeout: 2500})
      .catch(error => error);
    assert.equal(result.code, undefined, `runner did not finish: ${result.stdout}\n${result.stderr}`);
    assert.match(result.stdout, /CLOSED trace-1\n[\s\S]*DETACHED/);
    return {stdout: result.stdout, report: JSON.parse(await readFile(join(cwd, 'report.json'), 'utf8'))};
  };
  const alias = await run('REPORT.json');
  assert.match(alias.stdout, /TRACE_ERROR .*Report and trace output paths must be distinct/);
  assert.deepEqual(alias.report, {schema: 'fixture', hybridClaim: 'UNKNOWN'});
  const success = await run('trace.json');
  assert.equal(await readFile(join(cwd, 'trace.json'), 'utf8'), trace);
  assert.equal(success.report.traceRef.bytes, trace.length);
  for (const [path, code] of [[cwd, 'EISDIR'],
    ...(process.platform === 'linux' ? [['/dev/full', 'ENOSPC']] : [])]) {
    await rm(join(cwd, 'report.json'));
    const failure = await run(path);
    assert.match(failure.stdout, new RegExp(`TRACE_ERROR .*${code}`));
    assert.deepEqual(failure.report, {schema: 'fixture', hybridClaim: 'UNKNOWN'});
  }
});
