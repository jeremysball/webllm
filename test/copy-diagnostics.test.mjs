import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  RuntimeDiagnostics, copyDiagnostics,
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

test('the quota hint is refreshed before copying and is optional', async () => {
  const diagnostics = new RuntimeDiagnostics({ now: () => 0 });
  const clipboard = { writeText: async () => {} };
  const storage = { estimate: async () => ({ usage: 5, quota: 100 }) };
  const result = await copyDiagnostics(diagnostics, clipboard, storage);
  assert.equal(result.ok, true);
  const view = JSON.parse(diagnostics.toText()).owners.chat;
  assert.equal(view.quotaHint.usageBytes, 5);
  assert.equal(view.quotaHint.quotaBytes, 100);
  assert.equal(view.quotaHint.note, 'estimate only, not a limit');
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
