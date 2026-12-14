import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, sep } from 'node:path';
import { pathToFileURL } from 'node:url';
import { test } from 'node:test';
import { cacheGGUF } from '../public/components/prepare-gguf.ts';

const bytes = Buffer.from('GGUF streaming integrity fixture');
const pin = {
  repo: 'example/fixtures', revision: '0'.repeat(40), file: 'model.gguf',
  sha256: createHash('sha256').update(bytes).digest('hex'),
};
const source = { url: 'https://huggingface.co/example/fixtures/resolve/main/model.gguf',
  bytes: bytes.length, xet: pin };

// Use the actual lazy-module boundary and simulate the OPFS writer detaching
// each transferred buffer. No global fetch changes or wllama monkey patches.
async function exercise(t, makesCorrupt) {
  const tmp = await mkdtemp(join(tmpdir(), 'tabrun-xet-'));
  t.after(() => rm(tmp, { recursive: true }));
  const dir = join(tmp, 'xet');
  await mkdir(dir);
  const first = [...bytes.subarray(0, 12)];
  const last = [...bytes.subarray(12)];
  if (makesCorrupt) last[0] ^= 1;
  await writeFile(join(dir, 'xet-stream.js'), `
    export async function openXetStream() {
      const input = new Uint8Array(${JSON.stringify(first.concat(last))});
      return new ReadableStream({start(controller) {
        controller.enqueue(input.subarray(0, 12));
        controller.enqueue(input.subarray(12));
        controller.close();
      }});
    }
  `);
  const original = globalThis.document;
  globalThis.document = { baseURI: pathToFileURL(tmp + sep).href };
  t.after(() => { globalThis.document = original; });

  const model = { url: source.url, size: bytes.length, loraUrls: [],
    validate: () => 'valid' };
  const seen = [];
  let contents;
  let committed = false;
  const manager = {
    getModels: async () => committed ? [model] : [],
    async downloadModel() {
      assert.equal(contents, undefined, 'HTTP must not adopt corrupt Xet bytes');
      return { ...model, http: true };
    },
    cacheManager: {
      getNameFromURL: async () => 'cached.gguf',
      getSize: async () => contents?.length ?? -1,
      async write(_name, stream) {
        contents = [];
        for await (const chunk of stream) {
          const moved = structuredClone(chunk, { transfer: [chunk.buffer] });
          contents.push(...moved);
          seen.push(contents.length);
        }
        committed = true;
      },
      async delete() { contents = undefined; },
    },
  };
  const transports = [];
  const downloaded = await cacheGGUF(manager, source, new AbortController().signal,
    undefined, () => {}, { preferXet: true, onTransport: value => transports.push(value) });
  return { downloaded, seen, contents, transports };
}

test('native chunks are hash-verified and readable after OPFS buffer transfers', async t => {
  const { downloaded, seen, contents, transports } = await exercise(t, false);
  assert.equal(downloaded.size, bytes.length);
  assert.deepEqual(seen, [12, bytes.length]);
  assert.deepEqual(Buffer.from(contents), bytes);
  assert.deepEqual(transports, ['xet']);
});

test('same-size corrupt native bytes never complete the cache file; HTTP retries cleanly', async t => {
  const { downloaded, seen, transports } = await exercise(t, true);
  assert.equal(downloaded.http, true);
  assert.deepEqual(seen, [12]);
  assert.deepEqual(transports, ['xet', 'http-fallback']);
});
