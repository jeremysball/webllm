import { createHash } from 'node:crypto';
import { crc32 } from 'node:zlib';

export const assetNames = [
  'libv86.mjs', 'v86.wasm', 'seabios.bin', 'vgabios.bin', 'linux',
  'omp-private.initrd.gz', 'NOTICES.txt', 'terminal-layer.gz',
];

const sha = bytes => createHash('sha256').update(bytes).digest('hex');

function member(name, data, offset) {
  const label = Buffer.from(name);
  const local = Buffer.alloc(30 + label.length);
  local.writeUInt32LE(0x04034b50, 0);
  local.writeUInt16LE(10, 4);
  local.writeUInt32LE(crc32(data), 14);
  local.writeUInt32LE(data.length, 18);
  local.writeUInt32LE(data.length, 22);
  local.writeUInt16LE(label.length, 26);
  label.copy(local, 30);
  const central = Buffer.alloc(46 + label.length);
  central.writeUInt32LE(0x02014b50, 0);
  central.writeUInt16LE(20, 4);
  central.writeUInt16LE(10, 6);
  central.writeUInt32LE(crc32(data), 16);
  central.writeUInt32LE(data.length, 20);
  central.writeUInt32LE(data.length, 24);
  central.writeUInt16LE(label.length, 28);
  central.writeUInt32LE(offset, 42);
  label.copy(central, 46);
  return { body: Buffer.concat([local, data]), central };
}

// A plain ZIP32 STORE archive laid out the way the installer requires, with
// a pin that matches it. `lie` names an asset whose pinned SHA-256 is for
// other bytes: the archive is still internally consistent, so only the
// per-file hash check can catch it.
export function terminalPackage(version, { lie } = {}) {
  const contents = new Map(assetNames.map(name =>
    [name, Buffer.from(`${version}:${name}:`.repeat(12))]));
  const pinned = name => sha(name === lie ? Buffer.from('other') :
    contents.get(name));
  const files = assetNames.map(name => ({
    name, bytes: contents.get(name).length, sha256: pinned(name),
  }));
  const descriptor = Buffer.from(JSON.stringify(
    { terminal: true, version, files }));
  const entries = [['release.json', descriptor],
    ...assetNames.map(name => [name, contents.get(name)])];
  const bodies = [];
  const centrals = [];
  let offset = 0;
  for (const [name, data] of entries) {
    const built = member(name, data, offset);
    bodies.push(built.body);
    centrals.push(built.central);
    offset += built.body.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  const bytes = Buffer.concat([...bodies, directory, end]);
  const pin = {
    version, archiveBytes: bytes.length, archiveSha256: sha(bytes),
    files: Object.fromEntries(assetNames.map((name, index) => [name, {
      bytes: files[index].bytes, sha256: files[index].sha256,
    }])),
  };
  return { archive: new Blob([bytes]), bytes, pin, contents };
}
