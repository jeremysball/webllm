import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { openCheckpointAsset } from '../public/k2-checkpoint.js';
import index from '../public/k2-tensors.json' with { type:'json' };

const path = 'model.model.layers.0.input_layernorm.weight';
const [start,end] = index.tensors[path];
const expected = await readFile(new URL('../onnx-export/k2-horizon-0.9b-fp16/' + path, import.meta.url));
const halves = new Float16Array(expected.buffer, expected.byteOffset, expected.byteLength / 2);
const float = new Float32Array(1), bits = new Uint32Array(float.buffer);
const bytes = new Uint8Array(Uint16Array.from(halves, val => { float[0] = val; return bits[0] >>> 16; }).buffer);
const headers = { 'Content-Range': `bytes ${start}-${end-1}/${index.total}` };
const read = async fetcher => Buffer.from(await (await openCheckpointAsset(path, undefined, fetcher)).arrayBuffer());

test('official checkpoint BF16 tensor converts to exact validated FP16 bytes despite split words', async () => {
  assert.deepEqual(await read(async (url, init) => {
    assert.match(url, /^https:\/\/huggingface.co\/IFM\/K2-Horizon-0.9B\/resolve\/[a-f0-9]{40}\//);
    assert.equal(init.headers.Range, `bytes=${start}-${end-1}`);
    return new Response(new ReadableStream({start(c) {c.enqueue(bytes.subarray(0,9)); c.enqueue(bytes.subarray(9)); c.close();}}), {status:206,headers});
  }), expected);
});

test('truncated, corrupted and incorrectly ranged weights cannot be committed', async () => {
  const corrupt = bytes.slice(); corrupt[0] ^= 8;
  for (const [body, match] of [[bytes.subarray(2), /ended early/], [corrupt, /integrity check/], [new Uint8Array(bytes.length+2), /integrity check|exceeded/]]) {
    await assert.rejects(read(async () => new Response(body,{status:206,headers})),match);
  }
  await assert.rejects(read(async () => new Response(bytes)), /invalid byte range/);
});
