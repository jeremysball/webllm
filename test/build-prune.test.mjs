import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readdir, writeFile } from 'node:fs/promises';
import { test } from 'node:test';

const fixtures = 'onnx-export/k2-horizon-0.9b-int4/layout.json';

test('build prunes stale hashed bundles and temp files', {
  skip: existsSync(fixtures) ? false : 'onnx-export fixtures not present',
}, async () => {
  await mkdir('public/assets', {recursive: true});
  await writeFile('public/assets/stale-bundle-AAAAAAAA.js', 'stale');
  await writeFile('public/assets/app-OLD12345.js.tmp', 'stale');
  await new Promise((resolve, reject) => {
    const build = spawn(process.execPath, ['build.mjs'],
      {stdio: 'inherit'});
    build.on('exit', code => (code === 0 ? resolve() :
      reject(new Error('build failed with exit code ' + code))));
    build.on('error', reject);
  });
  const names = await readdir('public/assets');
  assert.ok(names.length > 0);
  assert.ok(!names.some(name => name.includes('stale-bundle') ||
    name.endsWith('.tmp')), names.join(', '));
});
