// Serial-vs-batched INT4 layer-0 V-projection fixture (bisect stages
// S1/S2). Builds synthetic rows=1/rows=32 graphs mirroring the production
// RMSNorm + V projection + KV cut/concat ops (plain MatMul, seeded
// weights) via tools/int4-parity-fixture/build.py, then drives ORT WASM
// CPU serially (32 chained 1-row runs) vs batched (one 32-row run).
// Expected on CPU: bit-exact rows and KV suffix. A failure here indicts
// graph/feed logic locally; CPU-green plus Windows-WebNN-red at the same
// stage points at device kernel numerics. Skips when python `onnx` is
// unavailable (PARITY_PYTHON overrides the interpreter choice).
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {mkdtemp, readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';

const HIDDEN = 1536, KV = 512, HEADS = 8, CH = 64, CAP = 128, ROWS = 32;
const root = new URL('..', import.meta.url).pathname;

function toHalf(f) {
  const buf = new DataView(new ArrayBuffer(4));
  buf.setFloat32(0, f);
  const x = buf.getUint32(0);
  const sign = (x >> 16) & 0x8000;
  let exp = ((x >> 23) & 0xff) - 112;
  let frac = x & 0x7fffff;
  if (exp >= 31) return sign | 0x7c00;
  if (exp <= 0) {
    if (exp < -10) return sign;
    frac |= 0x800000;
    const shift = 14 - exp;
    let half = frac >> shift;
    if ((frac >> (shift - 1)) & 1) half++;
    return sign | half;
  }
  let half = sign | (exp << 10) | (frac >> 13);
  if (frac & 0x1000) half++;
  return half;
}

function bits(tensor) {
  const data = tensor.data;
  if (data instanceof Uint16Array) return data;
  return new Uint16Array(data.buffer, data.byteOffset, data.length);
}

test('INT4 V-projection fixture: serial and batched rows are bit-exact on CPU',
  async t => {
    const python = process.env.PARITY_PYTHON ?? 'python3';
    const probe = spawnSync(python, ['-c', 'import onnx']);
    if (probe.status !== 0) {
      t.skip('python onnx unavailable; install it or set PARITY_PYTHON');
      return;
    }
    const dir = await mkdtemp(join(tmpdir(), 'int4-parity-'));
    const build = spawnSync(python,
      [join(root, 'tools/int4-parity-fixture/build.py'), dir],
      {encoding: 'utf8'});
    assert.equal(build.status, 0, build.stderr);
    const ortModule = await import('onnxruntime-web');
    const ort = ortModule.default ?? ortModule;
    let seed = 987654321;
    const rand = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return seed / 0x7fffffff * 2 - 1;
    };
    const hiddenAll = new Uint16Array(ROWS * HIDDEN);
    for (let i = 0; i < hiddenAll.length; i++) {
      hiddenAll[i] = toHalf(rand() * 0.8);
    }
    const tensor = (dims, data) =>
      new ort.Tensor('float16', new Uint16Array(data), dims);
    const diffCount = (a, b) => {
      assert.equal(a.length, b.length);
      let diff = 0;
      for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) diff++;
      return diff;
    };
    for (const variant of ['raw', 'norm']) {
      const serial = await ort.InferenceSession.create(
        await readFile(join(dir, `rows1_${variant}.onnx`)),
        {executionProviders: ['wasm']});
      const batched = await ort.InferenceSession.create(
        await readFile(join(dir, `rows32_${variant}.onnx`)),
        {executionProviders: ['wasm']});
      try {
        const zeroPast = new Uint16Array(HEADS * CAP * CH);
        const sNormed = new Uint16Array(ROWS * HIDDEN);
        const sV = new Uint16Array(ROWS * KV);
        let past = zeroPast;
        for (let r = 0; r < ROWS; r++) {
          const out = await serial.run({
            hidden: tensor([1, HIDDEN],
              hiddenAll.subarray(r * HIDDEN, (r + 1) * HIDDEN)),
            past_value: tensor([HEADS, CAP, CH], past),
          });
          sNormed.set(bits(out.normed), r * HIDDEN);
          sV.set(bits(out.v_pre), r * KV);
          past = new Uint16Array(bits(out.present_value));
        }
        const bout = await batched.run({
          hidden: tensor([ROWS, HIDDEN], hiddenAll),
          past_value: tensor([HEADS, CAP, CH], zeroPast),
        });
        assert.equal(diffCount(sNormed, bits(bout.normed)), 0,
          `${variant}: normed rows diverge`);
        assert.equal(diffCount(sV, bits(bout.v_pre)), 0,
          `${variant}: v_pre rows diverge`);
        const bPresent = bits(bout.present_value);
        const stride = CAP * CH;
        for (let h = 0; h < HEADS; h++) {
          const prefix = bPresent.subarray(h * stride, h * stride + (CAP - ROWS) * CH);
          assert.ok(prefix.every(v => v === 0),
            `${variant}: present prefix not zero`);
          const sSuffix = past.subarray(
            h * stride + (CAP - ROWS) * CH, (h + 1) * stride);
          const bSuffix = bPresent.subarray(
            h * stride + (CAP - ROWS) * CH, (h + 1) * stride);
          assert.equal(diffCount(sSuffix, bSuffix), 0,
            `${variant}: present suffix diverges`);
        }
      } finally {
        await serial.release();
        await batched.release();
      }
    }
  });
