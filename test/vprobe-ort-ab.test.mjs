// Unit tests for the ORT A/B harness helpers (tools/vprobe/ort-ab.mjs):
// frozen version labels, JS/WASM artifact pairing markers, artifact
// manifest diffing, nearest-rank p95, and the WebNN silent-fallback
// gate. Written before the module exists; no ORT install, network, or
// env needed (explicitly non-skipping).
import assert from 'node:assert/strict';
import {test} from 'node:test';
import * as ab from '../tools/vprobe/ort-ab.mjs';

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
