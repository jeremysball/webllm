import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  applyPagesBase, defaultPagesBase, resolvePagesBase,
} from '../pages-base.mjs';

test('local builds keep the /wllama/ default base', () => {
  assert.equal(resolvePagesBase({}), '/wllama/');
  assert.equal(defaultPagesBase, '/wllama/');
});

test('the configured Pages base is honored', () => {
  assert.equal(
    resolvePagesBase({ WEBLLM_PAGES_BASE: '/webllm/' }), '/webllm/');
  assert.equal(resolvePagesBase({ WEBLLM_PAGES_BASE: '/' }), '/');
  assert.equal(
    resolvePagesBase({ WEBLLM_PAGES_BASE: '/apps/tabrun/' }),
    '/apps/tabrun/');
});

test('malformed Pages bases fail the build instead of shipping wrong', () => {
  for (const value of [
    '', 'webllm/', '/webllm', '//', '/webllm//', '/web llm/', '/webllm?x=1/',
    '/./', '/../', '/webllm/../x/', '/webllm\\x/', 42, null,
  ]) {
    assert.throws(() => resolvePagesBase({ WEBLLM_PAGES_BASE: value }),
      /WEBLLM_PAGES_BASE/, String(value));
  }
});

test('applying a base rewrites exactly the template base', () => {
  const template = '<head><base href="/wllama/"><title>x</title></head>';
  const rewritten = applyPagesBase(template, '/webllm/');
  assert.equal(rewritten,
    '<head><base href="/webllm/"><title>x</title></head>');
  // Positive control first, then the absence of the local base.
  assert.ok(rewritten.includes('<base href="/webllm/">'));
  assert.ok(!rewritten.includes('/wllama/'));
  assert.equal(applyPagesBase(template, '/wllama/'), template);
});

test('a drifted template anchor fails loudly', () => {
  assert.throws(() => applyPagesBase('<head></head>', '/webllm/'),
    /exactly one <base/);
  assert.throws(
    () => applyPagesBase(
      '<base href="/wllama/"><base href="/wllama/">', '/webllm/'),
    /exactly one <base/);
});
