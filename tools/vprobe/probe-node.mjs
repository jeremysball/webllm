// Linux WASM CPU control for the V-projection probe. Runs the identical
// matrix as the Windows Chrome page (tools/vprobe/probe.mjs) via the
// shared matrix.mjs, on ORT-WASM CPU in Node, against graph files built
// by build_graphs.py (hashes recorded from manifest.json).
//
// With --label/--ort-dir (the ORT A/B mode) the ORT package is loaded
// from an isolated install directory instead of the worktree's
// installed dependency: the entry file is resolved from that package's
// own exports map, the jsep WASM pair is pinned inside the same
// directory (ORT's default threaded pair), the runtime-reported
// version must equal the frozen label version, and every artifact is
// re-hashed against the ort-ab-manifest before any arm runs. Product
// dependency pins are never touched. Without --ort-dir the legacy bare
// 'onnxruntime-web' import is kept for reproducing the frozen probe.
//
// Usage: node tools/vprobe/probe-node.mjs --graphs DIR [--out FILE]
//            [--repeat N] [--kinds seeded,fp16deq,int4,int4corrupt]
//            [--ort-dir DIR --label stable|dev
//             [--artifact-manifest ort-manifest.json]]
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {buildRefs, firstDivergent, runArm} from './matrix.mjs';
import {
  ORT_ARTIFACTS, diffArtifactManifest, expectedOrtVersion,
  runtimeVersionOk,
} from './ort-ab.mjs';
import {TOLERANCES, compareToRef, halfBitsToF64} from './reference.mjs';

const args = process.argv.slice(2);
const opt = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const graphsDir = opt('--graphs');
if (!graphsDir) throw new Error('--graphs DIR required');
const repeat = Number(opt('--repeat') ?? 1);
const kinds = (opt('--kinds') ?? 'seeded,fp16deq,int4,int4corrupt').split(',');
const ortDir = opt('--ort-dir');
const label = opt('--label');
const artifactManifestPath = opt('--artifact-manifest');
if (label && !ortDir) throw new Error('--label requires --ort-dir');
if (ortDir && !label) throw new Error('--ort-dir requires --label');
const expectedVersion = label ? expectedOrtVersion(label) : null;

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const load = async name => new Uint8Array(await readFile(join(graphsDir, name)));
const manifest = JSON.parse(await readFile(
  join(graphsDir, 'manifest.json'), 'utf8'));

// Graph/aux hashes are the fixed inputs of the A/B: refuse to run if
// any staged file differs from the build manifest.
let graphHashesVerified = 0;
for (const section of ['graphs', 'aux']) {
  for (const [name, meta] of Object.entries(manifest[section] ?? {})) {
    const bytes = await load(name);
    if (bytes.length !== meta.bytes || sha256(bytes) !== meta.sha256) {
      throw new Error(`graph artifact mismatch: ${name}`);
    }
    graphHashesVerified++;
  }
}

// Load ORT from the isolated install (A/B) or the ambient install.
let ort, ortEntry = 'bare:onnxruntime-web';
if (ortDir) {
  const dir = resolve(ortDir);
  const pkg = JSON.parse(await readFile(join(dir, 'package.json'), 'utf8'));
  if (pkg.version !== expectedVersion) {
    throw new Error(
      `ort-dir package version ${pkg.version} != ${expectedVersion}`);
  }
  const entryRel = pkg.exports?.['.']?.node?.import;
  if (!entryRel) throw new Error('package exports has no node entry');
  ortEntry = entryRel;
  const mod = await import(pathToFileURL(join(dir, entryRel)).href);
  ort = mod.default ?? mod;
  if (artifactManifestPath) {
    const am = JSON.parse(await readFile(artifactManifestPath, 'utf8'));
    if (am.label !== label || am.version !== expectedVersion) {
      throw new Error('artifact manifest label/version mismatch');
    }
    const actual = {};
    for (const art of ORT_ARTIFACTS) {
      const bytes = await readFile(join(dir, art.rel));
      actual[art.rel] = {sha256: sha256(bytes), bytes: bytes.length};
    }
    const problems = diffArtifactManifest(am.artifacts, actual);
    if (problems.length) {
      throw new Error(
        `artifact pairing failed:\n${problems.join('\n')}`);
    }
  }
} else {
  const ortModule = await import('onnxruntime-web');
  ort = ortModule.default ?? ortModule;
}
const runtimeVersions = ort.env.versions ?? {};
if (label && !runtimeVersionOk(label, runtimeVersions.web)) {
  throw new Error(
    `runtime ort version ${runtimeVersions.web} != expected ${expectedVersion} (${label})`);
}

ort.env.wasm.numThreads = 4;
if (ortDir) {
  const dir = resolve(ortDir);
  const relOf = role => ORT_ARTIFACTS.find(a => a.role === role).rel;
  ort.env.wasm.wasmPaths = {
    wasm: join(dir, relOf('wasm')),
    mjs: join(dir, relOf('wasm-glue')),
  };
}
const refs = buildRefs({
  packedV: await load('packed_v.q4'),
  seededV: await load('seeded_v_weight.fp16.bin'),
  seededNorm: await load('seeded_norm.fp16.bin'),
  prodNorm: await load('norm_prod.fp16.bin'),
});
const dequantHalf = await load('dequant_v.fp16.bin');
const dequantPyF64 = halfBitsToF64(new Uint16Array(
  dequantHalf.buffer, dequantHalf.byteOffset, dequantHalf.byteLength / 2));
const unpackCrossCheck = compareToRef(
  refs.dequantF64, dequantPyF64, TOLERANCES.projection);

const hooks = {
  loadGraph: load,
  createSession: bytes => ort.InferenceSession.create(bytes, {
    executionProviders: ['wasm'], graphOptimizationLevel: 'basic',
  }),
  tensor: (dims, bits) => new ort.Tensor('float16', new Uint16Array(bits), dims),
};

const allRecords = [];
const summaries = [];
for (let rep = 1; rep <= repeat; rep++) {
  for (const kind of kinds) {
    for (const variant of ['raw', 'norm']) {
      const records = await runArm(hooks, refs, {
        backend: 'linux-wasm', kind, variant, repeat: rep,
      });
      allRecords.push(...records);
      summaries.push({
        kind, variant, repeat: rep,
        firstDivergentSerial: firstDivergent(records, 'serial'),
        firstDivergentBatch: firstDivergent(records, 'batch'),
        taps: records.map(r => ({
          tap: r.tap, exact: r.exact.exact, exactDiff: r.exact.diff,
          serialVsBatchPass: r.serialVsBatch.pass,
          serialVsRefPass: r.serialVsRef.pass,
          batchVsRefPass: r.batchVsRef.pass,
          serialVsRefMaxAbs: r.serialVsRef.maxAbs,
          batchVsRefMaxAbs: r.batchVsRef.maxAbs,
          serialVsBatchMaxAbs: r.serialVsBatch.maxAbs,
        })),
      });
      console.log(`done ${kind} ${variant} rep${rep}`);
    }
  }
}

const result = {
  backend: 'linux-wasm',
  env: {node: process.version, ort: runtimeVersions.web ?? 'unknown',
        platform: process.platform, arch: process.arch,
        ortLabel: label, ortVersion: expectedVersion,
        ortDir: ortDir ?? null, ortEntry,
        runtimeVersions, graphHashesVerified,
        artifactManifest: artifactManifestPath ?? null},
  manifestGraphs: manifest.graphs,
  unpackCrossCheck,
  summaries,
  records: allRecords,
};
const out = opt('--out');
if (out) await writeFile(out, JSON.stringify(result, null, 1));
console.log(JSON.stringify({summaries, unpackCrossCheck}, null, 1));
