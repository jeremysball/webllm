import release from '../fixtures/runtime-descriptor.json';
import provenance from '../fixtures/release-provenance.txt' with {type: 'text'};
import {
  openTerminalPackages, terminalRelease,
} from '../public/components/terminal-packages.ts';
import {
  openPackageStore,
} from '../public/components/terminal-package-store.ts';

const encoder = new TextEncoder();
const dbName = 'synthetic-terminal-packages';
const encode = text => encoder.encode(text);

function equal(value, expected, label) {
  if (JSON.stringify(value) !== JSON.stringify(expected)) {
    throw new Error(`${label}: expected ${JSON.stringify(expected)}, got ` +
      JSON.stringify(value));
  }
}

async function rejects(action, reason) {
  try {
    await action();
  } catch (error) {
    if (!reason.test(error.message)) throw error;
    return;
  }
  throw new Error(`Expected rejection matching ${reason}`);
}

async function sha(data) {
  const hash = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(hash), byte =>
    byte.toString(16).padStart(2, '0')).join('');
}

function crc(data) {
  let value = -1;
  for (const byte of data) {
    value ^= byte;
    for (let i = 0; i < 8; i++) {
      value = (value >>> 1) ^ (-(value & 1) & 0xedb88320);
    }
  }
  return (value ^ -1) >>> 0;
}

function zip(entries, prefix = 0) {
  const members = entries.map(({name, data}) => ({name: encode(name), data}));
  const cd = members.reduce((sum, {name, data}) =>
    sum + 30 + name.length + data.length, prefix);
  const end = cd + members.reduce((sum, {name}) => sum + 46 + name.length, 0);
  const bytes = new Uint8Array(end + 22);
  const view = new DataView(bytes.buffer);
  const short = (at, value) => view.setUint16(at, value, true);
  const long = (at, value) => view.setUint32(at, value, true);
  let local = prefix;
  let central = cd;
  for (const {name, data} of members) {
    const checksum = crc(data);
    long(local, 0x04034b50);
    short(local + 4, 20);
    long(local + 14, checksum);
    long(local + 18, data.length);
    long(local + 22, data.length);
    short(local + 26, name.length);
    bytes.set(name, local + 30);
    bytes.set(data, local + 30 + name.length);
    long(central, 0x02014b50);
    short(central + 4, 20);
    short(central + 6, 20);
    long(central + 16, checksum);
    long(central + 20, data.length);
    long(central + 24, data.length);
    short(central + 28, name.length);
    long(central + 42, local);
    bytes.set(name, central + 46);
    local += 30 + name.length + data.length;
    central += 46 + name.length;
  }
  long(end, 0x06054b50);
  short(end + 8, members.length);
  short(end + 10, members.length);
  long(end + 12, end - cd);
  long(end + 16, cd);
  return {bytes, short, long, cd, end};
}

async function fixture(version, change = {}) {
  const payloads = release.files.map(({name}) => ({
    name, data: encode(`${version}:${name}`),
  }));
  const files = await Promise.all(payloads.map(async ({name, data}) => ({
    name, bytes: data.length, sha256: await sha(data),
  })));
  const descriptor = {version, terminal: true, files};
  const trusted = Object.fromEntries(files.map(({name, bytes, sha256}) =>
    [name, {bytes, sha256}]));
  const descriptorText = change.descriptor?.(descriptor) ??
    JSON.stringify(descriptor);
  const entries = [...payloads, {
    name: 'release.json', data: encode(descriptorText),
  }];
  change.entries?.(entries);
  const archive = zip(entries, change.prefix);
  const beforeMutation = change.keepHash && await sha(archive.bytes);
  change.headers?.(archive);
  const pin = {
    version, files: trusted, archiveBytes: archive.bytes.length,
    archiveSha256: beforeMutation || await sha(archive.bytes),
  };
  return {pin, payloads, blob: new Blob([archive.bytes])};
}

async function testProductionPins() {
  equal(terminalRelease.version, release.version, 'release version');
  equal(terminalRelease.files, Object.fromEntries(release.files.map(
    ({name, bytes, sha256}) => [name, {bytes, sha256}])), 'release assets');
  const pin = provenance.match(/length: (\d+), SHA256: ([a-f0-9]{64})/);
  equal(terminalRelease.archiveBytes, Number(pin[1]), 'release ZIP size');
  equal(terminalRelease.archiveSha256, pin[2], 'release ZIP digest');
  const packages = await openTerminalPackages();
  try {
    const local = await fixture(release.version);
    await rejects(() => packages.install(local.blob), /archive size/);
    equal(await packages.status(), undefined, 'production remains empty');
  } finally {
    packages.close();
  }
}

const malformed = [
  [/member count/, {entries: entries => entries.pop()}],
  [/duplicate member/, {entries: entries => {
    entries[1].name = entries[0].name;
  }}],
  ...['../libv86.mjs', 'root/v86.wasm', 'https://example.invalid/linux',
    'extra.bin', 'linux\u0000'].map(name => [/member name/, {
    entries: entries => { entries[0].name = name; },
  }]),
  [/central directory/, {headers: ({long, end}) => long(end + 16, -1)}],
  [/central member bounds/, {
    headers: ({short, cd}) => short(cd + 28, 0xffff),
  }],
  [/local header offset/, {headers: ({long, cd}) => long(cd + 42, -1)}],
  [/gaps or overlapping members/, {prefix: 1}],
  [/missing end record/, {headers: ({long, end}) => long(end, 0)}],
  [/local member goes out of bounds/, {headers: ({long, cd}) => {
    for (const at of [18, 22, cd + 20, cd + 24]) long(at, -1);
  }}],
  [/local and central names disagree/, {
    headers: ({bytes}) => { bytes[30] = 0x4c; },
  }],
  [/local and central headers disagree/, {
    headers: ({short}) => short(6, 0x0800),
  }],
  ...[1, 8, 0x40].map(flags => [/plain ZIP32 STORE/, {
    headers: ({short, cd}) => { short(6, flags); short(cd + 8, flags); },
  }]),
  [/plain ZIP32 STORE/, {headers: ({short, cd}) => short(cd + 10, 8)}],
  [/regular file/, {headers: ({long, cd}) => long(cd + 38, 0xa1ff0000)}],
  [/incorrect bytes of libv86/, {headers: ({long, cd}) => {
    long(cd + 16, 0);
    long(14, 0);
  }}],
  [/archive SHA-256/, {keepHash: true, headers: ({short, cd}) => {
    short(cd + 12, 1);
  }}],
  [/incorrect bytes of libv86/, {entries: entries => {
    entries[0].data[0] ^= 1;
  }}],
  [/incorrect size of libv86/, {entries: entries => {
    entries[0].data = encode('short');
  }}],
  [/invalid release descriptor/, {descriptor: value => JSON.stringify({
    ...value, server: 'https://example.invalid/runtime/',
  })}],
  [/invalid descriptor asset/, {descriptor: value => {
    value.files[0].url = 'https://example.invalid/libv86.mjs';
    return JSON.stringify(value);
  }}],
  [/descriptor does not match/, {descriptor: value => {
    value.files[1] = value.files[0];
    return JSON.stringify(value);
  }}],
  [/descriptor does not match/, {descriptor: value => {
    value.files[0].sha256 = '0'.repeat(64);
    return JSON.stringify(value);
  }}],
  [/unknown release version/, {descriptor: value => JSON.stringify({
    ...value, version: 'not-pinned',
  })}],
  [/oversized descriptor/, {descriptor: value =>
    JSON.stringify(value).padEnd(16 * 1024 + 1, ' ')}],
];

async function testStorage() {
  const first = await fixture('fixture-a');
  const second = await fixture('fixture-b');
  const bad = await Promise.all(malformed.map(([, change], index) =>
    fixture(`bad-${index}`, change)));
  const pins = [first.pin, second.pin, ...bad.map(({pin}) => pin)];
  const a = {version: first.pin.version, active: true};
  const b = {version: second.pin.version, active: true};
  const packages = await openPackageStore(dbName, pins);
  const observer = await openPackageStore(dbName, pins);
  const baseline = async () => {
    equal(await observer.status(), a, 'prior active');
    equal(await observer.list(), [a], 'no staged version listed');
    for (const {name, data} of first.payloads) {
      const blob = await observer.read(a.version, name);
      equal(await blob.text(), new TextDecoder().decode(data), name);
    }
  };
  try {
    equal(await observer.list(), [], 'empty package list');
    equal(await packages.install(first.blob), a, 'initial install');
    await baseline();
    for (const [index, [reason]] of malformed.entries()) {
      const candidate = bad[index];
      await rejects(() => packages.install(candidate.blob), reason);
      equal(await observer.read(candidate.pin.version, 'linux'), undefined,
        'rejected payload is not present');
      await baseline();
    }
    for (const partial of [second.blob.slice(0, second.blob.size - 1),
      new Blob([second.blob, new Uint8Array(32 * 1024)])]) {
      await rejects(() => packages.install(partial), /archive size/);
      await baseline();
    }

    // Abort the real native transaction after the first asset write succeeds.
    const put = IDBObjectStore.prototype.put;
    let aborted = false;
    IDBObjectStore.prototype.put = function (value, ...args) {
      const request = put.call(this, value, ...args);
      if (value instanceof Blob && !aborted) {
        request.addEventListener('success', () => {
          if (aborted) return;
          aborted = true;
          this.transaction.abort();
        });
      }
      return request;
    };
    try {
      await rejects(() => packages.install(second.blob), /abort/i);
    } finally {
      IDBObjectStore.prototype.put = put;
    }
    equal(aborted, true, 'interrupted native write');
    await baseline();
    for (const {name} of second.payloads) {
      equal(await observer.read(b.version, name), undefined, 'no partial file');
    }
    await packages.install(second.blob);
    equal(await observer.status(), b, 'new active');
    equal(await observer.list(), [b, {...a, active: false}], 'both installed');
    equal(await observer.read(b.version, './linux'), undefined, 'no path alias');
    equal(await observer.read(b.version, 'release.json'), undefined,
      'descriptor is not a runtime file');
    equal(await observer.read('unknown', 'linux'), undefined,
      'no fallback for exact reads');
  } finally {
    observer.close();
    packages.close();
  }

  const reopened = await openPackageStore(dbName, pins);
  try {
    equal(await reopened.status(), b, 'active version survives reopen');
    equal(await reopened.remove(b.version), true, 'remove active');
    equal(await reopened.status(), a, 'prior package becomes active');
    equal(await reopened.read(b.version, 'linux'), undefined, 'removed file');
    await reopened.install(second.blob);
    await reopened.install(second.blob);
    equal(await reopened.list(), [b, {...a, active: false}], 'no duplicates');
    equal(await reopened.remove(a.version), true, 'remove inactive');
    equal(await reopened.status(), b, 'inactive removal does not change active');
    equal(await reopened.read(a.version, 'linux'), undefined, 'inactive file');
    equal(await reopened.remove(a.version), false, 'absent remove');
    equal(await reopened.remove(b.version), true, 'remove last');
    equal(await reopened.list(), [], 'no installed packages');
    equal(await reopened.status(), undefined, 'no active package');
  } finally {
    reopened.close();
  }
}

globalThis.terminalPackageTests = async () => {
  await testProductionPins();
  await testStorage();
  return 'passed';
};
