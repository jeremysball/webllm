// Pure-JS INT4 reference for matched CPU decode profiling.
//
// Packing mirrors onnx-export/quantize.py exactly: block size 32, one fp16
// scale per row-block (max|v| / 7, zero blocks use scale 1), codes offset by
// 8 and clipped to [0, 15], even columns in the low nibble and odd columns
// in the high nibble. A packed file is all code bytes (row-major) followed
// by all fp16 scales (row-major over rows x blocks).
//
// This module is the correctness oracle for the profiling harness: ORT
// MatMulNBits output on the CPU EP must match matVecInt4 within the
// preregistered atol/rtol (with an exact argmax) before timings are trusted.

export const BLOCK = 32;

export function halfToFloat(bits) {
  const sign = bits & 0x8000 ? -1 : 1;
  const exp = (bits >> 10) & 0x1f;
  const frac = bits & 0x03ff;
  if (exp === 0x1f) return frac ? NaN : sign * Infinity;
  if (exp === 0) {
    if (!frac) return sign * 0;
    return sign * (frac / 1024) * 2 ** -14; // subnormal
  }
  return sign * (1 + frac / 1024) * 2 ** (exp - 15);
}

export function floatToHalfBits(value) {
  const view = new Float16Array(1);
  view[0] = value;
  return new Uint16Array(view.buffer)[0];
}

function checkShape(rows, cols, block) {
  if (!Number.isInteger(rows) || rows <= 0 ||
      !Number.isInteger(cols) || cols <= 0 || cols % block !== 0) {
    throw new RangeError(`bad shape ${rows}x${cols} for block ${block}`);
  }
}

// values: row-major [rows, cols]. Returns {codes, scales} in .q4 file layout.
export function packInt4(values, rows, cols, block = BLOCK) {
  checkShape(rows, cols, block);
  if (values.length !== rows * cols) {
    throw new RangeError('values length does not match shape');
  }
  const blocks = cols / block;
  const codes = new Uint8Array(rows * cols / 2);
  const scales = new Uint16Array(rows * blocks);
  for (let r = 0; r < rows; r++) {
    for (let b = 0; b < blocks; b++) {
      const base = r * cols + b * block;
      let max = 0;
      for (let c = 0; c < block; c++) {
        const a = Math.abs(values[base + c]);
        if (a > max) max = a;
      }
      let scaleBits = floatToHalfBits(max / 7);
      if (halfToFloat(scaleBits) === 0) scaleBits = floatToHalfBits(1);
      const scale = halfToFloat(scaleBits);
      scales[r * blocks + b] = scaleBits;
      const codeBase = r * (cols / 2) + b * (block / 2);
      for (let j = 0; j < block / 2; j++) {
        const lo = Math.min(15, Math.max(0,
          Math.floor(values[base + 2 * j] / scale + 0.5) + 8));
        const hi = Math.min(15, Math.max(0,
          Math.floor(values[base + 2 * j + 1] / scale + 0.5) + 8));
        codes[codeBase + j] = lo | (hi << 4);
      }
    }
  }
  return {codes, scales};
}

// Split a .q4-layout buffer (codes, then fp16 scales) into typed views.
// Scales count is rows * (cols / block): one per row-block.
export function splitPacked(buf, rows, cols, block = BLOCK) {
  checkShape(rows, cols, block);
  const codesBytes = rows * cols / 2;
  const scalesCount = rows * cols / block;
  if (buf.length !== codesBytes + scalesCount * 2) {
    throw new RangeError(`packed buffer ${buf.length} bytes, expected ` +
      `${codesBytes + scalesCount * 2} for ${rows}x${cols}`);
  }
  const codes = new Uint8Array(buf.subarray(0, codesBytes));
  const scaleBytes = buf.subarray(codesBytes);
  const scales = new Uint16Array(scaleBytes.buffer,
    scaleBytes.byteOffset, scalesCount);
  return {codes, scales: new Uint16Array(scales)};
}

export function unpackInt4(codes, scales, rows, cols, block = BLOCK) {
  checkShape(rows, cols, block);
  const blocks = cols / block;
  const out = new Float32Array(rows * cols);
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

// On-the-fly unpack + dot product, one row of x at a time (decode is M=1).
// packed: {codes, scales} as from packInt4 or a .q4 file slice.
export function matVecInt4(packed, x, rows, cols, block = BLOCK) {
  checkShape(rows, cols, block);
  if (x.length !== cols) throw new RangeError('x length does not match cols');
  const {codes, scales} = packed;
  const blocks = cols / block;
  const out = new Float32Array(rows);
  for (let r = 0; r < rows; r++) {
    let sum = 0;
    const codeRow = r * (cols / 2);
    for (let b = 0; b < blocks; b++) {
      const scale = halfToFloat(scales[r * blocks + b]);
      const base = b * block;
      const codeBase = codeRow + b * (block / 2);
      for (let j = 0; j < block / 2; j++) {
        const byte = codes[codeBase + j];
        sum += ((byte & 0xf) - 8) * scale * x[base + 2 * j] +
          (((byte >> 4) & 0xf) - 8) * scale * x[base + 2 * j + 1];
      }
    }
    out[r] = sum;
  }
  return out;
}

// weights: fp16 bit patterns, row-major [rows, cols].
export function matVecF16(weights, x, rows, cols) {
  if (x.length !== cols) throw new RangeError('x length does not match cols');
  const out = new Float32Array(rows);
  for (let r = 0; r < rows; r++) {
    let sum = 0;
    const base = r * cols;
    for (let c = 0; c < cols; c++) {
      sum += halfToFloat(weights[base + c]) * x[c];
    }
    out[r] = sum;
  }
  return out;
}

// First maximum, matching the production scan in public/onnx.js generate().
export function argmax(values) {
  let best = 0;
  for (let i = 1; i < values.length; i++) {
    if (values[i] > values[best]) best = i;
  }
  return best;
}

export function summarize(samples) {
  if (!samples.length) throw new RangeError('no samples');
  const sorted = [...samples].sort((a, b) => a - b);
  const n = sorted.length;
  const median = n % 2
    ? sorted[(n - 1) / 2]
    : (sorted[n / 2 - 1] + sorted[n / 2]) / 2;
  const p95 = sorted[Math.min(n - 1, Math.ceil(0.95 * n) - 1)];
  const mean = sorted.reduce((a, b) => a + b, 0) / n;
  return {n, median, p95, mean, min: sorted[0], max: sorted[n - 1]};
}

// Deterministic PRNG for synthetic fixtures (no Math.random in evidence).
export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// Names of gates that failed. Gate values are either a bare boolean
// (gateSynthetic's return) or a {pass, ...diagnostics} object; a gate
// that was never recorded (e.g. an ungenerated real gate, noted as a
// gap instead) is not a failure.
export function failedGates(gates) {
  return Object.entries(gates ?? {})
    .filter(([, value]) => value === false ||
      (value !== null && typeof value === 'object' && value.pass === false))
    .map(([name]) => name);
}

// Preregistered-style gate: every element within atol + rtol*|expected|,
// and the argmax identical. Returns diagnostics either way.
export function compareOutputs(actual, expected, {atol = 0.05, rtol = 0.01} = {}) {
  if (actual.length !== expected.length) {
    throw new RangeError('output lengths differ');
  }
  let maxAbs = 0, worst = -1, within = true;
  for (let i = 0; i < actual.length; i++) {
    const d = Math.abs(actual[i] - expected[i]);
    if (d > maxAbs) { maxAbs = d; worst = i; }
    if (d > atol + rtol * Math.abs(expected[i])) within = false;
  }
  const topMatch = argmax(actual) === argmax(expected);
  return {pass: within && topMatch, within, topMatch, maxAbs, worst};
}
