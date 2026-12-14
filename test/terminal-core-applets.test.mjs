import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gunzipSync } from 'node:zlib';
import { cpio } from '../public/omp-snapshot.js';
import { packTerminalCoreApplets } from
  '../public/components/terminal-core-applets.ts';

test('the trusted gzip layer contains only the exact guest BusyBox symlinks',
  async () => {
    const layer = await packTerminalCoreApplets(cpio);
    assert.ok(layer.size < 1024);
    const archive = gunzipSync(Buffer.from(await layer.arrayBuffer()));
    let off = 0;
    const round = n => (n + 3) & ~3;
    const names = [];
    for (;;) {
      assert.equal(archive.subarray(off, off + 6).toString(), '070701');
      const field = k => parseInt(
        archive.subarray(off + 6 + k * 8, off + 14 + k * 8).toString(), 16);
      const mode = field(1), bytes = field(6), nameBytes = field(11);
      assert.ok(nameBytes > 1);
      const first = off + 110;
      const name = archive.subarray(first, first + nameBytes - 1).toString();
      assert.equal(archive[first + nameBytes - 1], 0);
      const data = round(first + nameBytes);
      off = round(data + bytes);
      if (name === 'TRAILER!!!') {
        assert.equal(bytes, 0);
        assert.equal(off, archive.length);
        break;
      }
      assert.equal(mode, 0o120777);
      assert.equal(archive.subarray(data, data + bytes).toString(),
        '/usr/bin/busybox');
      names.push(name);
    }
    assert.deepEqual(names, [
      'bin/cp', 'bin/find', 'bin/grep', 'bin/head', 'bin/ls', 'bin/mv',
      'bin/pwd', 'bin/rm', 'bin/sed', 'bin/tail', 'bin/uname',
    ]);
  },
);
