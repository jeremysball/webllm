// Bundle the Windows Chrome probe page (tools/vprobe/probe.mjs)
// against ONE isolated ORT install, and verify the bundle carries
// that install's version banner. The esbuild alias pins
// 'onnxruntime-web/all' to the install's ort.all.bundle.min.mjs, so
// the Chrome JS artifact and the served WASM pair provably come from
// the same package directory (hashed in the sidecar manifest).
//
// Usage: node tools/vprobe/ort-ab-bundle.mjs --ort-dir DIR
//          --label stable|dev --out checked.js [--probe probe.mjs]
// Needs esbuild from the repo install (`npm ci`); ESBUILD_PATH may
// point at an alternative esbuild entry file URL in bare checkouts.
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {dirname, join, resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {expectedOrtVersion} from './ort-ab.mjs';

const args = process.argv.slice(2);
const opt = name => {
  const i = args.indexOf(name);
  return i >= 0 ? args[i + 1] : undefined;
};
const ortDir = opt('--ort-dir');
const label = opt('--label');
const out = opt('--out');
if (!ortDir || !label || !out) {
  throw new Error('--ort-dir DIR --label stable|dev --out FILE required');
}
const version = expectedOrtVersion(label);
const probe = resolve(opt('--probe') ??
  join(dirname(fileURLToPath(import.meta.url)), 'probe.mjs'));

let esbuild;
try {
  esbuild = await import('esbuild');
} catch {
  if (!process.env.ESBUILD_PATH) throw new Error(
    'esbuild not resolvable; run npm ci or set ESBUILD_PATH');
  esbuild = await import(process.env.ESBUILD_PATH);
}
const allBundle = join(resolve(ortDir),
  'dist/ort.all.bundle.min.mjs');
await esbuild.build({
  entryPoints: [probe],
  bundle: true,
  format: 'esm',
  outfile: out,
  alias: {'onnxruntime-web/all': allBundle},
  logLevel: 'info',
});

const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const bundleBytes = await readFile(out);
// esbuild relocates the license banner to the end of the bundle;
// the full banner phrase (not the bare version, which ort-ab.mjs
// also contains) is what pairs the bundle with its ORT install.
const bannerOk =
  bundleBytes.includes(`ONNX Runtime Web v${version}`);
const allBytes = await readFile(allBundle);
const wasmRel = 'dist/ort-wasm-simd-threaded.jsep.wasm';
const wasmBytes = await readFile(join(resolve(ortDir), wasmRel));
const sidecar = {
  label,
  version,
  probe,
  bundle: {
    file: out, sha256: sha256(bundleBytes), bytes: bundleBytes.length,
    bannerVersion: bannerOk,
  },
  ortAllBundle: {sha256: sha256(allBytes), bytes: allBytes.length},
  ortWasm: {rel: wasmRel, sha256: sha256(wasmBytes),
    bytes: wasmBytes.length},
};
await writeFile(out + '.manifest.json', JSON.stringify(sidecar, null, 1));
console.log(JSON.stringify(sidecar, null, 1));
if (!bannerOk) {
  console.error(`bundle banner does not contain v${version}`);
  process.exit(1);
}
