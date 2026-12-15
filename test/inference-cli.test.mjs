import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, stat} from 'node:fs/promises';
import {openSync, closeSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Readable} from 'node:stream';
import {test} from 'node:test';
import {promisify} from 'node:util';
import {
  CancelledError, CliError, UsageError, compareReceipts,
  formatTtyPrompt, parseArgs, parseInventoryText,
  parsePlanFromTraceText, parsePlanText, parseReceiptText, pollUntil,
  readBoundedStream, serializePlan, summarizeInventory,
  summarizeReceipt, toTOON, validateHandoffFd, validateOrigin,
  validateSignalCode, writeHandoff, writeTraceOut, HELP, TOP_HELP,
} from '../scripts/tabrun-inference.mts';

const run = promisify(execFile);
const script = new URL('../scripts/tabrun-inference.mts', import.meta.url).pathname;
const ORIGIN = 'http://127.0.0.1:4173/wllama/';

async function cli(args, input = '') {
  try {
    const {stdout, stderr} = await run(process.execPath, [script, ...args], {input});
    return {code: 0, stdout, stderr};
  } catch (error) {
    return {code: error.code, stdout: error.stdout ?? '', stderr: error.stderr ?? ''};
  }
}

// --- argument parsing: strict, per-command flags, exit code 2 ---

test('parseArgs accepts each command with only its declared flags', () => {
  assert.equal(parseArgs(['inventory', '--origin', ORIGIN]).command, 'inventory');
  const session = parseArgs(['session', '--origin', ORIGIN, '--plan-file', 'p.json',
    '--handoff-fd', '3', '--trace-out', 't.json', '--timeout-ms', '60000', '--headed']);
  assert.deepEqual({...session.options}, {
    origin: ORIGIN, planFile: 'p.json', handoffFd: 3,
    traceOut: 't.json', timeoutMs: 60000, headed: true,
  });
  const replay = parseArgs(['replay', '--origin', ORIGIN, '--trace-file', 't.json',
    '--tty-answer', '--origin', ORIGIN].slice(0, 6));
  assert.equal(replay.options.ttyAnswer, true);
});

test('parseArgs accepts --flag=value form', () => {
  assert.equal(parseArgs(['inventory', `--origin=${ORIGIN}`]).options.origin, ORIGIN);
});

test('parseArgs rejects unknown flags, duplicates, positionals and missing values', () => {
  for (const args of [
    ['inventory', '--origin', ORIGIN, '--bogus'],
    ['inventory', '--origin', ORIGIN, '--origin', ORIGIN],
    ['inventory', '--origin', ORIGIN, 'extra'],
    ['inventory', '--origin'],
    ['inventory', '--headed=yes', '--origin', ORIGIN],
    ['frobnicate'],
    ['--bogus'],
    ['session', '--origin', ORIGIN, '--plan-file', 'p.json'], // no delivery mode
    ['session', '--origin', ORIGIN, '--plan-file', 'p.json',
      '--handoff-fd', '3', '--tty-answer'], // both delivery modes
    ['session', '--origin', ORIGIN, '--trace-file', 'x', '--plan-file', 'p.json',
      '--tty-answer'], // replay flag on session
    ['replay', '--origin', ORIGIN, '--plan-file', 'p.json', '--tty-answer'],
    ['inventory', '--origin', ORIGIN, '--plan-file', 'p.json'],
    ['session', '--plan-file', 'p.json', '--tty-answer'], // missing origin
    ['session', '--origin', ORIGIN, '--tty-answer'], // missing plan file
    ['replay', '--origin', ORIGIN, '--tty-answer'], // missing trace file
  ]) {
    assert.throws(() => parseArgs(args), UsageError, JSON.stringify(args));
  }
});

test('unknown-flag errors name the flag and list the valid set', () => {
  let caught;
  try { parseArgs(['session', '--origin', ORIGIN, '--plan-file', 'p.json', '--tty-answer', '--stat']); }
  catch (error) { caught = error; }
  assert.ok(caught instanceof UsageError);
  assert.equal(caught.exitCode, 2);
  assert.match(caught.message, /--stat/);
  assert.match(caught.message, /--handoff-fd/);
});

test('timeout and handoff values are range-checked', () => {
  for (const bad of ['0', '999', '600001', '1.5', 'abc', '-5']) {
    assert.throws(() => parseArgs(['session', '--origin', ORIGIN, '--plan-file', 'p',
      '--tty-answer', '--timeout-ms', bad]), UsageError, bad);
  }
  for (const bad of ['0', '2', '65536', 'x', '3.5']) {
    assert.throws(() => validateHandoffFd(bad), UsageError, bad);
  }
  assert.equal(validateHandoffFd('3'), 3);
});

// --- origin: loopback only, /wllama/ path only ---

test('validateOrigin accepts loopback HTTP/HTTPS previews under /wllama/', () => {
  for (const good of [
    'http://127.0.0.1:4173/wllama/',
    'http://127.0.0.2:8080/wllama/',
    'http://localhost:5173/wllama/',
    'https://localhost/wllama/',
    'http://[::1]:3000/wllama/',
    'http://127.0.0.1:4173/wllama',
  ]) {
    assert.match(validateOrigin(good), /\/wllama\/$/);
  }
});

test('validateOrigin rejects hosts, paths, queries and credentials outside the preview', () => {
  for (const bad of [
    'http://example.com/wllama/',
    'http://foo.localhost:5173/wllama/',
    'http://localhost.evil.example/wllama/',
    'http://192.168.1.20:4173/wllama/',
    'http://0.0.0.0:4173/wllama/',
    'http://10.0.0.5:4173/wllama/',
    'http://[::]/wllama/',
    'http://127.0.0.1:4173/',
    'http://127.0.0.1:4173/other/',
    'http://127.0.0.1:4173/wllama/?next=evil',
    'http://127.0.0.1:4173/wllama/#frag',
    'http://user:pass@127.0.0.1:4173/wllama/',
    'javascript:alert(1)//wllama/',
    'file:///wllama/',
    'http://127.0.0.1:4173/wllama/../secret',
    'localhost:4173/wllama/',
    '',
  ]) {
    assert.throws(() => validateOrigin(bad), UsageError, bad);
  }
});

// --- private pairing codes: stdin only, never echoed ---

test('validateSignalCode accepts TABRUN1 codes and rejects everything else', () => {
  assert.equal(validateSignalCode('  TABRUN1.abc-DEF_123\n'), 'TABRUN1.abc-DEF_123');
  for (const bad of ['', '   ', 'TABRUN1.', 'TABRUN1.a b', 'TABRUN1.a\nb',
    'http://127.0.0.1/wllama/', 'TABRUN2.abc', 'x'.repeat(9000)]) {
    assert.throws(() => validateSignalCode(bad), UsageError);
  }
});

test('readBoundedStream trims trailing newline and rejects oversize input', async () => {
  assert.equal(await readBoundedStream(Readable.from([Buffer.from('TABRUN1.x\n')]), 100), 'TABRUN1.x\n');
  await assert.rejects(readBoundedStream(Readable.from([Buffer.alloc(200)]), 100), UsageError);
  await assert.rejects(readBoundedStream(Readable.from([]), 100), UsageError);
});

// --- plan validation: contract v1 only, no script/URL/opaque injection ---

test('parsePlanText returns the wire-only plan (no steps, no extras)', () => {
  const {wire} = parsePlanText('{"version":1,"fixture":"arithmetic","variants":[{"threads":3}]}');
  assert.deepEqual(wire, {
    version: 1, fixture: 'arithmetic', repetitions: 1, orderSeed: 0,
    variants: [{threads: 3}],
  });
  assert.equal('steps' in wire, false);
  assert.ok(serializePlan(wire).length <= 1024);
});

test('parsePlanText rejects injection-shaped plans', () => {
  for (const bad of [
    '{"version":1,"fixture":"file:///private","variants":[{}]}',
    '{"version":1,"fixture":"javascript:alert(1)","variants":[{}]}',
    '{"version":1,"fixture":"arithmetic","variants":[{}],"steps":[]}',
    '{"version":1,"fixture":"arithmetic","variants":[{"url":"http://evil.example"}]}',
    '{"version":1,"fixture":"arithmetic","variants":[{"code":"globalThis.x=1"}]}',
    '{"version":1,"fixture":"arithmetic","variants":[{"temperature":"hot"}]}',
    '{"version":1,"fixture":"arithmetic","variants":[{"threads":99}]}',
    '{"version":1,"fixture":"arithmetic","variants":[{"threads":2.5}]}',
    '{"version":1,"fixture":"arithmetic","variants":[]}',
    '{"version":1,"fixture":"arithmetic","variants":[{}, {}, {}]}',
    '{"version":2,"fixture":"arithmetic","variants":[{}]}',
    '{"fixture":"arithmetic","variants":[{}]}',
    '{"version":1,"fixture":"arithmetic","variants":[{}],"repetitions":9}',
    'not json',
    '[{"version":1}]',
    '"arithmetic"',
  ]) {
    assert.throws(() => parsePlanText(bad), UsageError, bad);
  }
});

// --- trace replay: bounded wrapper, send only the plan ---

test('parsePlanFromTraceText accepts bare plans and {plan} traces, strips receipts', () => {
  const bare = parsePlanFromTraceText('{"version":1,"fixture":"sequence","variants":[{},{}],"repetitions":2}');
  assert.equal(bare.fixture, 'sequence');
  assert.equal(bare.variants.length, 2);
  const wrapped = parsePlanFromTraceText(JSON.stringify({
    traceVersion: 1,
    plan: {version: 1, fixture: 'arithmetic', variants: [{}]},
    receipt: {runs: [{error: 'model-not-cached', script: 'alert(1)'}]},
  }));
  assert.deepEqual(wrapped, {
    version: 1, fixture: 'arithmetic', repetitions: 1, orderSeed: 0, variants: [{}],
  });
});

test('replay reads the plan from a browser-exported OMP trace, not its report', () => {
  const trace = {version:1,kind:'cached-omp-inference',
    plan:{version:1,fixture:'omp-tool',variants:[{}]},runs:[{sample:'never forwarded'}]};
  const replay = parsePlanFromTraceText(JSON.stringify(trace));
  assert.equal(replay.fixture,'omp-tool');
  assert.equal(Object.hasOwn(replay,'runs'),false);
  assert.throws(() => parsePlanText(JSON.stringify({...trace.plan,variants:[{context:4096}]})),UsageError);
});

test('parsePlanFromTraceText rejects unknown wrapper keys and receipt-only traces', () => {
  for (const bad of [
    '{"traceVersion":2,"plan":{"version":1,"fixture":"arithmetic","variants":[{}]}}',
    '{"plan":{"version":1,"fixture":"arithmetic","variants":[{}]},"shell":"rm -rf /"}',
    '{"runs":[{"error":"model-not-cached"}]}',
    '{"traceVersion":1}',
    'not json',
  ]) {
    assert.throws(() => parsePlanFromTraceText(bad), UsageError, bad);
  }
  assert.throws(
    () => parsePlanFromTraceText('x'.repeat(1024 * 1024 + 1)), UsageError);
});

// --- receipt / inventory parsing ---

test('summarizeReceipt shows measurements, reference failure and effective options', () => {
  const receipt = {runs:[
    {variant:0,tokens:{generated:4},timing:{ttftMs:120.5,decodeMs:300,decodeTokensPerSecond:13.3},
      applied:{threads:1},configured:{threads:2},fallbacks:['threads'],reference:{matches:false}},
    {variant:1,error:'model-not-cached'},
  ]};
  const summary = summarizeReceipt(receipt);
  assert.equal(summary.outcome, 'failed');
  assert.equal(summary.runs, 2);
  assert.equal(summary.failedRuns, 1);
  assert.equal(summary.summary.totalRuns, 2);
  const byVariant = summary.summary.byVariant;
  assert.equal(byVariant[0].ttftMs.mean, 120.5);
  assert.equal(byVariant[1].runs, 1);
  assert.equal(summary.detail[0].applied.threads,1);
  assert.deepEqual(summary.detail[0].fallbacks,['threads']);
  assert.equal(summary.detail[0].reference.matches,false);
});

test('replay compares only measurements with matching effective settings', () => {
  const run = (threads,ttftMs) => ({variant:0,applied:{threads},timing:{ttftMs}});
  const baseline = {runs:[run(2,30),run(2,30),run(2,null)]};
  const current = {runs:[run(2,20),run(1,20),run(2,20)]};
  assert.deepEqual(compareReceipts(current,baseline),{
    kind:'replay-minus-baseline',pairs:[{run:1,variant:0,ttftMs:-10}],uncomparedRuns:2,
  });
});

test('parseReceiptText rejects malformed or oversize receipts', () => {
  const plan = parsePlanText('{"version":1,"fixture":"arithmetic","variants":[{}]}').wire;
  for (const bad of ['not json','{}','{"version":1,"runs":[{}]}','{"version":1,"error":"arbitrary"}','[]']) {
    assert.throws(() => parseReceiptText(bad,plan),CliError);
  }
  assert.throws(() => parseReceiptText('x'.repeat(524288 + 1),plan),CliError);
  assert.equal(parseReceiptText('{"version":1,"error":"device-memory-floor"}',plan).outcome,'failed');
});

test('inventory parses and summarizes statically', () => {
  const inv = parseInventoryText(JSON.stringify({
    version: 1,
    backend: {engine: 'wllama-wasm', device: 'cpu', runtimeVersion: '4.0.0'},
    model: {id: '0.9B/1B-Q4_K_M', bytes: 666184064, quantization: 'Q4_K_M'},
    limits: {maxVariants: 2, maxRepetitions: 3, maxRuns: 6, maxTokensPerRun: 96, maxContext: 4096},
    fields: {threads: {}, context: {}},
    fixtures: {arithmetic: {}, sequence: {}},
    unsupported: [{key: 'webgpu'}, {key: 'graphOptions'}],
  }));
  const summary = summarizeInventory(inv);
  assert.equal(summary.version, 1);
  assert.equal(summary.modelId, '0.9B/1B-Q4_K_M');
  assert.equal(summary.fieldCount, 2);
  assert.deepEqual(summary.unsupported, ['webgpu', 'graphOptions']);
  assert.throws(() => parseInventoryText('{"version":2}'), CliError);
  assert.throws(() => parseInventoryText('nope'), CliError);
});

// --- TOON encoding ---

test('toTOON encodes objects, arrays and tabular rows', () => {
  const out = toTOON({
    outcome: 'done', runs: 2,
    summary: {totalRuns: 2, byVariant: [{variant: 0, runs: 2, ttftMs: {count: 2, mean: 1.5}}]},
  });
  assert.match(out, /^outcome: done$/m);
  assert.match(out, /^runs: 2$/m);
  assert.match(out, /^ {2}totalRuns: 2$/m);
  assert.ok(out.includes('byVariant[1]:'));
  assert.ok(!out.includes('\r'));
  assert.ok(!/[ \t]+$/m.test(out));
});

test('toTOON quotes exactly the ambiguous strings and escapes controls', () => {
  const quoted = s => toTOON({k: s}).split('\n')[0];
  assert.equal(quoted('plain'), 'k: plain');
  assert.equal(quoted('with,comma'), 'k: "with,comma"');
  assert.equal(quoted('with:colon'), 'k: "with:colon"');
  assert.equal(quoted('[bracket]'), 'k: "[bracket]"');
  assert.equal(quoted('42'), 'k: "42"');
  assert.equal(quoted('true'), 'k: "true"');
  assert.equal(quoted(''), 'k: ""');
  assert.equal(quoted('-lead'), 'k: "-lead"');
  assert.equal(quoted('#hash'), 'k: "#hash"');
  assert.equal(quoted(' trail '), 'k: " trail "');
  assert.equal(quoted('a\nb'), 'k: "a\\nb"');
  assert.equal(quoted('say "hi"'), 'k: "say \\"hi\\""');
  assert.equal(quoted('back\\slash'), 'k: "back\\\\slash"');
});

test('toTOON canonicalizes numbers and renders empty containers', () => {
  assert.equal(toTOON({k: -0}), 'k: 0');
  assert.equal(toTOON({k: 1.0}), 'k: 1');
  assert.equal(toTOON({k: 1.5}), 'k: 1.5');
  assert.equal(toTOON({k: []}), 'k: []');
  assert.equal(toTOON({k: [1, 2, 3]}), 'k[3]: 1,2,3');
  assert.equal(toTOON({k: null, b: true, f: false}), 'k: null\nb: true\nf: false');
  assert.equal(toTOON({'odd-key': 1}), '"odd-key": 1');
  assert.equal(toTOON({k: Number.NaN}), 'k: null');
});

// --- trace-out: exclusive, private, replayable ---

test('writeTraceOut creates once with mode 0600 and round-trips through replay parsing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tabrun-trace-'));
  const path = join(dir, 'trace.json');
  const plan = {version: 1, fixture: 'arithmetic', repetitions: 1, orderSeed: 0, variants: [{}]};
  const receipt = {runs: [{variant: 0, outputTokens: 1}]};
  const {bytes, sha256} = writeTraceOut(path, {traceVersion: 1, plan, receipt});
  const raw = await readFile(path, 'utf8');
  assert.equal(bytes, Buffer.byteLength(raw));
  assert.equal(sha256, createHash('sha256').update(raw).digest('hex'));
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  assert.deepEqual(parsePlanFromTraceText(raw), plan);
  assert.throws(() => writeTraceOut(path, {traceVersion: 1, plan, receipt}), CliError);
});

// --- handoff delivery: separate FD, never stdout-shaped ---

test('writeHandoff writes one JSON line with answer and identity to the fd', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'tabrun-handoff-'));
  const path = join(dir, 'handoff.jsonl');
  const fd = openSync(path, 'w');
  try { writeHandoff(fd, 'TABRUN1.answer', 'IDENT42'); } finally { closeSync(fd); }
  const line = (await readFile(path, 'utf8')).trim();
  assert.deepEqual(JSON.parse(line), {answer: 'TABRUN1.answer', identity: 'IDENT42'});
});

test('tty prompt carries the answer and cross-device instructions', () => {
  const prompt = formatTtyPrompt('TABRUN1.answer', 'IDENT42');
  assert.match(prompt, /TABRUN1\.answer/);
  assert.match(prompt, /laptop/);
  assert.match(prompt, /IDENT42/);
});

// --- polling + cancellation acknowledgement ---

test('pollUntil returns the first truthy probe and times out otherwise', async () => {
  let calls = 0;
  const value = await pollUntil(async () => (++calls >= 3 ? 'ready' : null),
    {timeoutMs: 5000, intervalMs: 1});
  assert.equal(value, 'ready');
  await assert.rejects(
    pollUntil(async () => null, {timeoutMs: 5, intervalMs: 1}), CliError);
  await assert.rejects(
    pollUntil(async () => null, {timeoutMs: 5000, intervalMs: 1, cancelled: () => true}),
    CancelledError);
});

// --- help / home UX ---

test('help documents prerequisites including the laptop consent step', () => {
  assert.match(TOP_HELP, /inventory/);
  assert.match(TOP_HELP, /session/);
  assert.match(TOP_HELP, /replay/);
  assert.match(HELP.session, /stdin/);
  assert.match(HELP.session, /--handoff-fd/);
  assert.match(HELP.session, /--tty-answer/);
  assert.match(HELP.session, /\/dev\/tty/);
  assert.match(HELP.session, /inference/i);
  assert.match(HELP.session, /consent|tick|approve/i);
  assert.match(HELP.inventory, /--origin/);
  assert.match(HELP.replay, /plan/i);
});

test('CLI with no arguments prints the TOON home view and exits 0', async () => {
  const {code, stdout} = await cli([]);
  assert.equal(code, 0);
  assert.match(stdout, /^bin: /m);
  assert.match(stdout, /^commands\[3\]/m);
});

test('CLI --help prints text help and exits 0 without a browser', async () => {
  const top = await cli(['--help']);
  assert.equal(top.code, 0);
  assert.match(top.stdout, /session/);
  const sub = await cli(['session', '--help']);
  assert.equal(sub.code, 0);
  assert.match(sub.stdout, /--handoff-fd/);
});

test('CLI rejects unknown flags on stdout as TOON with exit 2', async () => {
  const {code, stdout} = await cli(['inventory', '--origin', ORIGIN, '--nope']);
  assert.equal(code, 2);
  assert.match(stdout, /^error: /m);
  assert.match(stdout, /--nope/);
  assert.match(stdout, /--origin/);
});

test('CLI missing origin exits 2 before touching stdin or a browser', async () => {
  const {code, stdout} = await cli(['session', '--plan-file', 'p.json', '--tty-answer'],
    'TABRUN1.super-secret-code');
  assert.equal(code, 2);
  assert.match(stdout, /^error: /m);
  assert.ok(!stdout.includes('super-secret'));
});

test('CLI invalid origin exits 2 and never echoes the stdin invite', async () => {
  const {code, stdout, stderr} = await cli(
    ['session', '--origin', 'http://example.com/wllama/', '--plan-file', 'p.json', '--tty-answer'],
    'TABRUN1.super-secret-code');
  assert.equal(code, 2);
  assert.ok(!stdout.includes('super-secret'));
  assert.ok(!stderr.includes('super-secret'));
});

