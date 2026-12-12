import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { fakeIndexedDB } from './helpers/fake-idb.mjs';
import { loadElement } from './helpers/load-element.mjs';
import {
  RuntimeDiagnostics,
} from '../public/components/runtime-diagnostics.ts';

const { WebllmTerminalPackages } =
  await loadElement('terminal-package-settings.ts');

const real = { fetch: globalThis.fetch, indexedDB: globalThis.indexedDB };

function setup(faults = {}) {
  globalThis.indexedDB = fakeIndexedDB(faults);
  const element = new WebllmTerminalPackages();
  element.diagnostics = new RuntimeDiagnostics({ now: () => 0 });
  return element;
}

async function idle(element) {
  for (let turn = 0; turn < 200 && element.pending; turn++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(element.pending, false, 'the action never finished');
}

test.afterEach(() => {
  globalThis.fetch = real.fetch;
  globalThis.indexedDB = real.indexedDB;
});

test('an Error with an empty message no longer prints a blank failure',
  async () => {
    const element = setup();
    // This is the shape of the reported bug: the label and nothing after it.
    await element.run('Downloading', 'Download or install failed',
      async () => { throw new DOMException('', 'UnknownError'); });
    assert.match(element.message, /^Download or install failed: \S/u);
    assert.notEqual(element.message.trim(),
      'Download or install failed:');
    assert.equal(element.pending, false);
  });

test('every non-Error throw still gives a sentence', async () => {
  const element = setup();
  const { proxy, revoke } = Proxy.revocable({}, {});
  revoke();
  const hostile = { get message() { throw new Error('getter'); } };
  const thrown = [undefined, null, '', 7, {}, Symbol('x'), proxy, hostile];
  for (const [index, value] of thrown.entries()) {
    await element.run('Doing', 'Import failed', async () => { throw value; });
    assert.match(element.message, /^Import failed: \S/u, `case ${index}`);
  }
  // A message on a plain object is shown, not replaced by a generic hint.
  await element.run('Doing', 'Import failed',
    async () => { throw { message: 'disk gone' }; });
  assert.equal(element.message, 'Import failed: disk gone');
});

test('a bad ZIP is reported with its stage and recorded without a message',
  async () => {
    const element = setup();
    element.version = 'omp-read-1';
    await element.run('Importing', 'Import failed',
      () => element.install(new Blob(['not a terminal zip'])));
    assert.match(element.message, /^Import failed: Could not read the/u);
    assert.match(element.message, /\(extract: IntegrityError\)/u);
    assert.deepEqual(element.diagnostics.installer.lastFailure,
      { stage: 'extract', errorClass: 'IntegrityError' });
    const text = element.diagnostics.toText();
    assert.match(text, /"stage": "extract"/u);
    assert.ok(!text.includes('not a terminal zip'));
    // The version already shown as installed is not disturbed.
    assert.equal(element.version, 'omp-read-1');
  });

test('storage that cannot open is reported at the open stage', async () => {
  const element = setup({ openError: () => new DOMException('', 'UnknownError') });
  await element.refresh();
  assert.match(element.message, /^Check failed: Could not open browser storage/u);
  assert.deepEqual(element.diagnostics.installer.lastFailure,
    { stage: 'open', errorClass: 'Unknown' });
});

test('a failed download is a fetch failure, recorded and readable',
  async () => {
    const element = setup();
    let requests = 0;
    globalThis.fetch = async () => {
      requests += 1;
      return new Response('no', { status: 503 });
    };
    element.downloadPackage();
    await idle(element);
    assert.equal(requests, 1);
    assert.match(element.message,
      /^Download or install failed: Could not download the Terminal ZIP/u);
    assert.match(element.message, /HTTP 503/u);
    assert.deepEqual(element.diagnostics.installer.lastFailure,
      { stage: 'fetch', errorClass: 'NetworkError' });
  });

test('canceling a download is not recorded as a failure', async () => {
  const element = setup();
  element.diagnostics.installer.fail('hash', 'IntegrityError');
  globalThis.fetch = (_url, { signal }) => new Promise((_, reject) => {
    signal.addEventListener('abort', () => { reject(signal.reason); });
  });
  element.downloadPackage();
  await new Promise(resolve => setTimeout(resolve, 10));
  assert.ok(element.downloadController, 'the download should be running');
  element.downloadController.abort();
  await idle(element);
  assert.equal(element.message, 'Download canceled.');
  // The earlier record is neither replaced nor cleared by a cancel.
  assert.deepEqual(element.diagnostics.installer.lastFailure,
    { stage: 'hash', errorClass: 'IntegrityError' });
});

test('a successful install clears the recorded failure', async () => {
  const element = setup();
  element.diagnostics.installer.fail('commit', 'QuotaExceeded');
  // The real pin needs a 186 MB archive, so the store is replaced by one
  // whose install succeeds; this tests what the element does afterwards.
  element.withPackages = async action => action({
    install: async () => ({ version: 'omp-read-1', active: true }),
  });
  await element.run('Importing', 'Import failed',
    () => element.install(new Blob(['x'])));
  assert.equal(element.message, 'Installed runtime omp-read-1.');
  assert.equal(element.diagnostics.installer.lastFailure, undefined);
});

test('a successful check shows no failure and keeps the version honest',
  async () => {
    const element = setup();
    await element.refresh();
    assert.equal(element.message, '');
    assert.equal(element.version, null);
    assert.equal(element.diagnostics.installer.lastFailure, undefined);
  });

// The page can set `diagnostics` before the element class is defined. A class
// field would be redefined as undefined on upgrade and drop that value.
test('diagnostics is not an own field, so a pre-upgrade value survives', () => {
  const element = new WebllmTerminalPackages();
  assert.equal(Object.hasOwn(element, 'diagnostics'), false);
  element.diagnostics = 'set';
  assert.equal(element.diagnostics, 'set');
});

// app.js is a browser entry point that cannot run in node, so this reads it.
test('the page hands its runtime diagnostics to the installer', async () => {
  const source = await readFile(new URL('../public/app.js', import.meta.url),
    'utf8');
  assert.match(source, /querySelectorAll\('webllm-terminal-packages'\)\) \{\s+\w+\.diagnostics = runtimeDiagnostics;/u);
});
