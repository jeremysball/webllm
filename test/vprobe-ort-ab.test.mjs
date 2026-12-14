// Unit tests for the ORT A/B harness helpers (tools/vprobe/ort-ab.mjs):
// frozen version labels, JS/WASM artifact pairing markers, artifact
// manifest diffing, nearest-rank p95, and the WebNN silent-fallback
// gate. Written before the module exists; no ORT install, network, or
// env needed (explicitly non-skipping).
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {promisify} from 'node:util';
import * as ab from '../tools/vprobe/ort-ab.mjs';

const execFileAsync = promisify(execFile);

test('A/B version labels are the frozen strings', () => {
  assert.equal(ab.expectedOrtVersion('stable'), '1.31.1');
  assert.equal(ab.expectedOrtVersion('dev'),
    '1.33.0-dev.20261112-74f861c52');
  assert.throws(() => ab.expectedOrtVersion('latest'), /unknown ORT label/);
  assert.throws(() => ab.versionMarkers('https://example.invalid/x'),
    /unknown ORT label/);
});

test('runtime version gate is strict equality with the expected string', () => {
  assert.equal(ab.runtimeVersionOk('stable', '1.31.1'), true);
  assert.equal(ab.runtimeVersionOk('dev',
    '1.33.0-dev.20261112-74f861c52'), true);
  // A mismatched or truncated runtime version must not pass as a pair.
  assert.equal(ab.runtimeVersionOk('dev', '1.33.0'), false);
  assert.equal(ab.runtimeVersionOk('dev', '1.31.1'), false);
  assert.equal(ab.runtimeVersionOk('stable',
    '1.33.0-dev.20261112-74f861c52'), false);
  assert.equal(ab.runtimeVersionOk('stable', undefined), false);
});

test('wasm version markers pair each build with its JS version', () => {
  // Stable wasm embeds the full version string; dev wasm embeds the
  // base version and the git commit id separately (observed in the
  // registry artifacts). Cross-version bytes must not satisfy a label.
  const stableWasm = 'noise|1.31.1|more';
  assert.deepEqual(ab.checkVersionMarkers(stableWasm, 'stable'),
    {ok: true, missing: []});
  assert.equal(ab.checkVersionMarkers(stableWasm, 'dev').ok, false);
  const devWasm = 'x|1.33.0|y git-commit-id=74f861c52 z';
  assert.deepEqual(ab.checkVersionMarkers(devWasm, 'dev'),
    {ok: true, missing: []});
  assert.equal(ab.checkVersionMarkers(devWasm, 'stable').ok, false);
  // Dev marker set is complete only with BOTH strings.
  const partial = ab.checkVersionMarkers('only 1.33.0 here', 'dev');
  assert.equal(partial.ok, false);
  assert.deepEqual(partial.missing, ['git-commit-id=74f861c52']);
});

test('artifact list names the JS and WASM pair actually loaded', () => {
  const rels = ab.ORT_ARTIFACTS.map(a => a.rel);
  assert.ok(rels.includes('dist/ort.node.min.mjs'));
  assert.ok(rels.includes('dist/ort.all.bundle.min.mjs'));
  assert.ok(rels.includes('dist/ort-wasm-simd-threaded.jsep.wasm'));
  assert.ok(rels.includes('dist/ort-wasm-simd-threaded.jsep.mjs'));
  assert.ok(rels.includes('package.json'));
  const byRel = new Map(ab.ORT_ARTIFACTS.map(a => [a.rel, a]));
  assert.equal(byRel.get('dist/ort-wasm-simd-threaded.jsep.wasm').role,
    'wasm');
  assert.equal(byRel.get('dist/ort.all.bundle.min.mjs').role, 'chrome-js');
});

test('artifact manifest diff catches tampering, loss, and extras', () => {
  const make = () => Object.fromEntries(ab.ORT_ARTIFACTS.map(a =>
    [a.rel, {sha256: 'aa'.repeat(32), bytes: 100}]));
  const expected = make();
  assert.deepEqual(ab.diffArtifactManifest(expected, make()), []);
  const tampered = make();
  tampered['dist/ort-wasm-simd-threaded.jsep.wasm'].sha256 =
    'bb'.repeat(32);
  const problems = ab.diffArtifactManifest(expected, tampered);
  assert.equal(problems.length, 1);
  assert.match(problems[0], /jsep\.wasm.*sha256 mismatch/);
  const missing = make();
  delete missing['dist/ort.node.min.mjs'];
  assert.equal(ab.diffArtifactManifest(expected, missing).length, 1);
  const extra = make();
  extra['dist/evil.mjs'] = {sha256: 'cc'.repeat(32), bytes: 1};
  assert.match(ab.diffArtifactManifest(expected, extra)[0],
    /unexpected artifact/);
  const wrongBytes = make();
  wrongBytes['package.json'].bytes = 101;
  assert.match(ab.diffArtifactManifest(expected, wrongBytes)[0],
    /package\.json.*bytes mismatch/);
});

test('corruptControlOk requires an actually-failed corrupt arm', () => {
  const corrupt = (verdict) => ({kind: 'int4corrupt', verdict});
  const other = {kind: 'int4', verdict: 'PASS'};
  // Vacuous cases must not certify the probe.
  assert.equal(ab.corruptControlOk([]), false);
  assert.equal(ab.corruptControlOk([other]), false);
  assert.equal(ab.corruptControlOk([corrupt('BLOCKED')]), false);
  assert.equal(ab.corruptControlOk(
    [corrupt('BLOCKED'), corrupt('BLOCKED')]), false);
  // Only a corrupt arm that ran and failed EXPECTED-FAIL certifies it;
  // a BLOCKED arm alongside is never a pass.
  assert.equal(ab.corruptControlOk([corrupt('EXPECTED-FAIL (corrupt control)')]), true);
  assert.equal(ab.corruptControlOk([other, corrupt('EXPECTED-FAIL (corrupt control)')]), true);
  assert.equal(ab.corruptControlOk(
    [corrupt('EXPECTED-FAIL (corrupt control)'), corrupt('BLOCKED')]), false);
  assert.equal(ab.corruptControlOk(
    [corrupt('INVALID (corrupt control passed)')]), false);
});

test('summarizer reports corruptControlOk=false on empty/BLOCKED evidence', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'vprobe-evidence-'));
  const run = async (name) => {
    const out = join(dir, name);
    await execFileAsync(process.execPath,
      ['tools/vprobe/ort-ab-summarize.mjs', '--evidence', dir, '--out', out]);
    return JSON.parse(await readFile(out, 'utf8'));
  };
  assert.equal((await run('empty.json')).corruptControlOk, false);
  // BLOCKED-only corrupt arm: summary present but no tap evidence.
  await writeFile(join(dir, 'linux-stable-r1.json'), JSON.stringify({
    env: {ort: '1.31.1'},
    summaries: [{kind: 'int4corrupt', variant: 'v1', repeat: 1,
      firstDivergentSerial: -1, firstDivergentBatch: -1, taps: []}],
  }));
  assert.equal((await run('blocked.json')).corruptControlOk, false);
  // A complete corrupt arm that diverged from the reference is EXPECTED-FAIL.
  const control = {
    env: {ort: '1.31.1'},
    summaries: [{kind: 'int4corrupt', variant: 'v1', repeat: 1,
      firstDivergentSerial: 0, firstDivergentBatch: 0,
      taps: ['normed', 'v_pre', 'v_new', 'present_value'].map(tap => ({
        tap, exactDiff: 3, exact: false,
        serialVsRefPass: tap !== 'v_pre', batchVsRefPass: true,
        serialVsRefMaxAbs: tap === 'v_pre' ? 0.2 : 0, batchVsRefMaxAbs: 0,
        serialVsBatchPass: true,
      }))}],
  };
  await writeFile(join(dir, 'linux-stable-r1.json'), JSON.stringify(control));
  assert.equal((await run('failed.json')).corruptControlOk, true);

  // Missing comparison data must not masquerade as a failed corrupt control.
  delete control.summaries[0].taps[0].serialVsBatchPass;
  await writeFile(join(dir, 'linux-stable-r1.json'), JSON.stringify(control));
  const incomplete = await run('incomplete.json');
  assert.equal(incomplete.cases[0].verdict, 'BLOCKED');
  assert.equal(incomplete.corruptControlOk, false);
});

test('timing pairs alternate fp16deq/int4 order', () => {
  assert.deepEqual(ab.timingOrderForPair(0), ['fp16deq', 'int4']);
  assert.deepEqual(ab.timingOrderForPair(1), ['int4', 'fp16deq']);
  assert.deepEqual(ab.timingOrderForPair(2), ['fp16deq', 'int4']);
  assert.deepEqual(ab.timingOrderForPair(3), ['int4', 'fp16deq']);
});

test('p95 is nearest-rank and reporting needs raw samples', () => {
  assert.equal(ab.p95([1]), 1);
  assert.equal(ab.p95([5, 1, 3, 2, 4]), 5); // ceil(.95*5)=5th
  const twenty = Array.from({length: 20}, (_, i) => i + 1);
  assert.equal(ab.p95(twenty), 19); // ceil(.95*20)=19th
  const copy = [...twenty].reverse();
  assert.equal(ab.p95(copy), 19);
  assert.deepEqual(copy, [...twenty].reverse()); // input not mutated
  assert.throws(() => ab.p95([]), /empty/);
});

test('webnn silent fallback is blocked, never a pass', () => {
  const ml = ['ml-tensor', 'ml-tensor'];
  assert.equal(ab.webnnFallbackBlock({
    backend: 'webnn', dispatchCalls: 199, outputLocations: ml}), null);
  assert.match(ab.webnnFallbackBlock({
    backend: 'webnn', dispatchCalls: 0, outputLocations: []}),
    /zero MLContext dispatches/);
  assert.match(ab.webnnFallbackBlock({
    backend: 'webnn', dispatchCalls: 12,
    outputLocations: ['ml-tensor', 'gpu-buffer']}), /gpu-buffer/);
  assert.match(ab.webnnFallbackBlock({
    backend: 'webnn', dispatchCalls: 12,
    outputLocations: ['ml-tensor', undefined]}), /undefined/);
  // WASM backend is not subject to the WebNN gate.
  assert.equal(ab.webnnFallbackBlock({
    backend: 'wasm', dispatchCalls: 0, outputLocations: []}), null);
  assert.equal(ab.webnnFallbackBlock({
    backend: 'linux-wasm', dispatchCalls: 0, outputLocations: []}), null);
});

test('timing requires the complete repeated WASM matrix and both corrupt controls', () => {
  const real = ['seeded', 'fp16deq', 'int4'].flatMap(kind =>
    ['raw', 'norm'].flatMap(variant => [1, 2].map(repeat =>
      ({version: 'stable', backend: 'wasm', kind, variant, repeat, verdict: 'PASS'}))));
  const controls = ['raw', 'norm'].map(variant =>
    ({version: 'stable', backend: 'wasm', kind: 'int4corrupt', variant, repeat: 1,
      verdict: 'EXPECTED-FAIL (corrupt control)'}));
  const rows = [...real, ...controls];
  assert.equal(ab.canTime('stable', rows), true);
  assert.equal(ab.canTime('dev', rows), false);
  assert.equal(ab.canTime('stable', rows.map(c =>
    c.kind !== 'int4corrupt' && c.variant === 'norm' ? {...c, repeat: c.repeat + 2} : c)),
  false, 'F4: disjoint passing repeats have no complete matrix');
  assert.equal(ab.canTime('stable', rows.filter(c =>
    !(c.kind === 'int4corrupt' && c.variant === 'norm'))), false);
  assert.equal(ab.canTime('stable', rows.filter(c => c.kind !== 'seeded')), false);
  assert.equal(ab.canTime('stable', rows.filter(c =>
    !(c.kind === 'int4' && c.variant === 'norm' && c.repeat === 2))), false);
  assert.equal(ab.canTime('stable', rows.map(c =>
    c.kind === 'fp16deq' && c.variant === 'raw' ? {...c, repeat: 1} : c)), false);
  assert.equal(ab.canTime('stable', rows.map(c =>
    c.kind === 'seeded' && c.variant === 'raw' ? {...c, verdict: 'FAIL'} : c)), false);
  assert.equal(ab.canTime('stable', rows.map(c =>
    c.kind === 'int4corrupt' && c.variant === 'raw' ? {...c, verdict: 'BLOCKED'} : c)), false);
});

test('summarizer withholds timings when a correctness matrix is incomplete', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'ort-ab-matrix-'));
  const input = join(dir, 'win-stable-wasm-r1.log');
  const out = join(dir, 'summary.json');
  const script = new URL('../tools/vprobe/ort-ab-summarize.mjs', import.meta.url).pathname;
  const real = ['seeded', 'fp16deq', 'int4'].flatMap(kind =>
    ['raw', 'norm'].flatMap(variant => [1, 2].map(repeat => ({kind, variant, repeat}))));
  const controls = ['raw', 'norm'].map(variant =>
    ({kind: 'int4corrupt', variant, repeat: 1}));
  const complete = [...real, ...controls];

  async function summarize(rows, omitTap = () => false, corruptMax = 0.2) {
    const lines = rows.flatMap(c =>
      ['normed', 'v_pre', 'v_new', 'present_value']
        .filter(tap => !omitTap(c, tap))
        .map(tap => {
          const pass = c.kind !== 'int4corrupt' || tap !== 'v_pre';
          return `TEST VPROBE_TAP ${JSON.stringify({
            backend: 'wasm', ...c, tap,
            sr: {pass, max: pass ? 0 : corruptMax},
            br: {pass, max: pass ? 0 : corruptMax}, sb: {pass: true},
          })}`;
        }));
    lines.push(`TEST VPROBE_TIMING ${JSON.stringify({
      rows: 1, threads: 4, warmups: 2, pairs: 5,
      fp16deqMs: [1, 1, 1, 1, 1], int4Ms: [2, 2, 2, 2, 2],
    })}`);
    await writeFile(input, `${lines.join('\n')}\n`);
    await execFileAsync(process.execPath, [script, '--evidence', dir, '--out', out]);
    return JSON.parse(await readFile(out, 'utf8'));
  }

  assert.equal((await summarize(complete)).timing.length, 1);
  for (const max of [0.005, 0.05, null, '0.2']) {
    const weak = await summarize(complete, undefined, max);
    assert.equal(weak.corruptControlOk, false, `maxAbs=${max}`);
    assert.equal(weak.timing.length, 0);
  }
  assert.equal((await summarize([...real.map(c =>
    c.variant === 'norm' ? {...c, repeat: c.repeat + 2} : c), ...controls])).timing.length, 0);
  assert.equal((await summarize(complete.filter(c =>
    !(c.kind === 'int4corrupt' && c.variant === 'norm')))).timing.length, 0);
  assert.equal((await summarize(complete.filter(c => c.kind !== 'seeded'))).timing.length, 0);
  assert.equal((await summarize(complete.filter(c =>
    !(c.kind === 'int4' && c.variant === 'norm' && c.repeat === 2)))).timing.length, 0);

  const missingRealTap = await summarize(complete, (c, tap) =>
    c.kind === 'int4' && c.variant === 'norm' && c.repeat === 2 && tap === 'v_new');
  assert.equal(missingRealTap.cases.find(c =>
    c.kind === 'int4' && c.variant === 'norm' && c.repeat === 2).verdict, 'BLOCKED');
  assert.equal(missingRealTap.timing.length, 0);

  const missingControlTap = await summarize(complete, (c, tap) =>
    c.kind === 'int4corrupt' && c.variant === 'norm' && tap === 'normed');
  assert.equal(missingControlTap.cases.find(c =>
    c.kind === 'int4corrupt' && c.variant === 'norm').verdict, 'BLOCKED');
  assert.equal(missingControlTap.corruptControlOk, false);
  assert.equal(missingControlTap.timing.length, 0);
});
