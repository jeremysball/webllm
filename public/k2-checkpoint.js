import index from './k2-tensors.json' with { type: 'json' };
import { k2CheckpointDirectory } from './components/pages-int4-profile.ts';

const checkpoint = k2CheckpointDirectory + 'model-00000-of-00001.safetensors';
const shellFiles = new Set(['model.onnx', 'tokenizer.json', 'tokenizer_config.json']);
let fp16;
function conversionTable() {
  if (fp16) return fp16;
  if (typeof Float16Array === 'undefined') throw new Error('Converting K2 weights requires a browser with Float16Array support.');
  const words = new Uint32Array(1);
  const floats = new Float32Array(words.buffer);
  const halves = new Float16Array(65536);
  for (let i = 0; i < halves.length; i++) {
    words[0] = i << 16;
    halves[i] = floats[0];
  }
  return (fp16 = new Uint16Array(halves.buffer));
}

// Each range is one BF16 checkpoint tensor. Deliver only FP16 blocks whose
// SHA-256 matches the validated ONNX export, even when the connection cuts out.
export async function openCheckpointAsset(path, signal, fetcher = fetch, onVerified) {
  if (shellFiles.has(path)) {
    const response = await fetcher(new URL('./onnx/' + path, document.baseURI), { signal });
    if (!response.ok) throw new Error('The saved app is missing ' + path + '. Reconnect to the app host to repair it.');
    return response;
  }
  const spec = Object.hasOwn(index.tensors, path) && index.tensors[path];
  if (!spec) throw new Error('Unknown K2 checkpoint tensor: ' + path);
  const [start, end, hashes] = spec;
  const table = conversionTable();
  const range = `${start}-${end - 1}`;
  const source = await fetcher(`${checkpoint}?range=${range}`, {
    headers: { Range: 'bytes=' + range }, credentials: 'omit', referrerPolicy: 'no-referrer', signal,
  });
  if (source.status !== 206 || source.headers.get('Content-Range') !== `bytes ${range}/${index.total}` || !source.body) {
    await source.body?.cancel();
    throw new Error(`Public checkpoint returned an invalid byte range for ${path} (HTTP ${source.status}). Check the download network and retry.`);
  }
  const reader = source.body.getReader();
  let position = start, block = 0, remainder;
  return new Response(new ReadableStream({
    async pull(stream) {
      try {
        if (position === end) {
          if (remainder?.length || !(await reader.read()).done) throw new Error('Checkpoint range exceeded its declared length.');
          reader.releaseLock();
          stream.close();
          return;
        }
        const buffer = new Uint8Array(Math.min(index.block, end - position));
        for (let used = 0; used < buffer.length;) {
          if (!remainder?.length) {
            const { done, value } = await reader.read();
            if (done) throw new Error('Checkpoint download ended early. Retry to continue.');
            remainder = value;
          }
          const take = Math.min(buffer.length - used, remainder.length);
          buffer.set(remainder.subarray(0, take), used);
          remainder = remainder.subarray(take);
          used += take;
        }
        const words = new Uint16Array(buffer.buffer);
        for (let i = 0; i < words.length; i++) words[i] = table[words[i]];
        const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', buffer));
        if (btoa(String.fromCharCode(...digest)) !== hashes[block++]) throw new Error('Checkpoint integrity check failed for ' + path + '.');
        onVerified?.(buffer.byteLength);
        position += buffer.length;
        stream.enqueue(buffer);
      } catch (error) {
        stream.error(error);
        await reader.cancel(error).catch(() => {});
      }
    },
    cancel: reason => reader.cancel(reason),
  }));
}
