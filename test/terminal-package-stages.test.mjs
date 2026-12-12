import assert from 'node:assert/strict';
import { test } from 'node:test';
import { fakeIndexedDB } from './helpers/fake-idb.mjs';
import { assetNames, terminalPackage } from './helpers/terminal-zip.mjs';
import { loadTs } from './helpers/load-ts.mjs';

const { openPackageStore } = await loadTs('terminal-package-store.ts');
const { describeFailure } = await loadTs('terminal-install-failure.ts');

const blank = () => new DOMException('', 'UnknownError');
const noQuota = () => new DOMException('', 'QuotaExceededError');

function world(faults = {}) {
  const idb = fakeIndexedDB(faults);
  globalThis.indexedDB = idb;
  return { idb, faults };
}

async function open(pins) {
  return openPackageStore('terminal-test', pins.map(({ pin }) => pin));
}

async function failure(work) {
  try {
    await work();
  } catch (error) {
    return error;
  }
  return assert.fail('expected the install to fail');
}

// Everything the person could see as "installed": the marker and the assets.
async function snapshot(store, pkg) {
  const status = await store.status();
  const assets = {};
  for (const name of assetNames) {
    const blob = await store.read(pkg.pin.version, name);
    assets[name] = blob ? Buffer.from(await blob.arrayBuffer())
      .toString('hex') : undefined;
  }
  return { status, assets };
}

// The first local header's modification time (offset 10): no ZIP parser step,
// CRC or per-file SHA-256 reads it, so only the whole-archive SHA-256 can
// notice. Flipping a byte inside a member would also trip that member's CRC,
// which would let this test pass with the archive hash check removed.
function flipAsset(pkg) {
  const copy = Buffer.from(pkg.bytes);
  copy[10] ^= 1;
  return copy;
}

const none = Object.fromEntries(assetNames.map(name => [name, undefined]));

test('a valid package installs and reaches ready', async () => {
  world();
  const pkg = terminalPackage('t-1');
  const store = await open([pkg]);
  assert.deepEqual(await store.install(pkg.archive),
    { version: 't-1', active: true });
  const { status, assets } = await snapshot(store, pkg);
  assert.deepEqual(status, { version: 't-1', active: true });
  for (const name of assetNames) {
    assert.equal(assets[name], pkg.contents.get(name).toString('hex'));
  }
});

test('a bad ZIP fails at extract and leaves nothing installed', async () => {
  world();
  const pkg = terminalPackage('t-1');
  const store = await open([pkg]);
  const garbage = new Blob([new Uint8Array(pkg.bytes.length)]);
  const error = await failure(() => store.install(garbage));
  assert.equal(error.stage, 'extract');
  assert.equal(error.errorClass, 'IntegrityError');
  assert.deepEqual(await snapshot(store, pkg),
    { status: undefined, assets: none });
  // Positive trigger: the same store accepts the real archive afterwards.
  await store.install(pkg.archive);
  assert.equal((await store.status())?.version, 't-1');
});

test('a wrong-sized archive fails at extract', async () => {
  world();
  const pkg = terminalPackage('t-1');
  const store = await open([pkg]);
  const error = await failure(() =>
    store.install(new Blob([pkg.bytes.subarray(1)])));
  assert.equal(error.stage, 'extract');
  assert.equal((await store.status()), undefined);
});

test('a changed unchecked byte fails the whole-archive SHA-256 at hash', async () => {
  world();
  const pkg = terminalPackage('t-1');
  const store = await open([pkg]);
  const flipped = flipAsset(pkg);
  const error = await failure(() => store.install(new Blob([flipped])));
  assert.equal(error.stage, 'hash');
  assert.equal(error.errorClass, 'IntegrityError');
  assert.equal(await store.status(), undefined);
});

test('a file whose bytes miss their pin fails the per-file hash', async () => {
  world();
  const pkg = terminalPackage('t-1', { lie: 'linux' });
  const store = await open([pkg]);
  const error = await failure(() => store.install(pkg.archive));
  assert.equal(error.stage, 'hash');
  assert.match(error.message, /linux/);
  assert.equal(await store.status(), undefined);
});

test('failing to open storage is named open, even with a blank message',
  async () => {
    world({ openError: blank });
    const pkg = terminalPackage('t-1');
    const error = await failure(() => open([pkg]));
    assert.equal(error.stage, 'open');
    assert.notEqual(describeFailure('Install failed', error).text
      .replace('Install failed:', '').trim(), '');
  });

test('failing to read the installed version is named status', async () => {
  const { faults } = world();
  const pkg = terminalPackage('t-1');
  const store = await open([pkg]);
  faults.getError = noQuota;
  const error = await failure(() => store.status());
  assert.equal(error.stage, 'status');
});

const commitFaults = [
  ['an abort at commit with an empty message', faults => {
    faults.commitError = blank;
  }, 'Unknown'],
  ['a quota abort after three puts', faults => {
    faults.doomAtPut = { n: 3, make: noQuota };
  }, 'QuotaExceeded'],
  ['a quota abort on the last put', faults => {
    faults.doomAtPut = { n: assetNames.length + 1, make: noQuota };
  }, 'QuotaExceeded'],
  ['a synchronous throw on the fifth put', faults => {
    faults.throwAtPut = { n: 5, make: blank };
  }, 'Unknown'],
  ['a transaction that aborts with no error object', faults => {
    faults.commitError = () => null;
  }, 'Unknown'],
];

for (const [name, arrange, errorClass] of commitFaults) {
  test(`${name} leaves no partial package ready`, async () => {
    const { faults } = world();
    const pkg = terminalPackage('t-1');
    const store = await open([pkg]);
    arrange(faults);
    const error = await failure(() => store.install(pkg.archive));
    assert.equal(error.stage, 'commit');
    assert.equal(error.errorClass, errorClass);
    assert.match(describeFailure('Install failed', error).text,
      /^Install failed: \S/u);
    // Faults also hit reads, so lift them before looking at the store.
    for (const key of Object.keys(faults)) delete faults[key];
    assert.deepEqual(await snapshot(store, pkg),
      { status: undefined, assets: none });
    // Positive trigger: without the fault the same install becomes ready.
    await store.install(pkg.archive);
    assert.equal((await snapshot(store, pkg)).status?.version, 't-1');
  });
}

test('a failed reinstall of the same version keeps the valid package',
  async () => {
    const { faults } = world();
    const pkg = terminalPackage('t-1');
    const store = await open([pkg]);
    await store.install(pkg.archive);
    const before = await snapshot(store, pkg);
    assert.equal(before.status?.version, 't-1');
    faults.doomAtPut = { n: 4, make: noQuota };
    const error = await failure(() => store.install(pkg.archive));
    assert.equal(error.stage, 'commit');
    assert.deepEqual(await snapshot(store, pkg), before);
  });

test('failed attempts at every stage keep an installed older package',
  async () => {
    const { faults } = world();
    const older = terminalPackage('t-1');
    const newer = terminalPackage('t-2');
    const store = await open([older, newer]);
    await store.install(older.archive);
    const before = await snapshot(store, older);
    const garbage = new Blob([new Uint8Array(newer.bytes.length)]);
    const flipped = flipAsset(newer);
    const attempts = [
      ['extract', () => store.install(garbage)],
      ['hash', () => store.install(new Blob([flipped]))],
      ['commit', async () => {
        faults.commitError = blank;
        try { await store.install(newer.archive); } finally {
          delete faults.commitError;
        }
      }],
    ];
    for (const [stage, attempt] of attempts) {
      const error = await failure(attempt);
      assert.equal(error.stage, stage);
      assert.deepEqual(await snapshot(store, older), before, stage);
      assert.deepEqual((await snapshot(store, newer)).assets, none, stage);
    }
    // Positive trigger: the newer package installs once nothing is wrong.
    await store.install(newer.archive);
    assert.equal((await store.status())?.version, 't-2');
    assert.equal((await store.list()).length, 2);
  });
