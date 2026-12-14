// Motion-trail processor for small RGBA camera frames (parent calls at
// up to 320x180 per frame). Pure and reusable: all buffers are allocated
// once at construction, `process` never allocates and never mutates its
// input, and the same output buffer is returned every call.
//
// Each pixel's luminance is compared with the previous frame. A change
// above `threshold` seeds a trail intensity; intensities decay by
// `decay` every frame and render as a spectral ramp on opaque black:
// faint motion glows violet, stronger motion cyan, and full contrast
// silver-blue. As a trail decays it cools back through cyan to violet.

const MAX_DIMENSION = 4096;
const MAX_PIXELS = 16777216;
// Trail intensities below this are snapped to exact black so decayed
// trails terminate instead of leaving float dust.
const SNAP = 0.002;

function clampControl(value, fallback, min, max) {
  if (typeof value !== 'number' || Number.isNaN(value)) return fallback;
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

// Spectral ramp: violet (faint) -> cyan (mid) -> pale cyan -> silver (full).
function writeTrail(out, o, t) {
  if (t <= 0) {
    out[o] = 0; out[o + 1] = 0; out[o + 2] = 0;
  } else if (t < 0.2) {
    const k = t / 0.2;
    out[o] = 58 * k; out[o + 1] = 32 * k; out[o + 2] = 128 * k;
  } else if (t < 0.5) {
    const k = (t - 0.2) / 0.3;
    out[o] = 58 - 40 * k; out[o + 1] = 32 + 116 * k; out[o + 2] = 128 + 62 * k;
  } else if (t < 0.75) {
    const k = (t - 0.5) / 0.25;
    out[o] = 18 + 92 * k; out[o + 1] = 148 + 62 * k; out[o + 2] = 190 + 35 * k;
  } else {
    const k = (t - 0.75) / 0.25;
    out[o] = 110 + 125 * k; out[o + 1] = 210 + 32 * k; out[o + 2] = 225 + 30 * k;
  }
  out[o + 3] = 255;
}

export function createMotionTrails(width, height) {
  if (
    !Number.isInteger(width) || !Number.isInteger(height) ||
    width < 1 || height < 1 || width > MAX_DIMENSION || height > MAX_DIMENSION ||
    width * height > MAX_PIXELS
  ) {
    throw new RangeError('createMotionTrails: width and height must be positive integers');
  }
  const pixels = width * height;
  const expectedLength = pixels * 4;
  const prevLum = new Uint8Array(pixels);
  const trail = new Float32Array(pixels);
  const out = new Uint8ClampedArray(expectedLength);
  for (let i = 3; i < expectedLength; i += 4) out[i] = 255;
  let hasPrev = false;

  function clearOutput() {
    for (let o = 0; o < expectedLength; o += 4) {
      out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 255;
    }
  }

  // rgba: RGBA bytes of length width*height*4 (any array-like; never mutated).
  // options: {threshold=24 (0..255), decay=0.92 (0..1)}; out-of-range
  // values are clamped, non-numeric values fall back to the defaults.
  // Returns the reusable output buffer (opaque black background).
  function process(rgba, options) {
    if (!rgba || rgba.length !== expectedLength) {
      throw new RangeError(`createMotionTrails: expected RGBA frame of ${expectedLength} bytes`);
    }
    const threshold = options ? clampControl(options.threshold, 24, 0, 255) : 24;
    const decay = options ? clampControl(options.decay, 0.92, 0, 1) : 0.92;

    if (!hasPrev) {
      // First frame (or first after reset): baseline only, no motion.
      // Invariant: trail is all zero whenever hasPrev is false.
      for (let p = 0, o = 0; p < pixels; p++, o += 4) {
        prevLum[p] = ((2126 * rgba[o] + 7152 * rgba[o + 1] + 722 * rgba[o + 2] + 5000) / 10000) | 0;
        out[o] = 0; out[o + 1] = 0; out[o + 2] = 0; out[o + 3] = 255;
      }
      hasPrev = true;
      return out;
    }

    const denom = 255 - threshold;
    for (let p = 0, o = 0; p < pixels; p++, o += 4) {
      const lum = ((2126 * rgba[o] + 7152 * rgba[o + 1] + 722 * rgba[o + 2] + 5000) / 10000) | 0;
      const diff = lum > prevLum[p] ? lum - prevLum[p] : prevLum[p] - lum;
      prevLum[p] = lum;

      let t = trail[p] * decay;
      if (diff > threshold) {
        // Above-threshold change: lift small excesses with a sqrt curve
        // so modest motion stays visible; full contrast reaches 1.
        const motion = Math.sqrt((diff - threshold) / denom);
        if (motion > t) t = motion;
      }
      if (t < SNAP) t = 0;
      trail[p] = t;
      writeTrail(out, o, t);
    }
    return out;
  }

  function reset() {
    prevLum.fill(0);
    trail.fill(0);
    hasPrev = false;
    clearOutput();
  }

  return {process, reset};
}
