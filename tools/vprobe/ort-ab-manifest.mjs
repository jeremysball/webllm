// Artifact pairing manifest for one isolated ORT install: hashes the
// JS entries and WASM pair that a probe run will load, and checks the
// embedded version evidence (package versions, JS banners, WASM
// version markers). Exits nonzero on any mismatch; the manifest file
// is written either way as evidence. The probe re-hashes against this
// manifest before running, so a swapped artifact cannot pass silently.
//
// Usage: node tools/vprobe/ort-ab-manifest.mjs --ort-dir DIR
//          --label stable|dev --out manifest.json
import {createHash} from 'node:crypto';
import {readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {
  ORT_ARTIFACTS, checkVersionMarkers, expectedOrtVersion,
} from './ort-ab.mjs';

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
const problems = [];
const artifacts = {};
const checks = {};

for (const art of ORT_ARTIFACTS) {
  const bytes = await readFile(join(ortDir, art.rel));
  artifacts[art.rel] = {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
  };
  if (art.role === 'package' || art.role === 'common-package') {
    const pkgVersion = JSON.parse(bytes.toString('utf8')).version;
    checks[art.rel] = {packageVersion: pkgVersion};
    if (pkgVersion !== version) {
      problems.push(`${art.rel}: version ${pkgVersion} != ${version}`);
    }
  }
  if (art.bannerVersion) {
    const head = bytes.subarray(0, 200).toString('utf8');
    const bannerOk = head.includes(`ONNX Runtime Web v${version}`);
    checks[art.rel] = {bannerVersion: bannerOk};
    if (!bannerOk) problems.push(`${art.rel}: banner version missing`);
  }
  if (art.wasmMarkers) {
    const markers = checkVersionMarkers(bytes.toString('latin1'), label);
    checks[art.rel] = markers;
    if (!markers.ok) {
      problems.push(`${art.rel}: wasm markers missing ${markers.missing}`);
    }
  }
}

const manifest = {label, version, ortDir, artifacts, checks, problems};
await writeFile(out, JSON.stringify(manifest, null, 1));
console.log(JSON.stringify({
  label, version, ok: problems.length === 0, problems,
  artifacts: Object.fromEntries(Object.entries(artifacts)
    .map(([rel, a]) => [rel, a.sha256])),
}, null, 1));
if (problems.length) process.exit(1);
