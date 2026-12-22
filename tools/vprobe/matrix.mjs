// Shared serial-vs-batched V-projection matrix runner. Used unchanged by
// the Linux Node control (tools/vprobe/probe-node.mjs) and the Windows
// Chrome page (tools/vprobe/probe.mjs, bundled), so every backend runs
// identical inputs, session shapes and comparisons; only session
// creation (EP/context) is injected.
//
// Per arm (kind x variant): 32 chained one-row runs (serial) vs one
// 32-row run (batched), taps normed/v_pre/v_new/present_value compared
// (a) bit-exactly serial-vs-batched, (b) numerically serial-vs-batched
// (batched as reference), and (c) each path vs the independent float64
// reference, under the frozen tolerances in reference.mjs. Records are
// plain JSON-serializable objects; the caller decides how to emit them.
import {
  TOLERANCES, compareExactBits, compareToRef, halfBitsToF64, halfToFloat,
  matMulF64, rmsNormF64, seededHiddenBits, splitPacked, unpackInt4F64,
} from './reference.mjs';

export const HIDDEN = 1536, KV_DIM = 512, HEADS = 8, CHANNELS = 64;
export const CAPACITY = 128, ROWS = 32;
export const TAP_ORDER = ['normed', 'v_pre', 'v_new', 'present_value'];
const TOL_FOR = tap => tap === 'normed'
  ? TOLERANCES.normed : TOLERANCES.projection;

function bitsOf(tensor) {
  const data = tensor.data;
  if (data instanceof Uint16Array) return new Uint16Array(data);
  if (data instanceof Float16Array) {
    return new Uint16Array(data.buffer, data.byteOffset, data.length).slice();
  }
  if (ArrayBuffer.isView(data)) {
    return new Uint16Array(data.buffer.slice(
      data.byteOffset, data.byteOffset + data.byteLength));
  }
  throw new Error('unsupported tensor data ' + typeof data);
}

// refs: {weightsF64: {seeded, dequant}, normsF64: {seeded, prod}}
// hooks: {loadGraph(name)->bytes, createSession(bytes)->session,
//         tensor(dims, bits), disposeTensor?}
export async function runArm(hooks, refs, {backend, kind, variant, repeat}) {
  const graphName = rows => `${kind}_rows${rows}_${variant}.onnx`;
  const serial = await hooks.createSession(await hooks.loadGraph(graphName(1)));
  const batched = await hooks.createSession(await hooks.loadGraph(graphName(ROWS)));
  const hiddenBits = seededHiddenBits(ROWS, HIDDEN);
  try {
    // Serial: 32 chained one-row runs.
    const sNormed = new Uint16Array(ROWS * HIDDEN);
    const sVpre = new Uint16Array(ROWS * KV_DIM);
    const sVnew = new Uint16Array(HEADS * ROWS * CHANNELS);
    let past = new Uint16Array(HEADS * CAPACITY * CHANNELS);
    for (let r = 0; r < ROWS; r++) {
      const out = await serial.run({
        hidden: hooks.tensor([1, HIDDEN],
          hiddenBits.subarray(r * HIDDEN, (r + 1) * HIDDEN)),
        past_value: hooks.tensor([HEADS, CAPACITY, CHANNELS], past),
      });
      sNormed.set(bitsOf(out.normed), r * HIDDEN);
      sVpre.set(bitsOf(out.v_pre), r * KV_DIM);
      const vn = bitsOf(out.v_new); // [8,1,64]
      for (let h = 0; h < HEADS; h++) {
        sVnew.set(vn.subarray(h * CHANNELS, (h + 1) * CHANNELS),
          (h * ROWS + r) * CHANNELS);
      }
      past = bitsOf(out.present_value);
    }
    const bout = await batched.run({
      hidden: hooks.tensor([ROWS, HIDDEN], hiddenBits),
      past_value: hooks.tensor([HEADS, CAPACITY, CHANNELS],
        new Uint16Array(HEADS * CAPACITY * CHANNELS)),
    });
    const batchTaps = {
      normed: bitsOf(bout.normed), v_pre: bitsOf(bout.v_pre),
      v_new: bitsOf(bout.v_new), present_value: bitsOf(bout.present_value),
    };
    const serialTaps = {
      normed: sNormed, v_pre: sVpre, v_new: sVnew, present_value: past,
    };

    // Independent float64 reference (end-to-end from exact inputs).
    const xF64 = halfBitsToF64(hiddenBits);
    const normW = kind === 'seeded' ? refs.normsF64.seeded : refs.normsF64.prod;
    const normRef = variant === 'norm'
      ? rmsNormF64(xF64, ROWS, normW) : xF64;
    const wF64 = kind === 'seeded' ? refs.weightsF64.seeded : refs.weightsF64.dequant;
    const vRef = matMulF64(normRef, ROWS, wF64, KV_DIM, HIDDEN);
    const vNewRef = new Float64Array(HEADS * ROWS * CHANNELS);
    for (let r = 0; r < ROWS; r++) {
      for (let h = 0; h < HEADS; h++) {
        for (let c = 0; c < CHANNELS; c++) {
          vNewRef[(h * ROWS + r) * CHANNELS + c] =
            vRef[r * KV_DIM + h * CHANNELS + c];
        }
      }
    }
    const presentRef = new Float64Array(HEADS * CAPACITY * CHANNELS);
    for (let h = 0; h < HEADS; h++) {
      presentRef.set(vNewRef.subarray(h * ROWS * CHANNELS,
        (h + 1) * ROWS * CHANNELS),
        h * CAPACITY * CHANNELS + (CAPACITY - ROWS) * CHANNELS);
    }
    const refTaps = {
      normed: normRef, v_pre: vRef, v_new: vNewRef,
      present_value: presentRef,
    };

    const arm = {backend, kind, variant, repeat};
    const records = [];
    for (const tap of TAP_ORDER) {
      const sBits = serialTaps[tap], bBits = batchTaps[tap];
      const sF = halfBitsToF64(sBits), bF = halfBitsToF64(bBits);
      const tol = TOL_FOR(tap);
      const rec = {
        ...arm, tap,
        exact: compareExactBits(sBits, bBits),
        serialVsBatch: compareToRef(sF, bF, tol),
        serialVsRef: compareToRef(sF, refTaps[tap], tol),
        batchVsRef: compareToRef(bF, refTaps[tap], tol),
      };
      records.push(rec);
    }
    return records;
  } finally {
    await serial.release();
    await batched.release();
  }
}

// First divergent stage per path: first tap (graph order) failing
// numerical acceptance vs the reference; null if all pass.
export function firstDivergent(records, path) {
  const key = path === 'serial' ? 'serialVsRef' : 'batchVsRef';
  for (const tap of TAP_ORDER) {
    const rec = records.find(r => r.tap === tap);
    if (rec && !rec[key].pass) return tap;
  }
  return null;
}

// Build reference weights from staged aux assets (raw bytes).
export function buildRefs(assets) {
  const {codes, scales} = splitPacked(assets.packedV, KV_DIM, HIDDEN);
  const dequant = unpackInt4F64(codes, scales, KV_DIM, HIDDEN);
  const seededBits = new Uint16Array(assets.seededV.buffer,
    assets.seededV.byteOffset, assets.seededV.byteLength / 2);
  // seeded_v_weight is [K, N] row-major; reference wants [N, K].
  const seededW = new Float64Array(KV_DIM * HIDDEN);
  for (let n = 0; n < KV_DIM; n++) {
    for (let k = 0; k < HIDDEN; k++) {
      seededW[n * HIDDEN + k] = halfToFloat(seededBits[k * KV_DIM + n]);
    }
  }
  const fromHalf = buf => halfBitsToF64(new Uint16Array(
    buf.buffer, buf.byteOffset, buf.byteLength / 2));
  return {
    weightsF64: {seeded: seededW, dequant},
    normsF64: {seeded: fromHalf(assets.seededNorm), prod: fromHalf(assets.prodNorm)},
    dequantF64: dequant,
  };
}

export function seededWeightsBitsMatrix(assets) { // for cross-checks
  return new Uint16Array(assets.dequantHalf.buffer,
    assets.dequantHalf.byteOffset, assets.dequantHalf.byteLength / 2);
}
