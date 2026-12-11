// Identical to quantize.py: one FP16 scale per 32 values, low nibble first.
export function createPackJob(bytes) {
  const values = new Float16Array(bytes.buffer, bytes.byteOffset, bytes.byteLength / 2);
  if (values.length % 32) throw new Error('Invalid K2 projection size.');
  const result = new Uint8Array(values.length / 32 * 18);
  const scales = new Float16Array(result.buffer, values.length / 2);
  let offset = 0;
  return {
    result,
    step() {
      const limit = Math.min(values.length, offset + 1048576);
      for (let start = offset; start < limit; start += 32) {
        let max = 0;
        for (let j = start; j < start + 32; j++) max = Math.max(max, Math.abs(values[j]));
        const idx = start / 32;
        scales[idx] = Math.fround(max / 7);
        if (!scales[idx]) scales[idx] = 1;
        const scale = scales[idx];
        for (let j = start; j < start + 32; j += 2) {
          const low = Math.min(15, Math.max(0, Math.floor(Math.fround(Math.fround(values[j] / scale) + 0.5)) + 8));
          const high = Math.min(15, Math.max(0, Math.floor(Math.fround(Math.fround(values[j+1] / scale) + 0.5)) + 8));
          result[j / 2] = low | (high << 4);
        }
      }
      offset = limit;
      return offset < values.length;
    },
  };
}
