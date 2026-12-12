import {inStage} from './terminal-install-failure.js';

export const assetNames = [
  'libv86.mjs', 'v86.wasm', 'seabios.bin', 'vgabios.bin', 'linux',
  'omp-private.initrd.gz', 'NOTICES.txt', 'terminal-layer.gz',
] as const;

export type TerminalAsset = (typeof assetNames)[number];

export interface AssetPin {
  readonly bytes: number;
  readonly sha256: string;
}

export interface PackagePin {
  readonly version: string;
  readonly archiveBytes: number;
  readonly archiveSha256: string;
  readonly files: Readonly<Record<TerminalAsset, AssetPin>>;
}

export interface VerifiedPackage {
  readonly pin: PackagePin;
  readonly files: ReadonlyMap<TerminalAsset, Blob>;
}

const descriptorName = 'release.json';
const readmeName = 'README.txt';
const readmeBytes = 946;
const readmeSha256 =
  '2ec3d418a5f9bf171dcee2d0a9bc4aebb8e00775c82169e499b04f496ad2cdc3';
const nameLimit = Math.max(descriptorName.length, ...assetNames.map(
  name => name.length,
));
const descriptorLimit = 16 * 1024;
const metadataLimit = 4096;
const decoder = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true});
const {parse: parseJson}: {parse(text: string): unknown} = JSON;
export const {isArray}: {
  isArray(value: unknown): value is readonly unknown[];
} = Array;

export function isAssetName(value: unknown): value is TerminalAsset {
  return assetNames.some(name => name === value);
}

interface Member {
  readonly name: TerminalAsset | typeof descriptorName | typeof readmeName;
  readonly offset: number;
  readonly start: number;
  readonly bytes: number;
  readonly crc: number;
}

function requireArchive(test: unknown, reason: string): asserts test {
  if (!test) throw new Error(`Invalid Terminal ZIP: ${reason}.`);
}

function directoryEnd(view: DataView): number {
  const last = view.byteLength - 22;
  for (let end = last; end >= Math.max(0, last - metadataLimit); end--) {
    if (view.getUint32(end, true) === 0x06054b50 &&
        end + view.getUint16(end + 20, true) === last) return end;
  }
  throw new Error('Invalid Terminal ZIP: missing end record.');
}

function checkExtra(view: DataView, start: number, length: number): void {
  const end = start + length;
  while (start < end) {
    requireArchive(start + 4 <= end, 'incomplete extra field');
    const tag = view.getUint16(start, true);
    // Metadata only: NTFS times and Info-ZIP time/ownership fields.
    requireArchive(tag === 0x000a || tag === 0x5455 || tag === 0x5855 ||
      tag === 0x7855 || tag === 0x7875, 'unsupported extra field');
    start += 4 + view.getUint16(start + 2, true);
    requireArchive(start <= end, 'extra field goes out of bounds');
  }
}

function zipMembers(buffer: ArrayBuffer): Map<Member['name'], Member> {
  const view = new DataView(buffer);
  const u16 = (offset: number): number => view.getUint16(offset, true);
  const u32 = (offset: number): number => view.getUint32(offset, true);
  const end = directoryEnd(view);
  const requiredCount = assetNames.length + 1;
  const count = u16(end + 10);
  requireArchive(u32(end + 4) === 0 && u16(end + 8) === count &&
    (count === requiredCount || count === requiredCount + 1),
  'unexpected ZIP disks or member count');
  const directory = u32(end + 16);
  requireArchive(directory + u32(end + 12) === end,
    'central directory goes out of bounds');
  const members = new Map<Member['name'], Member>();
  let cursor = directory;
  for (let index = 0; index < count; index++) {
    requireArchive(cursor + 46 <= end && u32(cursor) === 0x02014b50,
      'invalid central header');
    const needed = u16(cursor + 6);
    const flags = u16(cursor + 8);
    const crc = u32(cursor + 16);
    const bytes = u32(cursor + 24);
    const nameBytes = u16(cursor + 28);
    const extra = u16(cursor + 30);
    const comment = u16(cursor + 32);
    const attributes = u32(cursor + 38);
    const mode = attributes >>> 28;
    const offset = u32(cursor + 42);
    const nameStart = cursor + 46;
    const next = nameStart + nameBytes + extra + comment;
    requireArchive(next <= end && extra <= metadataLimit &&
      comment <= metadataLimit && u16(cursor + 34) === 0,
    'invalid central member bounds');
    requireArchive((flags & ~0x0800) === 0 && u16(cursor + 10) === 0 &&
      u32(cursor + 20) === bytes && needed >= 10 && needed <= 20,
    'only plain ZIP32 STORE members are supported');
    requireArchive((attributes & 0x18) === 0 && (mode === 0 || mode === 8),
      'member is not a regular file');
    requireArchive(nameBytes <= nameLimit, 'unexpected member name');
    const name = decoder.decode(new Uint8Array(buffer, nameStart, nameBytes));
    requireArchive(
      name === descriptorName || name === readmeName || isAssetName(name),
      'unexpected member name');
    requireArchive(!members.has(name), 'duplicate member');
    checkExtra(view, nameStart + nameBytes, extra);
    cursor = next;

    requireArchive(offset + 30 <= directory && u32(offset) === 0x04034b50,
      'invalid local header offset');
    requireArchive(u16(offset + 4) === needed && u16(offset + 6) === flags &&
      u16(offset + 8) === 0 && u32(offset + 14) === crc &&
      u32(offset + 18) === bytes && u32(offset + 22) === bytes &&
      u16(offset + 26) === nameBytes, 'local and central headers disagree');
    const localExtra = u16(offset + 28);
    const localName = offset + 30;
    const start = localName + nameBytes + localExtra;
    requireArchive(localExtra <= metadataLimit && start + bytes <= directory,
      'local member goes out of bounds');
    for (let i = 0; i < nameBytes; i++) {
      requireArchive(view.getUint8(nameStart + i) ===
        view.getUint8(localName + i), 'local and central names disagree');
    }
    checkExtra(view, localName + nameBytes, localExtra);
    members.set(name, {name, offset, start, bytes, crc});
  }
  requireArchive(cursor === end, 'trailing central data');
  requireArchive(members.has(readmeName) === (count === requiredCount + 1),
    'unexpected README presence');

  let next = 0;
  const ordered = [...members.values()].sort((a, b) => a.offset - b.offset);
  for (const member of ordered) {
    requireArchive(member.offset === next, 'gaps or overlapping members');
    next = member.start + member.bytes;
  }
  requireArchive(next === directory, 'unlisted local data');
  return members;
}

function bytesOf(
  buffer: ArrayBuffer, member: Member,
): Uint8Array<ArrayBuffer> {
  return new Uint8Array(buffer, member.start, member.bytes);
}

function memberNamed(
  members: ReadonlyMap<Member['name'], Member>, name: Member['name'],
): Member {
  const member = members.get(name);
  requireArchive(member, `missing ${name}`);
  return member;
}

function descriptorPin(
  value: unknown, pins: readonly PackagePin[],
): PackagePin {
  requireArchive(value && typeof value === 'object' &&
    Object.keys(value).length === 3 && 'terminal' in value &&
    value.terminal === true && 'version' in value && 'files' in value &&
    isArray(value.files) && value.files.length === assetNames.length,
  'invalid release descriptor');
  const version = value.version;
  const pin = pins.find(candidate => candidate.version === version);
  requireArchive(pin, 'unknown release version');
  const seen = new Set<TerminalAsset>();
  for (const file of value.files) {
    requireArchive(file && typeof file === 'object' &&
      Object.keys(file).length === 3 && 'name' in file &&
      isAssetName(file.name) && 'bytes' in file && 'sha256' in file,
    'invalid descriptor asset');
    const expected = pin.files[file.name];
    requireArchive(!seen.has(file.name) && file.bytes === expected.bytes &&
      file.sha256 === expected.sha256, 'descriptor does not match release pin');
    seen.add(file.name);
  }
  return pin;
}

const crcTable = Uint32Array.from({length: 256}, (_, byte) => {
  for (let i = 0; i < 8; i++) {
    byte = (byte >>> 1) ^ ((byte & 1) ? 0xedb88320 : 0);
  }
  return byte;
});

function crc32(data: Uint8Array): number {
  let crc = -1;
  for (const byte of data) {
    crc = (crc >>> 8) ^ (crcTable[(crc ^ byte) & 255] ?? 0);
  }
  return (crc ^ -1) >>> 0;
}

async function sha256(data: BufferSource): Promise<string> {
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return Array.from(hash, byte => byte.toString(16).padStart(2, '0')).join('');
}

// Stages: reading the ZIP structure and descriptor is extract; every SHA-256
// comparison is hash. An error names the stage it happened in.
export async function verifyPackage(
  archive: Blob, pins: readonly PackagePin[],
): Promise<VerifiedPackage> {
  const {buffer, members, pin} = await inStage('extract', async () => {
    requireArchive(pins.some(pin => pin.archiveBytes === archive.size),
      'archive size does not match a supported release');
    const buffer = await archive.arrayBuffer();
    const members = zipMembers(buffer);
    const descriptor = memberNamed(members, descriptorName);
    requireArchive(descriptor.bytes <= descriptorLimit, 'oversized descriptor');
    const descriptorData = bytesOf(buffer, descriptor);
    requireArchive(crc32(descriptorData) === descriptor.crc, 'descriptor CRC');
    const pin = descriptorPin(parseJson(decoder.decode(descriptorData)), pins);
    return {buffer, members, pin};
  });
  await inStage('hash', async () => {
    requireArchive(archive.size === pin.archiveBytes &&
      await sha256(buffer) === pin.archiveSha256, 'archive SHA-256 or size');
    const readme = members.get(readmeName);
    if (readme) {
      requireArchive(readme.bytes === readmeBytes, 'incorrect README size');
      const contents = bytesOf(buffer, readme);
      requireArchive(crc32(contents) === readme.crc &&
        await sha256(contents) === readmeSha256, 'incorrect README bytes');
    }
  });

  const files = new Map<TerminalAsset, Blob>();
  for (const name of assetNames) {
    const member = await inStage('extract', () => {
      const found = memberNamed(members, name);
      requireArchive(
        found.bytes === pin.files[name].bytes, `incorrect size of ${name}`,
      );
      return found;
    });
    await inStage('hash', async () => {
      const contents = bytesOf(buffer, member);
      requireArchive(crc32(contents) === member.crc &&
        await sha256(contents) === pin.files[name].sha256,
      `incorrect bytes of ${name}`);
    });
    files.set(name, archive.slice(member.start, member.start + member.bytes));
  }
  return {pin, files};
}
