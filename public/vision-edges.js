// Luminance Sobel edge sketch over RGBA frames.
//
// createEdgeSketch(width, height) allocates its luminance and output
// buffers once. process(rgba, {threshold = 80}) reuses both buffers on
// every frame, never mutates the input, and returns the same output
// Uint8ClampedArray (width * height * 4 bytes). Edge pixels whose Sobel
// magnitude (|gx| + |gy|, at most 1020 for a single-axis step) exceeds
// the threshold are silver with a subtle cyan tint; everything else,
// including the one-pixel border, is opaque black. reset() clears the
// output back to opaque black.

const EDGE_R = 174;
const EDGE_G = 207;
const EDGE_B = 214;

export function createEdgeSketch(width, height) {
  if (!Number.isInteger(width) || !Number.isInteger(height) ||
      width <= 0 || height <= 0 || !Number.isSafeInteger(width * height * 4)) {
    throw new RangeError(`invalid frame dimensions ${width}x${height}`);
  }

  const pixelCount = width * height;
  const frameBytes = pixelCount * 4;
  const luminance = new Uint8Array(pixelCount);
  const output = new Uint8ClampedArray(frameBytes);

  function clearOutput() {
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      output[o] = 0;
      output[o + 1] = 0;
      output[o + 2] = 0;
      output[o + 3] = 255;
    }
  }

  clearOutput();

  function process(rgba, { threshold = 80 } = {}) {
    if (!rgba || rgba.length !== frameBytes) {
      throw new RangeError(`expected ${frameBytes} frame bytes, got ${rgba?.length}`);
    }
    const limit = Number.isFinite(threshold)
      ? Math.min(1020, Math.max(0, threshold))
      : 80;

    // Rec. 601 luma scaled by 256, so a grey pixel maps to itself.
    for (let i = 0; i < pixelCount; i++) {
      const o = i * 4;
      luminance[i] = (77 * rgba[o] + 150 * rgba[o + 1] + 29 * rgba[o + 2]) >> 8;
    }

    clearOutput();

    for (let y = 1; y < height - 1; y++) {
      const row = y * width;
      for (let x = 1; x < width - 1; x++) {
        const i = row + x;
        const tl = luminance[i - width - 1];
        const tm = luminance[i - width];
        const tr = luminance[i - width + 1];
        const ml = luminance[i - 1];
        const mr = luminance[i + 1];
        const bl = luminance[i + width - 1];
        const bm = luminance[i + width];
        const br = luminance[i + width + 1];
        const gx = tr + 2 * mr + br - tl - 2 * ml - bl;
        const gy = bl + 2 * bm + br - tl - 2 * tm - tr;
        const magnitude = (gx < 0 ? -gx : gx) + (gy < 0 ? -gy : gy);
        if (magnitude > limit) {
          const o = i * 4;
          output[o] = EDGE_R;
          output[o + 1] = EDGE_G;
          output[o + 2] = EDGE_B;
          output[o + 3] = 255;
        }
      }
    }

    return output;
  }

  function reset() {
    clearOutput();
  }

  return { process, reset };
}
