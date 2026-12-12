import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RuntimeDiagnostics, copyDiagnostics, refreshQuota,
} from '../public/components/runtime-diagnostics.ts';

test('copying writes the exact diagnostics text to the clipboard', async () => {
  const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
  diagnostics.omp.notPrepared('K2 Horizon 0.9B Q4');
  const written = [];
  const clipboard = { writeText: async text => { written.push(text); } };
  const result = await copyDiagnostics(diagnostics, clipboard);
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(written, [diagnostics.toText()]);
  assert.match(written[0], /not-prepared/);
});

test('a rejected write reports failure and offers the text', async () => {
  const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
  const clipboard = { writeText: async () => {
    throw new DOMException('Write permission denied.', 'NotAllowedError');
  } };
  const result = await copyDiagnostics(diagnostics, clipboard);
  assert.equal(result.ok, false);
  assert.equal(result.text, diagnostics.toText());
  assert.ok(!('error' in result));
});

test('a missing clipboard reports failure instead of throwing', async () => {
  const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
  const result = await copyDiagnostics(diagnostics, undefined);
  assert.equal(result.ok, false);
  assert.equal(result.text, diagnostics.toText());
});

test('the clipboard write starts inside the click, before any await',
  () => {
    const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
    const written = [];
    const clipboard = { writeText: async text => { written.push(text); } };
    const storage = { estimate: () => new Promise(() => {}) };
    void copyDiagnostics(diagnostics, clipboard, storage);
    // Safari drops user activation across an await, so no await may come
    // first, even a quota estimate that never settles.
    assert.equal(written.length, 1);
  });

test('a quota hint read earlier is in the copied text', async () => {
  const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
  const written = [];
  const clipboard = { writeText: async text => { written.push(text); } };
  const storage = { estimate: async () => ({ usage: 5, quota: 100 }) };
  await refreshQuota(diagnostics, storage);
  const result = await copyDiagnostics(diagnostics, clipboard, storage);
  assert.equal(result.ok, true);
  const view = JSON.parse(written[0]).owners.chat;
  assert.equal(view.quotaHint.usageBytes, 5);
  assert.equal(view.quotaHint.quotaBytes, 100);
  assert.equal(view.quotaHint.note, 'estimate only, not a limit');
});

test('copying refreshes the hint for the next copy, never for this one',
  async () => {
    const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
    const written = [];
    const clipboard = { writeText: async text => { written.push(text); } };
    let usage = 5;
    const storage = { estimate: async () => ({ usage: usage++, quota: 100 }) };
    await copyDiagnostics(diagnostics, clipboard, storage);
    assert.ok(!written[0].includes('quotaHint'));
    await new Promise(resolve => setTimeout(resolve, 0));
    await copyDiagnostics(diagnostics, clipboard, storage);
    assert.equal(JSON.parse(written[1]).owners.chat.quotaHint.usageBytes, 5);
  });

test('a failing estimate leaves the hint out and still copies', async () => {
  const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
  const written = [];
  const clipboard = { writeText: async text => { written.push(text); } };
  const storage = { estimate: async () => { throw new Error('denied'); } };
  const result = await copyDiagnostics(diagnostics, clipboard, storage);
  assert.equal(result.ok, true);
  assert.equal(written.length, 1);
  assert.ok(!written[0].includes('quotaHint'));
});
