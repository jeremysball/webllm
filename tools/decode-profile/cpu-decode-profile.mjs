// Matched CPU decode profiling for the K2 INT4 model (baseline 03d03c1).
//
// Isolates, on the ONNX Runtime WASM CPU execution provider in Node:
//   * the real INT4 decoder-layer graph at decode shapes (M=1),
//   * the real INT4 lm-head graph,
//   * single-projection MatMulNBits graphs at every decode projection shape
//     and FP16 Gemm graphs at matched shapes (paired, alternating order),
//   * JS-side costs the CPU path still pays per token: fillInt4Inputs
//     (embedding copy + mask fill + rope), ORT tensor creation/disposal,
//     the logits argmax scan, KV-sized copies, and a JS dequant matvec.
//
// Correctness gates run before any timing is reported: synthetic INT4/FP16
// projections and (when generated) a real packed projection must match the
// pure-JS reference in int4-reference.mjs within preregistered tolerances
// with an exact argmax, and real layer/head runs must be bit-exact on
// repeat. ORT-Web discards node profiling data, so layer-internal time is
// isolated as (layer run) minus (sum of its synthetic projection runs).
//
// All data is local: committed small fixtures, scratch fixtures from
// gen-fixtures.py, and the local INT4 export directory (weights are never
// committed). No network, no WebNN, no device claims: the EP is 'wasm'.

import {existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {hostname, cpus} from 'node:os';
import * as ort from 'onnxruntime-web/all';
import {
  argmax, compareOutputs, failedGates, matVecF16, matVecInt4, mulberry32,
  splitPacked, summarize,
} from './int4-reference.mjs';
import {
  createInt4Inputs, fillInt4Inputs,
} from '../../public/components/int4-inputs.ts';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../..');

// Preregistered gate tolerances (set before timing; see STATUS.md).
const SMALL_GATE = {atol: 0.05, rtol: 0.05};
const REAL_GATE = {atol: 0.5, rtol: 0.1};
const LAYER_SHAPES = ['q', 'k', 'v', 'o', 'gate', 'up', 'down'];

function arg(name, fallback) {
  const i = process.argv.indexOf('--' + name);
  return i >= 0 ? process.argv[i + 1] : fallback;
}
const threads = Number(arg('threads', 4));
const capacities = arg('capacities', '64,1024').split(',').map(Number);
const reps = Number(arg('reps', 9));
const chainReps = Number(arg('chain-reps', 3));
const weightsDir = resolve(arg('weights-dir',
  join(repoRoot, 'onnx-export/k2-horizon-0.9b-int4')));
const fixtureDir = resolve(arg('fixture-dir', join(here, 'fixtures')));
const scratchDir = resolve(arg('scratch-dir', join(here, 'fixtures')));
const outPath = arg('out', null);

const layout = JSON.parse(readFileSync(
  join(repoRoot, 'onnx-export/k2-horizon-0.9b-int4/layout.json'), 'utf8'));
const ortDist = join(repoRoot, 'node_modules/onnxruntime-web/dist/');
if (!existsSync(join(ortDist, 'ort-wasm-simd-threaded.wasm'))) {
  throw new Error('onnxruntime-web not found under node_modules; run `npm ci` (or point NODE_PATH-equivalent installs at this repo) first.');
}
ort.env.wasm.wasmPaths = ortDist;
ort.env.wasm.numThreads = threads;

const gaps = [];
const gates = {};
const arms = {};
const note = m => { console.log(m); };
const now = () => performance.now();

async function timeRuns(fn, {warmup = 2, count = reps} = {}) {
  for (let i = 0; i < warmup; i++) await fn();
  const samples = [];
  for (let i = 0; i < count; i++) {
    const t = now();
    await fn();
    samples.push(now() - t);
  }
  return samples;
}

function recordArm(name, samples) {
  arms[name] = summarize(samples);
  const a = arms[name];
  note(`${name}: median ${a.median.toFixed(2)} ms p95 ${a.p95.toFixed(2)} ` +
    `min ${a.min.toFixed(2)} n=${a.n}`);
  return a;
}

// Batched timing for microsecond JS arms: mean per call over a batch,
// repeated so we can report a median of batch means.
function timeBatched(fn, batch = 1000, batches = 5) {
  fn(); // warm
  const means = [];
  for (let b = 0; b < batches; b++) {
    const t = now();
    for (let i = 0; i < batch; i++) fn(i);
    means.push((now() - t) / batch * 1000); // microseconds per call
  }
  return summarize(means);
}

function toF32(tensor) {
  const data = tensor.data;
  if (data instanceof Float16Array) return Float32Array.from(data);
  return Float32Array.from(new Float16Array(
    data.buffer, data.byteOffset, data.length));
}

function bitDiff(a, b) {
  let n = 0;
  const x = a.data, y = b.data;
  for (let i = 0; i < x.length; i++) if (x[i] !== y[i]) n++;
  return n;
}

function disposeAll(out) {
  for (const t of Object.values(out)) t.dispose();
}

async function syntheticSession(bytes) {
  return ort.InferenceSession.create(new Uint8Array(bytes), {
    executionProviders: ['wasm'], graphOptimizationLevel: 'basic',
  });
}

function loadFixture(dir, name) {
  const metaFile = join(dir, `${name}.json`);
  if (!existsSync(metaFile)) return null;
  const meta = JSON.parse(readFileSync(metaFile, 'utf8'));
  const read = suffix => {
    const p = join(dir, `${name}${suffix}`);
    return existsSync(p) ? readFileSync(p) : null;
  };
  return {meta, onnxInt4: read('-int4.onnx'), q4bin: read('-int4.q4bin'),
    onnxFp16: read('-fp16.onnx'), f16bin: read('-fp16.f16bin')};
}


async function gateSynthetic(label, fixture, kind) {
  const {meta} = fixture;
  const x = Float32Array.from(meta.input);
  const session = await syntheticSession(
    kind === 'int4' ? fixture.onnxInt4 : fixture.onnxFp16);
  const feed = {x: new ort.Tensor('float16',
    new Float16Array(Float16Array.from(x)), [1, meta.cols])};
  const out = await session.run(feed);
  const actual = toF32(out.y);
  let expected;
  if (kind === 'int4') {
    expected = matVecInt4(splitPacked(fixture.q4bin, meta.rows, meta.cols),
      x, meta.rows, meta.cols);
  } else {
    const bits = new Uint16Array(fixture.f16bin.buffer,
      fixture.f16bin.byteOffset, fixture.f16bin.length / 2);
    expected = matVecF16(bits, x, meta.rows, meta.cols);
  }
  const gate = compareOutputs(actual, expected,
    kind === 'int4' && meta.rows > 64 ? REAL_GATE : SMALL_GATE);
  gates[label] = {...gate, rows: meta.rows, cols: meta.cols};
  note(`gate ${label}: pass=${gate.pass} maxAbs=${gate.maxAbs.toFixed(4)} ` +
    `topMatch=${gate.topMatch}`);
  disposeAll(out);
  await session.release();
  return gate.pass;
}

async function timeProjection(dir, name, kind) {
  const fixture = loadFixture(dir, name);
  if (!fixture || !(kind === 'int4' ? fixture.onnxInt4 : fixture.onnxFp16)) {
    return null;
  }
  const {meta} = fixture;
  const session = await syntheticSession(
    kind === 'int4' ? fixture.onnxInt4 : fixture.onnxFp16);
  const feed = {x: new ort.Tensor('float16',
    new Float16Array(Float32Array.from(meta.input)), [1, meta.cols])};
  const samples = await timeRuns(async () => {
    const out = await session.run(feed);
    disposeAll(out);
  });
  await session.release();
  return samples;
}

async function pairedProjections(dir, name) {
  const fixture = loadFixture(dir, name);
  if (!fixture?.onnxInt4 || !fixture?.onnxFp16) return;
  const sI = await syntheticSession(fixture.onnxInt4);
  const sF = await syntheticSession(fixture.onnxFp16);
  const feed = {x: new ort.Tensor('float16',
    new Float16Array(Float32Array.from(fixture.meta.input)),
    [1, fixture.meta.cols])};
  for (let i = 0; i < 2; i++) {
    disposeAll(await sI.run(feed));
    disposeAll(await sF.run(feed));
  }
  const a = [], b = [], delta = [];
  for (let i = 0; i < reps; i++) {
    const runOne = async (session, sink) => {
      const t = now();
      disposeAll(await session.run(feed));
      sink.push(now() - t);
    };
    if (i % 2 === 0) { await runOne(sI, a); await runOne(sF, b); }
    else { await runOne(sF, b); await runOne(sI, a); }
    delta.push(a[a.length - 1] - b[b.length - 1]);
  }
  await sI.release();
  await sF.release();
  recordArm(`proj.int4.${name}`, a);
  recordArm(`proj.fp16.${name}`, b);
  arms[`proj.pairedDelta.${name}`] = {
    ...summarize(delta),
    note: 'int4 minus fp16 ms, alternating order',
  };
}

function layerExternalData(layer) {
  const prefix = `model.model.layers.${layer}.`;
  const names = Object.keys(layout.weights)
    .filter(p => p.startsWith(prefix))
    .map(p => p.slice(prefix.length) + '.q4');
  names.push('input_layernorm.weight', 'post_attention_layernorm.weight');
  return names.map(path => ({
    path, data: new Uint8Array(readFileSync(join(weightsDir, prefix + path))),
  }));
}

const graphBytes = name =>
  Uint8Array.from(atob(layout.graphs[name]), c => c.charCodeAt(0));

function fakeEmbeddings() {
  const rows = 2048;
  const bits = new Uint16Array(rows * 1536);
  const view = new Float16Array(bits.buffer);
  const rand = mulberry32(4242);
  for (let i = 0; i < view.length; i++) view[i] = rand() - 0.5;
  return bits;
}

async function main() {
  note(`host ${hostname()} cpus=${cpus().length} model="${cpus()[0].model}"`);
  note(`node ${process.version} ort ${JSON.stringify(ort.env.versions)} ` +
    `threads=${threads} capacities=${capacities.join(',')}`);

  // -- correctness gates -------------------------------------------------
  const small = loadFixture(fixtureDir, 'small');
  if (!small) throw new Error(`small fixtures missing under ${fixtureDir}; run gen-fixtures.py`);
  gates.smallInt4 = await gateSynthetic('smallInt4', small, 'int4');
  gates.smallFp16 = await gateSynthetic('smallFp16', small, 'fp16');

  const realGate = loadFixture(scratchDir, 'gate-real');
  if (realGate?.onnxInt4) {
    gates.realGate = await gateSynthetic('realGate', realGate, 'int4');
  } else {
    gaps.push('real packed-projection gate not generated (gen-fixtures.py --from-q4); JS unpack verified only against synthetic packing + quantize.py cross-check');
  }

  // Enforce the gates before any timing: a failed correctness gate
  // means timings from this harness must not be reported or trusted
  // (main().catch turns this throw into a nonzero exit).
  const failedEarly = failedGates(gates);
  if (failedEarly.length) {
    throw new Error(`correctness gate(s) failed: ${failedEarly.join(', ')}; ` +
      'timings not reported');
  }

  // -- real layer graph ---------------------------------------------------
  for (const requiredFile of ['model.model.layers.0.mlp.gate_proj.weight.q4',
    'model.model.norm.weight', 'model.lm_head.weight.q4']) {
    if (!existsSync(join(weightsDir, requiredFile))) {
      throw new Error(`local INT4 weights missing: ${join(weightsDir, requiredFile)} (pass --weights-dir at a local INT4 export)`);
    }
  }
  const embeddings = fakeEmbeddings();
  const layer = {};
  for (const capacity of capacities) {
    const session = await ort.InferenceSession.create(graphBytes('layer'), {
      executionProviders: ['wasm'], graphOptimizationLevel: 'basic',
      externalData: layerExternalData(0),
      freeDimensionOverrides: {capacity},
    });
    const inputs = createInt4Inputs(1, capacity);
    fillInt4Inputs(inputs, layout, embeddings, [1000], 0, capacity - 1);
    const feeds = {
      hidden: new ort.Tensor('float16', inputs.hidden, [1, 1536]),
      cos: new ort.Tensor('float16', inputs.cos, [64]),
      sin: new ort.Tensor('float16', inputs.sin, [64]),
      mask: new ort.Tensor('float16', inputs.mask, [capacity]),
      past_key: new ort.Tensor('float16',
        new Uint16Array(8 * capacity * 64), [8, capacity, 64]),
      past_value: new ort.Tensor('float16',
        new Uint16Array(8 * capacity * 64), [8, capacity, 64]),
    };
    // determinism gate (bit-exact repeat of all outputs)
    const r1 = await session.run(feeds);
    const r2 = await session.run(feeds);
    const diffs = {};
    for (const k of Object.keys(r1)) diffs[k] = bitDiff(r1[k], r2[k]);
    gates[`layerRepeatCap${capacity}`] = {
      pass: Object.values(diffs).every(d => d === 0), diffs,
    };
    const keep = r1.output.data;
    disposeAll(r1); disposeAll(r2);
    const samples = await timeRuns(async () => {
      disposeAll(await session.run(feeds));
    });
    recordArm(`layer.int4.cap${capacity}`, samples);
    layer[capacity] = {session, feeds, samples, keep};
  }

  // chained x28 (same session/weights rotated as production rotates layers)
  {
    const {session, feeds} = layer[capacities[0]];
    const samples = await timeRuns(async () => {
      let hidden = feeds.hidden;
      let pastKey = feeds.past_key, pastValue = feeds.past_value;
      let owned = [];
      for (let i = 0; i < 28; i++) {
        const out = await session.run({
          ...feeds, hidden, past_key: pastKey, past_value: pastValue,
        });
        owned.push(out.output, out.present_key, out.present_value);
        hidden = out.output;
        pastKey = out.present_key;
        pastValue = out.present_value;
      }
      for (const t of owned) t.dispose();
    }, {warmup: 1, count: chainReps});
    recordArm(`layer.int4.chain28.cap${capacities[0]}`, samples);
    gaps.push('chain28 reuses layer-0 weights in one session; distinct per-layer weights may differ in cache behaviour');
  }

  // -- real head graph -----------------------------------------------------
  const headSession = await ort.InferenceSession.create(graphBytes('head'), {
    executionProviders: ['wasm'], graphOptimizationLevel: 'basic',
    externalData: ['model.model.norm.weight', 'model.lm_head.weight.q4']
      .map(path => ({path, data: new Uint8Array(readFileSync(join(weightsDir, path)))})),
  });
  const headFeed = {hidden: new ort.Tensor('float16',
    new Uint16Array(layer[capacities[0]].keep.buffer,
      layer[capacities[0]].keep.byteOffset, 1536), [1, 1536])};
  const h1 = await headSession.run(headFeed);
  const h2 = await headSession.run(headFeed);
  gates.headRepeat = {
    pass: bitDiff(h1[headSession.outputNames[0]],
      h2[headSession.outputNames[0]]) === 0,
  };
  const logitsName = headSession.outputNames[0];
  disposeAll(h1); disposeAll(h2);
  recordArm('head.int4', await timeRuns(async () => {
    disposeAll(await headSession.run(headFeed));
  }));

  // -- synthetic projections at decode shapes ------------------------------
  for (const shape of LAYER_SHAPES) {
    const samples = await timeProjection(scratchDir, shape, 'int4');
    if (samples) recordArm(`proj.int4.${shape}`, samples);
    else gaps.push(`no synthetic int4 projection fixture for ${shape} in ${scratchDir}`);
  }
  for (const shape of ['gate', 'q', 'down', 'head']) {
    await pairedProjections(scratchDir, shape);
  }

  // -- JS-side arms ---------------------------------------------------------
  for (const capacity of capacities) {
    const inputs = createInt4Inputs(1, capacity);
    arms[`js.fillInt4Inputs.cap${capacity}.usPerCall`] = timeBatched(() => {
      fillInt4Inputs(inputs, layout, embeddings, [1000], 0, capacity - 1);
    });
    const kv = new Uint16Array(8 * capacity * 64);
    const dest = new Uint16Array(8 * capacity * 64);
    arms[`js.kvCopyPair.cap${capacity}.usPerCall`] = timeBatched(() => {
      dest.set(kv);
      dest.set(kv);
    }, 200);
  }
  const hiddenBits = new Uint16Array(1536);
  arms['js.tensorCreateDispose.usPerCall'] = timeBatched(() => {
    const t = new ort.Tensor('float16', hiddenBits, [1, 1536]);
    t.dispose();
  });
  const logitsF16 = new Float16Array(64256);
  const rand = mulberry32(7);
  for (let i = 0; i < logitsF16.length; i++) logitsF16[i] = rand() - 0.5;
  arms['js.argmaxLogits.usPerCall'] = timeBatched(() => argmax(logitsF16), 2000);

  // JS dequant matvec at the gate shape, on real packed layer-0 weights.
  {
    const buf = readFileSync(join(weightsDir,
      'model.model.layers.0.mlp.gate_proj.weight.q4'));
    const packed = splitPacked(buf, 5120, 1536);
    const x = Float32Array.from({length: 1536}, () => rand() * 2 - 1);
    const samples = [];
    matVecInt4(packed, x, 5120, 1536); // warm
    for (let i = 0; i < 3; i++) {
      const t = now();
      matVecInt4(packed, x, 5120, 1536);
      samples.push(now() - t);
    }
    recordArm('js.matVecInt4.gateReal', samples);
  }

  // -- derived --------------------------------------------------------------
  const perLayer = arms[`layer.int4.cap${capacities[0]}`].median;
  const head = arms['head.int4'].median;
  const projSum = LAYER_SHAPES.reduce(
    (sum, s) => sum + (arms[`proj.int4.${s}`]?.median ?? 0), 0);
  const derived = {
    estimatedDecodeMsCapFirst: 28 * perLayer + head,
    estimatedDecodeTokPerSec: 1000 / (28 * perLayer + head),
    projSumMs: projSum || null,
    layerMinusProjectionsMs: projSum ? perLayer - projSum : null,
    note: 'layer/head are single-session WASM CPU timings; chain28 is the same-session sequential check',
  };
  for (const [cap, entry] of Object.entries(layer)) {
    for (const t of Object.values(entry.feeds)) t.dispose();
    entry.session.release();
  }
  await headSession.release();

  // Determinism gates recorded during the timing runs (bit-exact
  // repeat) are enforced too: no full report on a failed gate.
  const failedLate = failedGates(gates);
  if (failedLate.length) {
    throw new Error(`correctness gate(s) failed: ${failedLate.join(', ')}; ` +
      'timings not reported');
  }

  const report = {
    meta: {
      host: hostname(), cpu: cpus()[0].model, cpuCount: cpus().length,
      node: process.version, ort: ort.env.versions, threads,
      capacities, reps, chainReps,
      weightsDir, fixtureDir, scratchDir,
      executionProvider: 'wasm (CPU)',
      startedAt: new Date().toISOString(),
      baseline: '03d03c1 perf/int4-batched-prefill',
    },
    gates, arms, derived, gaps,
  };
  if (outPath) {
    mkdirSync(dirname(outPath), {recursive: true});
    writeFileSync(outPath, JSON.stringify(report, null, 2) + '\n');
    note(`wrote ${outPath}`);
  }
  note(`estimated decode (28 layers + head, cap${capacities[0]}): ` +
    `${derived.estimatedDecodeMsCapFirst.toFixed(1)} ms/token ` +
    `(${derived.estimatedDecodeTokPerSec.toFixed(2)} tok/s)`);
  if (projSum) {
    note(`sum of synthetic projections: ${projSum.toFixed(2)} ms; ` +
      `layer minus projections: ${(perLayer - projSum).toFixed(2)} ms`);
  }
}

main().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
