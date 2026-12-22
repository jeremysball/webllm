// Builder + real-INT4 matrix test for the layer-0 V-projection probe.
// Builds all graphs (seeded FP16 preserved from 6bb4171, FP16-from-
// dequantized real weights, real production MatMulNBits, corrupted
// control) with the venv python, verifies the packed file against the
// export layout hash, cross-checks the independent JS unpack against
// the Python unpack, then runs the serial-vs-batched matrix on Linux
// ORT-WASM CPU. Explicitly non-skipping: fails if no onnx python exists.
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {buildRefs, firstDivergent, runArm} from '../tools/vprobe/matrix.mjs';
import {TOLERANCES, compareToRef, halfBitsToF64} from '../tools/vprobe/reference.mjs';

const root = new URL('..', import.meta.url).pathname;

function findPython() {
  const candidates = [process.env.PARITY_PYTHON,
    'python3'].filter(Boolean);
  for (const c of candidates) {
    const probe = spawnSync(c, ['-c', 'import onnx']);
    if (probe.status === 0) return c;
  }
  throw new Error('no python with onnx found; set PARITY_PYTHON ' +
    '(tried ' + candidates.join(', ') + ')');
}

test('vprobe builder verifies packed export and JS unpack matches Python',
  async () => {
    const python = findPython();
    const dir = await mkdtemp(join(tmpdir(), 'vprobe-build-'));
    const build = spawnSync(python,
      [join(root, 'tools/vprobe/build_graphs.py'), '--out', dir],
      {encoding: 'utf8'});
    assert.equal(build.status, 0, build.stderr);
    const manifest = JSON.parse(await readFile(join(dir, 'manifest.json'), 'utf8'));
    const packed = await readFile(join(dir, 'packed_v.q4'));
    assert.equal(createHash('sha256').update(packed).digest('hex'),
      manifest.layoutHash, 'packed file must match layout.json hash');
    assert.equal(manifest.graphs['int4_rows1_norm.onnx'].kind, 'int4');
    for (const name of Object.keys(manifest.graphs)) {
      const bytes = await readFile(join(dir, name));
      assert.equal(createHash('sha256').update(bytes).digest('hex'),
        manifest.graphs[name].sha256, `${name} hash`);
    }
    const load = async n => new Uint8Array(await readFile(join(dir, n)));
    const refs = buildRefs({
      packedV: await load('packed_v.q4'),
      seededV: await load('seeded_v_weight.fp16.bin'),
      seededNorm: await load('seeded_norm.fp16.bin'),
      prodNorm: await load('norm_prod.fp16.bin'),
    });
    const deqHalf = await load('dequant_v.fp16.bin');
    const pyF64 = halfBitsToF64(new Uint16Array(
      deqHalf.buffer, deqHalf.byteOffset, deqHalf.byteLength / 2));
    const cross = compareToRef(refs.dequantF64, pyF64, TOLERANCES.projection);
    assert.equal(cross.pass, true,
      `JS/Python unpack diverge: maxAbs=${cross.maxAbs}`);
    assert.ok(cross.maxAbs <= 0.008, `unpack maxAbs ${cross.maxAbs}`);
  });

test('vprobe matrix on Linux WASM: real arms pass, corrupted control fails',
  async () => {
    const python = findPython();
    const dir = await mkdtemp(join(tmpdir(), 'vprobe-matrix-'));
    const build = spawnSync(python,
      [join(root, 'tools/vprobe/build_graphs.py'), '--out', dir],
      {encoding: 'utf8'});
    assert.equal(build.status, 0, build.stderr);
    const ortModule = await import('onnxruntime-web');
    const ort = ortModule.default ?? ortModule;
    ort.env.wasm.numThreads = 4;
    const load = async n => new Uint8Array(await readFile(join(dir, n)));
    const refs = buildRefs({
      packedV: await load('packed_v.q4'),
      seededV: await load('seeded_v_weight.fp16.bin'),
      seededNorm: await load('seeded_norm.fp16.bin'),
      prodNorm: await load('norm_prod.fp16.bin'),
    });
    const hooks = {
      loadGraph: load,
      createSession: bytes => ort.InferenceSession.create(bytes, {
        executionProviders: ['wasm'], graphOptimizationLevel: 'basic',
      }),
      tensor: (dims, bits) =>
        new ort.Tensor('float16', new Uint16Array(bits), dims),
    };
    for (const kind of ['seeded', 'fp16deq', 'int4']) {
      for (const variant of ['raw', 'norm']) {
        const records = await runArm(hooks, refs, {
          backend: 'linux-wasm', kind, variant, repeat: 1,
        });
        assert.equal(firstDivergent(records, 'serial'), null,
          `${kind}/${variant} serial diverges: ` +
          JSON.stringify(records.map(r => [r.tap, r.serialVsRef.maxAbs])));
        assert.equal(firstDivergent(records, 'batch'), null,
          `${kind}/${variant} batch diverges`);
        assert.ok(records.every(r => r.serialVsBatch.pass),
          `${kind}/${variant} serial-vs-batch numeric fail`);
      }
    }
    for (const variant of ['raw', 'norm']) {
      const records = await runArm(hooks, refs, {
        backend: 'linux-wasm', kind: 'int4corrupt', variant, repeat: 1,
      });
      const vpre = records.find(r => r.tap === 'v_pre');
      assert.equal(vpre.batchVsRef.pass, false,
        `corrupted/${variant} must fail vs reference`);
      assert.ok(vpre.batchVsRef.maxAbs > 0.05,
        `corrupted/${variant} maxAbs ${vpre.batchVsRef.maxAbs} too small`);
    }
    assert.ok(existsSync(join(dir, 'seeded_rows32_norm.onnx')));
  });
