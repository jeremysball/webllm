import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

test('form fields are recessed in both themes, buttons stay flat', async () => {
  const html = await readFile(
    new URL('../public/index.html', import.meta.url), 'utf8');
  assert.match(html, /--control-inset: inset 0 1px 2px/);
  assert.match(html, /\[data-lw-surface=paper\][^}]*--control-inset:/s);
  assert.match(html,
    /input, select, textarea \{ box-shadow: var\(--control-inset\) \}/);
  assert.doesNotMatch(html, /button[^\n]*\{[^}]*--control-inset/);
  const picker = await readFile(
    new URL('../public/components/runtime-picker.ts', import.meta.url),
    'utf8');
  assert.match(picker, /wa-select \{[^}]*box-shadow: var\(--control-inset/s);
});
