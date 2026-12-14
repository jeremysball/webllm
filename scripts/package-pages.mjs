import {cp, mkdir, readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname, join} from 'node:path';

// Package exactly the canonical build's manifest (dist/, produced by
// `npm run build`) — no second assembly path from node_modules or
// public/. Every file is hash-verified at its final URL; absent
// pinned features are named in the output and in
// _site/build-manifest.json, never silently dropped. Set
// TABRUN_REQUIRE_PINNED=1 to block promotion when any pinned input
// was missing from the build.
const out = process.argv[2] || '_site';
const dist = 'dist';
const manifest = JSON.parse(await readFile(join(dist, 'build-manifest.json'), 'utf8'));
if (manifest.schema !== 1 || !manifest.completeShell ||
    manifest.missingRequired?.length) {
  throw new Error('Incomplete shell in dist/build-manifest.json; ' +
    'refusing to package: ' + JSON.stringify(manifest.missingRequired ?? []));
}
if (process.env.TABRUN_REQUIRE_PINNED === '1' && manifest.missingPinned?.length) {
  throw new Error('Pinned inputs missing from canonical build; ' +
    'promotion blocked:\n' +
    manifest.missingPinned.map(f => '  ' + f.path + ' (' + f.feature + ')').join('\n'));
}
for (const file of manifest.files) {
  if (file.path.startsWith('omp-runtime/') || file.path.includes('.initrd') ||
      file.path.startsWith('onnx-int4/') || file.path.endsWith('.wasm.bin')) {
    throw new Error('Private/non-distributable path in build manifest: ' + file.path);
  }
  const bytes = await readFile(join(dist, file.path));
  if (bytes.length !== file.bytes ||
      createHash('sha256').update(bytes).digest('hex') !== file.sha256) {
    throw new Error('Manifest hash mismatch: ' + file.path);
  }
}
await mkdir(out, {recursive: true});
for (const file of manifest.files) {
  const destination = join(out, file.path);
  await mkdir(dirname(destination), {recursive: true});
  await cp(join(dist, file.path), destination);
}
await cp(join(dist, 'build-manifest.json'), join(out, 'build-manifest.json'));
const absent = manifest.missingPinned ?? [];
console.log('Packaged canonical dist:', manifest.files.length, 'files, release',
  manifest.release.slice(0, 12) + '…');
if (absent.length) {
  console.log('Absent at final URL (explicit, not silent):');
  for (const f of absent) console.log('  ' + f.path + ' (' + f.feature + ')');
}
