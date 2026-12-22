import assert from 'node:assert/strict';
import {test} from 'node:test';
import {loadElement} from './helpers/load-element.mjs';

const {WebllmTerminalPackages} =
  await loadElement('terminal-package-settings.ts');
const {terminalArchiveUrl, terminalReleases} =
  await loadElement('terminal-packages.ts');

const realFetch = globalThis.fetch;

test.afterEach(() => {
  globalThis.fetch = realFetch;
});

async function idle(element) {
  for (let turn = 0; turn < 200 && element.pending; turn++) {
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.equal(element.pending, false, 'the action never finished');
}

function failingFetch(requests) {
  return async url => {
    requests.push(url);
    return new Response('no', {status: 503});
  };
}

test('the default download still uses the pinned release URL', async () => {
  const element = new WebllmTerminalPackages();
  const requests = [];
  globalThis.fetch = failingFetch(requests);
  element.downloadPackage();
  await idle(element);
  assert.deepEqual(requests, [terminalArchiveUrl]);
  assert.match(element.message, /HTTP 503/u);
});

test('an explicit pinned release uses its own size and the pinned URL',
  async () => {
    const element = new WebllmTerminalPackages();
    const requests = [];
    globalThis.fetch = failingFetch(requests);
    const release = terminalReleases[0];
    assert.ok(release);
    element.downloadPackage(release);
    await idle(element);
    assert.deepEqual(requests, [terminalArchiveUrl]);
    assert.match(element.message, /HTTP 503/u);
  });

test('unapproved releases are rejected before any request', async () => {
  const pinned = terminalReleases[0];
  assert.ok(pinned);
  const unapproved = [
    {...pinned, version: 'omp-read-999'},
    {...pinned, archiveBytes: pinned.archiveBytes + 1},
    {...pinned, downloadable: false},
  ];
  for (const release of unapproved) {
    const element = new WebllmTerminalPackages();
    const requests = [];
    globalThis.fetch = failingFetch(requests);
    element.downloadPackage(release);
    await idle(element);
    assert.deepEqual(requests, [], release.version);
    assert.match(element.message,
      /^Download or install failed: .*not an approved download\./u);
  }
});
