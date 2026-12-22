// Pure helpers for the ONNX Runtime Web A/B probe (stable 1.31.1 vs
// dev 1.33.0-dev.20261112-74f861c52). No Node or browser APIs: shared
// by the Linux Node control, the Windows Chrome page, the artifact
// manifest CLI, and the evidence summarizer. Frozen comparison rules
// live in COMPARISON-RULES.md / reference.mjs and are not changed here.

export const ORT_AB_VERSIONS = Object.freeze({
  stable: '1.31.1',
  dev: '1.33.0-dev.20261112-74f861c52',
});

export function expectedOrtVersion(label) {
  const version = ORT_AB_VERSIONS[label];
  if (!version) throw new Error(`unknown ORT label: ${label}`);
  return version;
}

// Version strings actually embedded in each build's WASM binary
// (observed in the registry artifacts): stable embeds the full
// version; the dev build embeds the base version and the git commit
// id as separate strings. JS entry files carry the full version in
// their banner, and the runtime reports it via env.versions.web.
const WASM_MARKERS = Object.freeze({
  stable: Object.freeze(['1.31.1']),
  dev: Object.freeze(['1.33.0', 'git-commit-id=74f861c52']),
});

export function versionMarkers(label) {
  expectedOrtVersion(label);
  return [...WASM_MARKERS[label]];
}

export function checkVersionMarkers(text, label) {
  const missing = versionMarkers(label).filter(m => !text.includes(m));
  return {ok: missing.length === 0, missing};
}

export function runtimeVersionOk(label, reported) {
  return reported === expectedOrtVersion(label);
}

// Artifacts whose hashes pin the JS+WASM pairing for a run: the
// package manifests, both JS entries actually loaded (Node entry and
// the Chrome 'all' bundle source), and the jsep WASM glue+binary
// (ORT's default threaded pair, served/pinned explicitly below).
export const ORT_ARTIFACTS = Object.freeze([
  Object.freeze({rel: 'package.json', role: 'package'}),
  Object.freeze({
    rel: 'node_modules/onnxruntime-common/package.json',
    role: 'common-package',
  }),
  Object.freeze({
    rel: 'dist/ort.node.min.mjs', role: 'node-js', bannerVersion: true,
  }),
  Object.freeze({
    rel: 'dist/ort.all.bundle.min.mjs', role: 'chrome-js',
    bannerVersion: true,
  }),
  Object.freeze({
    rel: 'dist/ort-wasm-simd-threaded.jsep.mjs', role: 'wasm-glue',
  }),
  Object.freeze({
    rel: 'dist/ort-wasm-simd-threaded.jsep.wasm', role: 'wasm',
    wasmMarkers: true,
  }),
]);

// entries: {rel: {sha256, bytes}}. Returns human-readable problems;
// empty means the actual artifacts match the manifest exactly.
export function diffArtifactManifest(expected, actual) {
  const problems = [];
  for (const [rel, exp] of Object.entries(expected)) {
    const act = actual[rel];
    if (!act) {
      problems.push(`${rel}: missing artifact`);
    } else if (act.sha256 !== exp.sha256) {
      problems.push(`${rel}: sha256 mismatch`);
    } else if (act.bytes !== exp.bytes) {
      problems.push(`${rel}: bytes mismatch`);
    }
  }
  for (const rel of Object.keys(actual)) {
    if (!(rel in expected)) problems.push(`${rel}: unexpected artifact`);
  }
  return problems;
}

// Nearest-rank p95: smallest sample s such that >=95% of samples <= s.
export function p95(values) {
  if (!values.length) throw new Error('p95 of empty sample set');
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil(0.95 * sorted.length);
  return sorted[rank - 1];
}

// The int4corrupt control certifies the probe only when a corrupt arm
// actually ran and failed EXPECTED-FAIL. No corrupt case, or every
// corrupt case BLOCKED, is never a pass (the empty-array .every trap).
export function corruptControlOk(verdicts) {
  const corrupt = (verdicts ?? []).filter(c => c.kind === 'int4corrupt');
  return corrupt.length > 0 &&
    corrupt.every(c => c.verdict === 'EXPECTED-FAIL (corrupt control)');
}

export const TIMING_PROTOCOL = Object.freeze({threads: 4, warmups: 2, minPairs: 5});

// Timing pairs alternate which arm runs first so paired deltas are not
// confounded by a systematic second-mover (cache/thermal) advantage.
export function timingOrderForPair(pairIndex) {
  return pairIndex % 2 === 0
    ? ['fp16deq', 'int4'] : ['int4', 'fp16deq'];
}

// Silent-fallback gate for requested WebNN sessions. Returns a block
// reason string, or null when the run may be judged on its numbers.
// A requested-WebNN arm with zero MLContext dispatches, or any output
// not delivered as an ml-tensor, fell back (or was unsupported) and
// must be reported BLOCKED, never PASS. Placement *within* WebNN
// (which device) stays unknown unless the browser reports devices.
export function webnnFallbackBlock(
  {backend, dispatchCalls, outputLocations}) {
  if (backend !== 'webnn') return null;
  if (!(dispatchCalls > 0)) {
    return 'webnn requested but zero MLContext dispatches (silent fallback?)';
  }
  for (const loc of outputLocations ?? []) {
    if (loc !== 'ml-tensor') {
      return `webnn output location ${String(loc)} instead of ml-tensor (silent fallback?)`;
    }
  }
  return null;
}

export function canTime(version, cases) {
  const rows = cases.filter(c => c.version === version && c.backend === 'wasm');
  const variants = ['raw', 'norm'];
  if (!corruptControlOk(rows) ||
      !variants.every(variant =>
        rows.some(c => c.kind === 'int4corrupt' && c.variant === variant))) {
    return false;
  }
  const kinds = ['seeded', 'int4', 'fp16deq'];
  const launches = new Map();
  for (const c of rows) {
    if (!kinds.includes(c.kind) || !variants.includes(c.variant)) continue;
    if (c.verdict !== 'PASS') return false;
    if (!c.source || !Number.isInteger(c.repeat) || c.repeat <= 0) continue;
    if (!launches.has(c.source)) launches.set(c.source, {repeat: c.repeat, matrix: new Set()});
    const launch = launches.get(c.source);
    if (launch.repeat !== c.repeat) return false;
    launch.matrix.add(`${c.kind}:${c.variant}`);
  }
  const complete = new Set();
  for (const {repeat, matrix} of launches.values()) {
    if (matrix.size === kinds.length * variants.length) complete.add(repeat);
  }
  return complete.size >= 2;
}
