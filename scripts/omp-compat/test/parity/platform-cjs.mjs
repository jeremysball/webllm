import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { runChromium } from './chromium.mjs';

const defaultProject = resolve(dirname(fileURLToPath(import.meta.url)), '../../..');
const marker = 'PLATFORM_CJS ';

export async function platformCjs(runtimeRoot, project = defaultProject, native) {
  assert.ok(native && typeof native === 'object', 'Native Bun observations are required');
  const fixture = await readFile(new URL('./platform-cjs-fixture.mjs', import.meta.url), 'utf8');
  const result = await runChromium(project, resolve(runtimeRoot), fixture, [], { returnResult: true });
  assert.equal(result.code, 0, result.stderr);
  assert.ok(result.stdout.includes('CJS_STDOUT_PROBE\n'), 'Browser stdout write did not reach host');
  assert.ok(result.stderr.includes('CJS_STDERR_PROBE\n'), 'Browser stderr write did not reach host');
  const line = result.stdout.split('\n').find(value => value.startsWith(marker));
  assert.ok(line, `Browser did not produce observations: ${result.stdout}`);
  const browser = JSON.parse(line.slice(marker.length));

  const expected = {
    'bun-module': { shell: 'function', plugin: 'function' },
    'shell-global': 'cjs-probe', 'shell-module': 'cjs-probe', gc: 'returned',
    stdio: { stdin: 'function', stdout: 'function', stderr: 'function' },
    serve: { response: 'cjs-serve' },
  };
  for (const [key, value] of Object.entries(expected)) {
    assert.deepEqual(native[key], { ok: true, value }, `Native Bun ${key}`);
    assert.deepEqual(browser[key], { ok: true, value }, `Browser Run Bun ${key}`);
  }
  for (const [label, observed] of [['native', native], ['browser', browser]]) {
    assert.equal(observed.version?.ok, true, `${label} version`);
    assert.match(observed.version.value.version, /^\d+\.\d+\.\d+(?:-browser)?$/);
    assert.equal(observed.version.value.dynamicMatches, true);
    assert.equal(observed.argv?.ok, true);
    assert.equal(observed.argv.value.array, true);
    assert.equal(observed.argv.value.entry, 'string');
    assert.equal(observed.env?.ok, true);
    assert.equal(observed.env.value.object, 'object');
    assert.equal(typeof observed.env.value.home, 'string');
    assert.equal(observed.main?.ok, true);
    assert.equal(observed.main.value.type, 'string');
    assert.ok(observed.main.value.main.startsWith('/'));
    assert.equal(observed.resolve?.ok, true);
    assert.ok(observed.resolve.value.endsWith('/cjs-parity.cjs'));
    assert.equal(observed.cjs?.ok, true);
    assert.equal(observed.cjs.value.answer, 42);
    assert.equal(observed.cjs.value.shared, true);
    assert.equal(observed.cjs.value.folder, observed.resolve.value.slice(0, -'/cjs-parity.cjs'.length));
  }
  assert.match(browser.version.value.version, /-browser$/);
  assert.equal(browser.plugin?.ok, false, 'Browser plugin unexpectedly loaded the virtual module');
  assert.equal(browser.plugin.name, 'TypeError');
  assert.equal(browser.plugin.message, "Failed to resolve module specifier 'platform-cjs-virtual'");
  assert.equal(native.plugin?.ok, false, 'Native virtual module unexpectedly resolved');
  assert.equal(native.plugin.name, 'ResolveMessage', 'Native plugin failure type');
  assert.equal(native.plugin.code, 'ERR_MODULE_NOT_FOUND', 'Native plugin failure code');
  assert.match(native.plugin.message, /^Cannot find package 'platform-cjs-virtual' imported from \/.+\/platform-cjs-fixture\.mjs$/);
  const keys = ['bun-module', 'shell-global', 'shell-module', 'version', 'argv', 'env', 'gc',
    'main', 'resolve', 'stdio', 'cjs', 'plugin', 'serve'];
  return Object.fromEntries(keys.map(key => [`platform:cjs-${key}`, { native: native[key], browser: browser[key] }]));
}
