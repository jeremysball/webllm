/// <reference lib="es2025.float16" />

const hiddenSize = 1536;
const channels = 64;
const groupSize = 4;
const half = channels / 2;

interface Rotation {
  readonly rope: readonly number[];
  readonly factor: number;
}

interface Inputs {
  readonly rows: number;
  readonly capacity: number;
  readonly mask: Float16Array;
  readonly cos: Float16Array;
  readonly sin: Float16Array;
  readonly hidden: Uint16Array;
}

export function createInt4Inputs(rows: number, capacity: number): Inputs {
  const queries = rows === 1 ? 1 : rows * groupSize;
  return {
    rows, capacity,
    mask: new Float16Array(queries * capacity),
    cos: new Float16Array(rows * channels),
    sin: new Float16Array(rows * channels),
    hidden: new Uint16Array(rows * hiddenSize),
  };
}

// The KV cache is right aligned. Pad only the first chunk on the left,
// so its last row is always real and every following chunk is full.
export function fillInt4Inputs(
  inputs: Inputs, layout: Rotation, embeddings: Uint16Array,
  ids: readonly number[], offset: number, position: number,
): number {
  const {rows, capacity, mask, cos, sin, hidden} = inputs;
  const count = (ids.length - offset) % rows || rows;
  const padding = rows - count;
  const first = capacity - position - count;
  if (first < 0 || (padding && position)) {
    throw new RangeError('Invalid INT4 cache position.');
  }
  const groups = rows === 1 ? 1 : groupSize;
  mask.fill(-65504);
  hidden.fill(0, 0, padding * hiddenSize);
  for (let row = 0; row < rows; row++) {
    const index = row - padding;
    if (index >= 0) {
      const id = ids[offset + index];
      if (id === undefined || !Number.isInteger(id) || id < 0 ||
          (id + 1) * hiddenSize > embeddings.length) {
        throw new RangeError('Invalid INT4 token.');
      }
      const start = id * hiddenSize;
      hidden.set(embeddings.subarray(start, start + hiddenSize),
        row * hiddenSize);
    }
    // Give a padding query only itself to keep its softmax well defined.
    const end = capacity - rows + row;
    for (let group = 0; group < groups; group++) {
      const base = (row * groups + group) * capacity;
      mask.fill(0, base + (index < 0 ? end : first), base + end + 1);
    }
    const pos = position + Math.max(0, index);
    for (let j = 0; j < half; j++) {
      const channel = row * channels + j;
      const frequency = layout.rope[j];
      if (frequency === undefined) throw new Error('Missing INT4 frequency.');
      const angle = Math.fround(pos * frequency);
      const c = Math.fround(Math.cos(angle)) * layout.factor;
      const s = Math.fround(Math.sin(angle)) * layout.factor;
      cos[channel] = cos[channel + half] = c;
      sin[channel] = sin[channel + half] = s;
    }
  }
  return count;
}
