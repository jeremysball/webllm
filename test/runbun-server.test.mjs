import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { cp, mkdir, mkdtemp, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';

// Use an isolated server tree so the test never changes generated user assets.
test('serves only generated Run Bun assets beneath the app scope', { timeout: 15000 }, async t => {
  const root = await mkdtemp(join(tmpdir(), 'runbun-server-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  for (const file of ['server.mjs', 'search.mjs', 'shell-files.mjs']) {
    await cp(new URL('../' + file, import.meta.url), join(root, file));
  }
  await mkdir(join(root, 'public'), { recursive: true });
  await writeFile(join(root, 'public/index.bundled.html'), 'application shell');
  const onnx = join(root, 'onnx-export/k2-horizon-0.9b-fp16');
  await mkdir(onnx, { recursive: true });
  await writeFile(join(onnx, 'model.onnx'), 'model');
  const proc = spawn(process.execPath, ['server.mjs'], { cwd: root, env: { ...process.env, PORT: '0', WEBLLM_ENABLE_PREPACKED: '0' }, stdio: ['ignore', 'pipe', 'inherit'] });
  t.after(() => proc.kill());
  const [ready] = await once(proc.stdout, 'data');
  const origin = 'http://' + String(ready).match(/127\.0\.0\.1:\d+/)[0];
  assert.equal(await (await fetch(origin + '/wllama/')).text(), 'application shell');
  assert.equal((await fetch(origin + '/wllama/runbun/')).status, 404);

  const runtime = join(root, 'public/runbun');
  await mkdir(join(runtime, 'assets'), { recursive: true });
  await mkdir(join(runtime, 'omp-cli/chunks'), { recursive: true });
  for (const [file, data] of Object.entries({
    'index.html': '<title>runtime</title>', 'sw.js': 'self.skipWaiting()',
    'assets/worker-ABC123.js': 'worker code', 'assets/runtime.wasm': 'wasm bytes',
    'omp-cli/manifest.json': '{"entry":"cli.js"}', 'omp-cli/chunks/cli.js': 'cli code',
  })) await writeFile(join(runtime, file), data);
  await symlink(join(root, 'server.mjs'), join(runtime, 'assets/leak.js'));
  await symlink(root, join(runtime, 'escape'));

  for (const [path, type, body] of [
    ['', 'text/html', '<title>runtime</title>'],
    ['sw.js', 'application/javascript', 'self.skipWaiting()'],
    ['assets/worker-ABC123.js', 'application/javascript', 'worker code'],
    ['assets/runtime.wasm', 'application/wasm', 'wasm bytes'],
    ['omp-cli/manifest.json', 'application/json', '{"entry":"cli.js"}'],
    ['omp-cli/chunks/cli.js', 'application/javascript', 'cli code'],
  ]) {
    const response = await fetch(origin + '/wllama/runbun/' + path);
    assert.equal(response.status, 200, path);
    assert.match(response.headers.get('content-type'), new RegExp('^' + type));
    assert.equal(response.headers.get('cross-origin-opener-policy'), 'same-origin');
    assert.equal(response.headers.get('cross-origin-embedder-policy'), 'require-corp');
    assert.equal(response.headers.get('cross-origin-resource-policy'), 'same-origin');
    assert.equal(response.headers.get('service-worker-allowed'), null);
    if (path === 'sw.js') assert.equal(response.headers.get('cache-control'), 'no-cache');
    assert.equal(await response.text(), body);
  }
  const head = await fetch(origin + '/wllama/runbun/assets/runtime.wasm', { method: 'HEAD' });
  assert.equal(head.status, 200);
  assert.equal(head.headers.get('content-length'), String('wasm bytes'.length));
  for (const path of ['missing.js', 'assets/', 'assets/leak.js', 'escape/server.mjs', '%2e%2e%2fserver.mjs']) {
    assert.equal((await fetch(origin + '/wllama/runbun/' + path)).status, 404, path);
  }
  assert.equal((await fetch(origin + '/runbun/sw.js')).status, 404);
  assert.equal((await fetch(origin + '/wllama/runbun/sw.js', { method: 'POST' })).status, 404);
  await rm(runtime, { recursive: true, force: true });
  await symlink(root, runtime);
  assert.equal((await fetch(origin + '/wllama/runbun/server.mjs')).status, 404);
});
