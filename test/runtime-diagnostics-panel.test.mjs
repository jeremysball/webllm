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

// The text of one method: from its signature line to the first line that is
// just the two-space closing brace. Throws when the method is absent.
function body(signature, source = panel) {
  const start = source.indexOf(signature);
  assert.notEqual(start, -1, 'missing ' + signature);
  const end = source.indexOf('\n  }\n', start);
  return source.slice(start, end);
}

test('the body helper stops at the method it names', () => {
  const connected = body('override connectedCallback(): void {');
  assert.doesNotMatch(connected, /unsubscribe/);
  assert.doesNotMatch(connected, /disconnectedCallback/);
});

test('connectedCallback subscribes again', () => {
  assert.match(body('override connectedCallback(): void {'),
    /this\.subscribe\(\)/);
});

test('subscribing repaints, so changes made while detached show', () => {
  assert.match(body('private subscribe(): void {'),
    /^ {4}this\.paint\.trigger\(\);$/m);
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
