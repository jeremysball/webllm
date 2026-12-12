import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

// The panel needs a DOM and Lit, so these are static guards on its source and
// on the two places the page mounts it. They name the beliefs they protect.
const panel = readFileSync(
  new URL('../public/components/runtime-diagnostics-panel.ts', import.meta.url),
  'utf8');
const page = readFileSync(
  new URL('../public/index.html', import.meta.url), 'utf8');

test('the panel resubscribes when it is reconnected', () => {
  assert.match(panel, /connectedCallback\(\): void \{[^}]*subscribe/s);
});

test('renders from diagnostics are throttled, not requested per event', () => {
  assert.match(panel, /throttled\(/);
  assert.doesNotMatch(panel, /subscribe\(\(\) => \{ this\.requestUpdate/);
});

test('each mounted panel has its own non-empty copy label', () => {
  const tags = page.match(/<webllm-runtime-diagnostics[^>]*>/g) ?? [];
  assert.equal(tags.length, 2);
  const labels = tags.map(tag => tag.match(/\sname-suffix="([^"]+)"/)?.[1]);
  assert.ok(labels.every(Boolean), 'both panels need a name-suffix');
  assert.equal(new Set(labels).size, 2);
});

test('the copy button name includes the panel label', () => {
  assert.match(panel, /Copy diagnostics\$\{[^}]*nameSuffix/);
});

test('the quota hint is read ahead of a copy', () => {
  assert.match(panel, /refreshQuota\(/);
});
