// Regenerate after changing the export or the pinned Hugging Face checkpoint:
// node onnx-export/index-checkpoint.mjs <safetensors-header-bytes> <export-directory> > public/k2-tensors.json
import { open, readFile, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { createHash } from 'node:crypto';

const [, , headerFile, directory] = process.argv;
const header = await readFile(headerFile);
const offset = 8 + Number(header.readBigUInt64LE());
const index = JSON.parse(header.subarray(8, offset));
const block = 1024 * 1024;
const buffer = Buffer.allocUnsafe(block);
const tensors = {};
let total = 0;
for (const path of (await readdir(directory)).filter(name => name.endsWith('.weight')).sort()) {
  const spec = index[path.replace(/^model\./, '')];
  if (spec?.dtype !== 'BF16') throw new Error('Checkpoint tensor mismatch: ' + path);
  const [start, end] = spec.data_offsets.map(i => i + offset);
  const hashes = [];
  const file = await open(join(directory, path));
  try {
    const length = (await file.stat()).size;
    if (length !== end - start) throw new Error('Tensor size mismatch: ' + path);
    for (let pos = 0; pos < length; pos += block) {
      const size = Math.min(block, length - pos);
      for (let used = 0; used < size;) {
        const { bytesRead } = await file.read(buffer, used, size - used, pos + used);
        if (!bytesRead) throw new Error('Truncated export: ' + path);
        used += bytesRead;
      }
      hashes.push(createHash('sha256').update(buffer.subarray(0, size)).digest('base64'));
    }
  } finally { await file.close(); }
  tensors[path] = [start, end, hashes];
  total = Math.max(total, end);
}
console.log(JSON.stringify({ block, total, tensors }));
