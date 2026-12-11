import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { test } from 'node:test';
import { stageProject } from '../public/project-snapshot.js';

const MiB = 1024 * 1024;
function folder(...entries) {
  return { async *values() { yield* entries; } };
}
function file(name, getFile) {
  return { kind: 'file', name, getFile };
}

test('staging holds only one bounded batch and does not read excluded entries', async () => {
  const blob = new Blob([new Uint8Array(17 * MiB + 1).fill(37)]);
  const staged = new Map();
  const hash = createHash('sha256');
  let batches = 0;
  let total = 0;
  let peak = 0;
  const secret = () => { assert.fail('excluded file was opened'); };
  await stageProject(folder(file('allowed.bin', async () => blob), file('.env', secret), file('bad.pem', secret)),
    async (path, data) => { staged.set(path, data); },
    async () => {
      const [script, ...transfer] = [staged.get('/copy-project'),
        ...[...staged].filter(([path]) => path.startsWith('/entry-')).map(([, data]) => data)];
      assert.ok(script);
      const commands = new TextDecoder().decode(script);
      assert.match(commands, /\.\/allowed\.bin/);
      assert.doesNotMatch(commands, /\.env|bad\.pem/);
      const bytes = transfer.reduce((n, data) => n + data.byteLength, 0);
      peak = Math.max(peak, bytes);
      total += bytes;
      for (const data of transfer) hash.update(data);
      batches++;
      staged.clear();
    });
  assert.equal(total, blob.size);
  assert.equal(hash.digest('hex'), createHash('sha256').update(new Uint8Array(await blob.arrayBuffer())).digest('hex'));
  assert.ok(batches > 1);
  assert.ok(peak <= 2 * MiB);
});

test('staging stops on a failed guest batch and preserves the entry limit', async () => {
  let batches = 0;
  let chunks = 0;
  await assert.rejects(stageProject(folder(file('large.bin', async () => new Blob([new Uint8Array(5 * MiB)]))),
    async (path) => { if (path.startsWith('/entry-')) chunks++; },
    async () => { batches++; throw new Error('guest ran out of storage'); }), /ran out of storage/);
  assert.equal(batches, 1);
  assert.equal(chunks, 1);

  const empty = new Blob();
  let opened = 0;
  const files = Array.from({ length: 2049 }, (_, index) =>
    file('file-' + index, async () => { opened++; return empty; }));
  await assert.rejects(stageProject(folder(...files), async () => {}, async () => {}), /2,048 included entries/);
  assert.equal(opened, 2048);
});
