// Unit tests for the ORT A/B harness helpers (tools/vprobe/ort-ab.mjs):
// frozen version labels, JS/WASM artifact pairing markers, artifact
// manifest diffing, nearest-rank p95, and the WebNN silent-fallback
// gate. Written before the module exists; no ORT install, network, or
// env needed (explicitly non-skipping).
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {mkdtemp, readFile, rm, writeFile} from 'node:fs/promises';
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
  const wrongVersion = {...control, env: {...control.env, ortLabel: 'dev'}};
  await writeFile(join(dir, 'linux-stable-r1.json'), JSON.stringify(wrongVersion));
  const wrong = await run('wrong-version.json');
  assert.equal(wrong.cases[0].verdict, 'BLOCKED');
  assert.equal(wrong.corruptControlOk, false);

  // Missing comparison data must not masquerade as a failed corrupt control.
  delete control.summaries[0].taps[0].serialVsBatchPass;
  await writeFile(join(dir, 'linux-stable-r1.json'), JSON.stringify(control));
  const incomplete = await run('incomplete.json');
  assert.equal(incomplete.cases[0].verdict, 'BLOCKED');
  assert.equal(incomplete.corruptControlOk, false);
});

test('Linux fresh-process evidence rejects internal repeats and conflicting taps', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ort-ab-linux-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const out = join(dir, 'summary.json');
  const run = async summaries => {
    await writeFile(join(dir, 'linux-stable-r1.json'), JSON.stringify({env: {ort: '1.31.1'}, summaries}));
    await execFileAsync(process.execPath,
      ['tools/vprobe/ort-ab-summarize.mjs', '--evidence', dir, '--out', out]);
    return JSON.parse(await readFile(out, 'utf8')).cases.map(c => c.verdict);
  };
  const taps = ['normed', 'v_pre', 'v_new', 'present_value'].map(tap => ({
    tap, serialVsRefPass: true, batchVsRefPass: true, serialVsBatchPass: true,
  }));
  const pass = {kind: 'int4', variant: 'norm', repeat: 1, taps};
  const fail = {...taps[0], serialVsRefPass: false};
  const second = {...pass, repeat: 2};
  assert.deepEqual(await run([pass, pass]), ['PASS']);
  assert.deepEqual(await run([{...pass, taps: [fail, ...taps.slice(1)]}, second]), ['BLOCKED']);
  assert.deepEqual(await run([second]), ['BLOCKED']);
  for (const duplicates of [[fail, ...taps], [...taps, fail]]) {
    assert.deepEqual(await run([{...pass, taps: duplicates}]), ['BLOCKED']);
  }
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
      ({version: 'stable', backend: 'wasm', kind, variant, repeat,
        source: `r${repeat}.log`, verdict: 'PASS'}))));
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

test('summarizer does not stitch Windows launches or accept conflicting duplicate taps', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ort-ab-launch-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const out = join(dir, 'summary.json');
  const timingRow = {
    backend: 'wasm', repeat: 1, rows: 1, threads: 4, warmups: 2, pairs: 5,
    pairFirst: ['fp16deq', 'int4', 'fp16deq', 'int4', 'fp16deq'],
    fp16deqMs: [1, 2, 3, 4, 5], int4Ms: [2, 4, 6, 8, 10],
  };
  const timingLine = row => `TEST VPROBE_TIMING ${JSON.stringify(row)}`;
  const timing = timingLine(timingRow);
  const log = (repeat, kinds) => kinds.flatMap(kind => ['raw', 'norm'].flatMap(variant =>
    ['normed', 'v_pre', 'v_new', 'present_value'].map(tap => {
      const pass = kind !== 'int4corrupt' || tap !== 'v_pre';
      const cmp = {pass, max: pass ? 0 : 0.2};
      return `TEST VPROBE_TAP ${JSON.stringify({
        backend: 'wasm', repeat, kind, variant, tap, sr: cmp, br: cmp, sb: {pass: true},
      })}`;
    })));
  const kinds = ['seeded', 'fp16deq', 'int4'];
  const put = (name, lines) => writeFile(join(dir, `win-stable-wasm-${name}.log`), lines.join('\n'));
  const run = async () => {
    await execFileAsync(process.execPath,
      ['tools/vprobe/ort-ab-summarize.mjs', '--evidence', dir, '--out', out]);
    return JSON.parse(await readFile(out, 'utf8'));
  };
  await put('timing', [timing]);
  await put('control', log(3, ['int4corrupt']));
  for (const repeat of [1, 2]) await put(`r${repeat}`, log(repeat, kinds));
  const [stats] = (await run()).timing;
  assert.deepEqual(stats.pairedDeltasMs, [1, 2, 3, 4, 5]);
  assert.deepEqual([stats.fp16deqMedian, stats.int4P95], [3, 10]);
  const second = {...timingRow, repeat: 4};
  await put('timing-r4', [timingLine(second)]);
  const both = (await run()).timing;
  assert.equal(both.length, 2, 'distinct valid repeats must both survive');
  assert.deepEqual(both.sort((a, b) => a.repeat - b.repeat).map(t => [t.repeat, t.pairedDeltasMs]), [
    [1, [1, 2, 3, 4, 5]], [4, [1, 2, 3, 4, 5]],
  ]);
  await put('timing-r4-conflict', [timingLine({...second, int4Ms: [3, 4, 6, 8, 10]})]);
  assert.deepEqual((await run()).timing.map(t => t.repeat), [1],
    'conflicting records for repeat 4 must not invalidate repeat 1');
  await put('timing-r4', []);
  await put('timing-r4-conflict', []);
  const start = 'START v26.0.0 wasm repeat 1 timing 1 available MiB 1000';
  const host = 'TEST VPROBE_HOST {"backend":"wasm","repeat":1,"ortLabel":"stable","versionOk":true}';
  for (const [label, lines] of [
    ['one unlabelled pair', [timingLine({rows: 1, pairs: 1, fp16deqMs: [1], int4Ms: [2]})]],
    ['wrong threads', [timingLine({...timingRow, threads: 1})]],
    ['wrong warmups', [timingLine({...timingRow, warmups: 3})]],
    ['missing order', [timingLine({...timingRow, pairFirst: undefined})]],
    ['nonalternating order', [timingLine({...timingRow, pairFirst: Array(5).fill('fp16deq')})]],
    ['unpaired samples', [timingLine({...timingRow, int4Ms: [1]})]],
    ['invalid samples', [timingLine({...timingRow, int4Ms: [2, 4, null, 8, 10]})]],
    ['wrong shape', [timingLine({...timingRow, rows: 2})]],
    ['wrong backend', [timingLine({...timingRow, backend: 'webnn'})]],
    ['multiple starts', [start, timing, start]],
    ['wrong host repeat', [host.replace('"repeat":1', '"repeat":2'), timing]],
    ['timing disabled', [start.replace('timing 1', 'timing 0'), timing]],
    ['wrong start repeat', [start.replace('repeat 1', 'repeat 2'), timing]],
    ['wrong start backend', [start.replace('wasm', 'webnn'), timing]],
    ['no cross-origin isolation', [host.replace('}', ',"crossOriginIsolated":false}'), timing]],
    ['artifact hash mismatch', ['ARTIFACTS {"wasmMatch":false}', timing]],
    ['fatal launch', [timing, 'TEST VPROBE_FATAL {"error":"aborted"}']],
    ['version mismatch', [host.replace('"versionOk":true', '"versionOk":false'), timing]],
    ['conflicting duplicate', [timing, timingLine({...timingRow, int4Ms: [3, 4, 6, 8, 10]})]],
  ]) {
    await put('timing', lines);
    assert.deepEqual((await run()).timing, [], label);
  }
  await put('timing', [start, host, timing, timingLine({
    ...timingRow, rows: 32, pairs: 6, pairFirst: [...timingRow.pairFirst, 'int4'],
    fp16deqMs: [...timingRow.fp16deqMs, 7], int4Ms: [...timingRow.int4Ms, 6],
  })]);
  assert.deepEqual((await run()).timing.map(t => [t.rows, t.pairedDeltasMs]), [
    [1, [1, 2, 3, 4, 5]], [32, [1, 2, 3, 4, 5, -1]],
  ]);
  await put('timing', [start, host, timing]);

  const r1 = log(1, kinds);
  const r2 = log(2, kinds);
  await put('r1', [start, ...r1]);
  const start2 = start.replace('repeat 1', 'repeat 2');
  for (const header of [start, start2.replace('wasm', 'webnn'), 'START malformed']) {
    await put('r2', [header, ...r2]);
    const result = await run();
    assert.deepEqual(result.cases.filter(c => c.repeat === 2).map(c => c.verdict),
      Array(6).fill('BLOCKED'), header);
    assert.deepEqual(result.timing, [], header);
  }
  await put('r2', [start2, ...r2]);
  assert.equal((await run()).timing.length, 1);
  for (const metadata of [
    'ARTIFACTS {"ortLabel":"dev"}',
    'ARTIFACTS {"wasmMatch":false}',
    'TEST VPROBE_HOST {"ortLabel":"dev","versionOk":true}',
    'TEST VPROBE_HOST {"runtimeOrtVersion":"1.33.0-dev.20261112-74f861c52","versionOk":true}',
    'TEST VPROBE_HOST {"runtimeOrtVersion":"1.31.1","ort":{"web":"1.33.0-dev.20261112-74f861c52"}}',
    'TEST VPROBE_HOST {"expectedOrtVersion":"1.33.0-dev.20261112-74f861c52"}',
    'TEST VPROBE_HOST {"versionOk":false}',
    'TEST VPROBE_VERSION_MISMATCH {}',
  ]) {
    await put('r1', [...r1, metadata]);
    const result = await run();
    const cases = result.cases.filter(c => c.repeat === 1);
    assert.equal(cases.length, 6, metadata);
    assert.deepEqual(cases.map(c => c.verdict), Array(6).fill('BLOCKED'), metadata);
    assert.equal(result.timing.length, 0, metadata);
    await put('r1', r1);
    await put('timing', [timing, metadata]);
    assert.equal((await run()).timing.length, 0, metadata);
    await put('timing', [start, host, timing]);
  }
  const conflict = r1[0].replace('"pass":true', '"pass":false');
  await put('r1', [conflict, ...r1]);
  assert.equal((await run()).timing.length, 0, 'passing tap cannot overwrite a conflict');
  await put('r1', [...r1, conflict]);
  assert.equal((await run()).timing.length, 0, 'conflict is independent of line order');
  await put('r1', [r1[0], ...r1]);
  assert.equal((await run()).timing.length, 1, 'identical duplicate tap is harmless');

  await put('retry-r1', [conflict]);
  assert.equal((await run()).timing.length, 0, 'conflicting duplicate log is rejected');
  await put('retry-r1', r1);
  assert.equal((await run()).timing.length, 1, 'identical copy is harmless');
  await put('r2', []);
  assert.equal((await run()).timing.length, 0, 'a copy cannot supply a second repeat');
  await put('r1', [...r1, ...log(2, kinds)]);
  assert.equal((await run()).timing.length, 0, 'one log cannot supply two launches');

  for (const repeat of [1, 2]) {
    await put(`r${repeat}`, log(repeat, kinds.slice(0, 1)));
    await put(`retry-r${repeat}`, log(repeat, kinds.slice(1)));
  }
  assert.equal((await run()).timing.length, 0, 'cases in separate launches cannot complete a repeat');

  for (const repeat of [1, 2]) {
    const lines = log(repeat, kinds);
    await put(`r${repeat}`, lines.filter((_, i) => i % 4 !== 0));
    await put(`retry-r${repeat}`, lines.filter((_, i) => i % 4 === 0));
  }
  assert.equal((await run()).timing.length, 0, 'taps in separate launches cannot complete a case');
});

test('summarizer withholds timings when a correctness matrix is incomplete', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'ort-ab-matrix-'));
  t.after(() => rm(dir, {recursive: true, force: true}));
  const out = join(dir, 'summary.json');
  const script = new URL('../tools/vprobe/ort-ab-summarize.mjs', import.meta.url).pathname;
  const real = ['seeded', 'fp16deq', 'int4'].flatMap(kind =>
    ['raw', 'norm'].flatMap(variant => [1, 2].map(repeat => ({kind, variant, repeat}))));
  const controls = ['raw', 'norm'].map(variant =>
    ({kind: 'int4corrupt', variant, repeat: 1}));
  const complete = [...real, ...controls];

  async function summarize(rows, omitTap = () => false, corruptMax = 0.2) {
    const tapLines = cases => cases.flatMap(c =>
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
    const timing = `TEST VPROBE_TIMING ${JSON.stringify({
      backend: 'wasm', repeat: 1, rows: 1, threads: 4, warmups: 2, pairs: 5,
      pairFirst: ['fp16deq', 'int4', 'fp16deq', 'int4', 'fp16deq'],
      fp16deqMs: [1, 1, 1, 1, 1], int4Ms: [2, 2, 2, 2, 2],
    })}`;
    for (const repeat of [1, 2, 3, 4]) {
      const lines = tapLines(rows.filter(c => c.repeat === repeat));
      if (repeat === 1) lines.push(timing);
      await writeFile(join(dir, `win-stable-wasm-r${repeat}.log`), `${lines.join('\n')}\n`);
    }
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
