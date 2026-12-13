import {copyFile, mkdir, readFile, readdir} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {dirname,join} from 'node:path';
import {
  offhandFontFiles, readingFontFiles, optionalFontFiles,
} from '../shell-files.mjs';

const out = process.argv[2] || '_site';
await mkdir(out); // A stale artifact is an error, not something to publish.
const html = await readFile('public/index.bundled.html', 'utf8');
const trial = html.includes('name="ink-glass-trial"');
if (trial !== (process.argv[3] === '--trial-funnel') ||
    html.includes('name="local-ink-trial"')) {
  throw Error('Build and target differ. Use npm run build for Pages or npm run trial:funnel.');
}
const sw = await readFile('public/sw.bundled.js', 'utf8');
const array = label => JSON.parse(sw.match(new RegExp(
  '^const ' + label + ' = (.*);$', 'm'))[1]);
const pins = array('fileInfo');
const copies = new Map([
  ['index.html', 'public/index.bundled.html'],
  ['latest/index.html', 'public/index.bundled.html'],
  ['sw.js', 'public/sw.bundled.js'],
  ['manifest.webmanifest','public/manifest.webmanifest'],
  ['icon-192.png','public/icon-192.png'],
  ['icon-512.png','public/icon-512.png'],
  ['THIRD_PARTY_NOTICES.md','THIRD_PARTY_NOTICES.md'],
  ['notices/wllama-LICENSE','node_modules/@wllama/wllama/LICENCE'],
  ['notices/onnxruntime-LICENSE','pages-notices/ONNXRuntime-LICENSE'],
  ['notices/onnxruntime-ThirdPartyNotices.txt',
    'pages-notices/ONNXRuntime-ThirdPartyNotices.txt'],
  ['runtime/wasm/wllama.wasm','node_modules/@wllama/wllama/esm/wasm/wllama.wasm'],
  ['runtime/ort-wasm-simd-threaded.jsep.wasm',
    'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm'],
]);
const allowedFont = new RegExp('^fonts/(?:' +
  'lexica-|public-sans-|ibm-plex-|source-sans-|atkinson-next-|jetbrains-mono-|' +
  'lexend-|newsreader-|inconsolata-|cascadia-mono-' +
  ')[A-Za-z0-9.-]+/[A-Za-z0-9_.-]+(?:\\.woff2|\\.txt)$');
const allowedOffhand = new Set([
  'fonts/offhand/Offhand-Regular.woff2',
  'fonts/offhand/GUST-FONT-LICENSE.txt',
  'fonts/offhand-small-hint/OffhandSmallHint-Regular.woff2',
  'fonts/offhand-small-hint/Latin-Modern-license.txt',
  'fonts/offhand-small-hint/Offhand-notice.txt',
  'fonts/offhand-small-hint/PROVENANCE.txt',
]);
for (const [target,[source]] of [
  ...readingFontFiles, ...offhandFontFiles, ...optionalFontFiles,
]) {
  if (target !== 'fonts/PROVENANCE.txt' && !allowedOffhand.has(target) &&
      !allowedFont.test(target))
    throw Error('Unapproved public font path: '+target);
  if (source !== 'vendor/'+target)
    throw Error('Unexpected source for public font: '+target);
  copies.set(target,source);
}
for (const path of array('shellAssets')) {
  if (!copies.has(path)) {
    if (!/^assets\/[A-Za-z0-9_.-]+-[A-Z0-9]{8}\.js$/.test(path)) {
      throw Error('Non-public shell entry: ' + path);
    }
    copies.set(path, 'public/' + path);
  }
}
for (const path of array('runtimeAssets')) {
  // Bundled Linux files and ONNX model files are prepared on the
  // device or from a mirror; the Pages artifact carries only the
  // allowlisted runtime above.
  if (path.startsWith('linux/') || path.startsWith('onnx/')) continue;
  if (!path.startsWith('runtime/') || !copies.has(path))
    throw Error('Non-public runtime requested: ' + path);
}
for (const [target,source] of copies) {
  const bytes=await readFile(source);
  const pin=pins[target];
  if (pin&&(bytes.length!==pin.bytes ||
      (pin.hash&&createHash('sha256').update(bytes).digest('hex')!==pin.hash)))
    throw Error('Generated worker pin mismatch: ' + target);
  const destination=join(out,target);
  await mkdir(dirname(destination),{recursive:true});
  await copyFile(source,destination);
}
console.log('Allowlisted static artifact',copies.size,'files',
  (await readdir(out)).join(' '));
