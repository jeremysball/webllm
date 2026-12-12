import assert from 'node:assert/strict';
import { test } from 'node:test';
import { githubPackedDirectory, packedManifest }
  from '../public/onnx-packed-source.js';
import { packedGitHubRef } from '../public/onnx-source.js';

test('GitHub INT4 directory pins exact HTTPS repo, commit and version', () => {
  const previous = globalThis.location;
  const base = 'https://raw.githubusercontent.com/jeremysball/' +
    'webllm-int4-assets/';
  const version = packedManifest.version;
  const positive = base + packedGitHubRef + '/' + version + '/';
  globalThis.location = {origin: 'https://app.example.org'};
  try {
    assert.equal(githubPackedDirectory(positive).href, positive);
    for (const bad of [
      '',
      positive.replace('https:', 'http:'),
      positive.replace('.com/', '.com.evil.example/'),
      positive.replace('/jeremysball/', '/someone/'),
      positive.replace(packedGitHubRef, 'main'),
      positive.replace(packedGitHubRef, 'a'.repeat(40)),
      positive.replace('.com/', '.com:443/'),
      positive.replace('https://', 'https://name@'),
      positive + '?token=example',
      positive + '#wrong',
      positive.replace(version, 'other-version'),
      positive.replace(version, 'assets/../'+version),
      positive.replace(version, 'assets/%2e%2e/'+version),
    ]) {
      assert.throws(() => githubPackedDirectory(bad), /pinned GitHub/);
    }
    globalThis.location = {origin: new URL(positive).origin};
    assert.throws(() => githubPackedDirectory(positive), /pinned GitHub/);
  } finally {
    if (previous === undefined) delete globalThis.location;
    else globalThis.location = previous;
  }
});
