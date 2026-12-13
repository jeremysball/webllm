// Independent higher-precision reference for the layer-0 V-projection
// probe. Pure JS, no ORT. Unpacking mirrors onnx-export/quantize.py
// exactly (block 32, one fp16 scale per row-block, code-8, even column in
// the low nibble); accumulation is float64, strictly above the fp16/fp32
// graph arithmetic it checks. Tolerances here are frozen by
// COMPARISON-RULES.md before any probe result is observed.

export const BLOCK = 32;

export const TOLERANCES = Object.freeze({
  normed: Object.freeze({atol: 0.002, rtol: 0.01}),
  projection: Object.freeze({atol: 0.004, rtol: 0.01}),
});

export function halfToFloat(bits) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exp = (bits >> 10) & 0x1f;
  const frac = bits & 0x03ff;
  if (exp === 0x1f) return frac ? NaN : sign * Infinity;
  if (exp === 0) {
    if (!frac) return sign * 0;
    return sign * (frac / 1024) * 2 ** -14;
  }
  return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}

const _f16view = new Float16Array(1);
const _u16view = new Uint16Array(_f16view.buffer);
export function floatToHalfBits(value) {
  _f16view[0] = value;
  return _u16view[0];
}

export function halfBitsToF64(bits) {
  const out = new Float64Array(bits.length);
  for (let i = 0; i < bits.length; i++) out[i] = halfToFloat(bits[i]);
  return out;
}

function checkShape(rows, cols, block) {
  if (!Number.isInteger(rows) || rows <= 0 ||
      !Number.isInteger(cols) || cols <= 0 || cols % block !== 0) {
    throw new RangeError(`bad shape ${rows}x${cols} for block ${block}`);
  }
}

// Split a .q4-layout buffer (all code bytes, then all fp16 scales).
export function splitPacked(buf, rows, cols, block = BLOCK) {
  checkShape(rows, cols, block);
  const codesBytes = rows * cols / 2;
  const scalesCount = rows * cols / block;
  if (buf.length !== codesBytes + scalesCount * 2) {
    throw new RangeError(`packed buffer ${buf.length} bytes, expected ` +
      `${codesBytes + scalesCount * 2} for ${rows}x${cols}`);
  }
  const codes = new Uint8Array(buf.subarray(0, codesBytes));
  const scales = new Uint16Array(scalesCount);
  const view = new DataView(buf.buffer, buf.byteOffset + codesBytes,
    scalesCount * 2);
  for (let i = 0; i < scalesCount; i++) {
    scales[i] = view.getUint16(i * 2, true);
  }
  return {codes, scales};
}

// Dequantize to float64 row-major [rows, cols]: (code - 8) * scale.
export function unpackInt4F64(codes, scales, rows, cols, block = BLOCK) {
  checkShape(rows, cols, block);
  const blocks = cols / block;
  const out = new Float64Array(rows * cols);
  for (let r = 0; r < rows; r++) {
    for (let b = 0; b < blocks; b++) {
      const scale = halfToFloat(scales[r * blocks + b]);
      const base = r * cols + b * block;
      const codeBase = r * (cols / 2) + b * (block / 2);
      for (let j = 0; j < block / 2; j++) {
        const byte = codes[codeBase + j];
        out[base + 2 * j] = ((byte & 0xf) - 8) * scale;
        out[base + 2 * j + 1] = (((byte >> 4) & 0xf) - 8) * scale;
      }
    }
  }
  return out;
}

// y[m, n] = sum_k x[m, k] * w[n, k]; x row-major [rows, cols],
// w row-major [outRows, cols]. Float64 accumulation.
export function matMulF64(x, rows, w, outRows, cols) {
  if (x.length !== rows * cols || w.length !== outRows * cols) {
    throw new RangeError('matmul shape mismatch');
  }
  const out = new Float64Array(rows * outRows);
  for (let m = 0; m < rows; m++) {
    for (let n = 0; n < outRows; n++) {
      let sum = 0;
      const xBase = m * cols, wBase = n * cols;
      for (let k = 0; k < cols; k++) sum += x[xBase + k] * w[wBase + k];
      out[m * outRows + n] = sum;
    }
  }
  return out;
}

// Production RMSNorm in float64: x / sqrt(mean(x^2) + 1e-6) * weight.
export function rmsNormF64(x, rows, weight) {
  const cols = weight.length;
  if (x.length !== rows * cols) throw new RangeError('norm shape mismatch');
  const out = new Float64Array(x.length);
  for (let m = 0; m < rows; m++) {
    const base = m * cols;
    let mean = 0;
    for (let k = 0; k < cols; k++) mean += x[base + k] * x[base + k];
    mean /= cols;
    const denom = Math.sqrt(mean + 1e-6);
    for (let k = 0; k < cols; k++) {
      out[base + k] = x[base + k] / denom * weight[k];
    }
  }
  return out;
}

// Deterministic probe inputs: 32 rows x 1536 fp16 bits from the same LCG
// family as test/int4-parity-fixture.test.mjs (seed 987654321), values in
// (-0.8, 0.8). Identical in Node and Chrome because both use
// floatToHalfBits above.
export function seededHiddenBits(rows = 32, cols = 1536) {
  let seed = 987654321;
  const rand = () => {
    seed = (seed * 1103515245 + 12345) & 0x7fffffff;
    return seed / 0x7fffffff * 2 - 1;
  };
  const out = new Uint16Array(rows * cols);
  for (let i = 0; i < out.length; i++) out[i] = floatToHalfBits(rand() * 0.8);
  return out;
}

// Numerical acceptance vs a float64 reference: every element must satisfy
// |actual - ref| <= atol + rtol * |ref|. Returns diagnostics either way;
// maxRatio > 1 is a failure. Exact equality is reported separately by
// compareExactBits and never folded into this verdict.
export function compareToRef(actual, expected, tol) {
  if (actual.length !== expected.length) {
    throw new RangeError(`length mismatch ${actual.length} vs ${expected.length}`);
  }
  let maxAbs = 0, sum = 0, maxRatio = 0, firstMismatch = null;
  for (let i = 0; i < actual.length; i++) {
    const err = Math.abs(actual[i] - expected[i]);
    if (!Number.isFinite(err)) throw new Error(`nonfinite at ${i}`);
    sum += err;
    if (err > maxAbs) maxAbs = err;
    const ratio = err / (tol.atol + tol.rtol * Math.abs(expected[i]));
    if (ratio > maxRatio) maxRatio = ratio;
    if (ratio > 1 && !firstMismatch) {
      firstMismatch = {index: i, actual: actual[i], expected: expected[i], absErr: err};
    }
  }
  return {
    count: actual.length, maxAbs, mae: sum / actual.length,
    maxRatio, pass: maxRatio <= 1, firstMismatch,
  };
}

// Bit-exact comparison of two fp16 bit arrays (serial vs batched paths).
export function compareExactBits(a, b) {
  if (a.length !== b.length) {
    throw new RangeError(`length mismatch ${a.length} vs ${b.length}`);
  }
  let diff = 0, maxAbs = 0, sum = 0, firstMismatch = null;
  for (let i = 0; i < a.length; i++) {
    const av = halfToFloat(a[i]), bv = halfToFloat(b[i]);
    const err = Math.abs(av - bv);
    if (!Number.isFinite(err)) throw new Error(`nonfinite at ${i}`);
    sum += err;
    if (err > maxAbs) maxAbs = err;
    if (a[i] !== b[i]) {
      diff++;
      if (!firstMismatch) {
        firstMismatch = {index: i, a: av, b: bv, absErr: err};
      }
    }
  }
  return {
    count: a.length, diff, exact: diff === 0, maxAbs,
    mae: sum / a.length, firstMismatch,
  };
}

export function median(values) {
  const sorted = [...values].sort((x, y) => x - y);
  const mid = sorted.length >> 1;
  return sorted.length % 2 ? sorted[mid]
    : (sorted[mid - 1] + sorted[mid]) / 2;
}
