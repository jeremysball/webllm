import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  copyFile, mkdir, mkdtemp, readFile, rm, symlink, writeFile,
} from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { shellFiles } from '../shell-files.mjs';
import {
  monoFamilies, readMonoFont, saveMonoFont,
} from '../public/components/mono-font-pref.ts';
import {
  readingFonts, readReadingFont, saveReadingFont,
} from '../public/components/reading-font-pref.ts';
import {
  readOffhandFont, saveOffhandFont,
} from '../public/components/offhand-font-pref.ts';
import { optionalFonts } from '../public/components/typography-catalog.ts';

const base = 'fonts/offhand/Offhand-Regular.woff2';
const hint = 'fonts/offhand-small-hint/OffhandSmallHint-Regular.woff2';
const license = 'fonts/offhand/GUST-FONT-LICENSE.txt';
const faces = {
  [base]: '2652aefe0cd37bec998d5c95cb73d9e1f2f1185e04cf3e622eb6a94e0a65f68e',
  [hint]: 'a752c5146087bfad7a9d73dee3e0248b362b788dc26bd8b8267b982e8766a32b',
};
const optionalFaces = Object.values(optionalFonts)
  .flatMap(font => font.files.map(file => file.path));

const packager = 'scripts/package-pages.mjs';
const manifest = 'shell-files.mjs';
const repo = path => new URL('../' + path, import.meta.url);

async function fixture(t) {
  const cwd = await mkdtemp(join(tmpdir(), 'webllm-font-export.'));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  await mkdir(join(cwd, 'scripts'));
  await copyFile(repo(packager), join(cwd, packager));
  await copyFile(repo(manifest), join(cwd, manifest));
  await symlink(repo('vendor/'), join(cwd, 'vendor'));
  // Only non-font release inputs are stand-ins, so this needs no bundle.
  for (const path of [
    'public/index.bundled.html', 'public/manifest.webmanifest',
    'public/icon-192.png', 'public/icon-512.png', 'THIRD_PARTY_NOTICES.md',
    'pages-notices/ONNXRuntime-LICENSE',
    'pages-notices/ONNXRuntime-ThirdPartyNotices.txt',
    'node_modules/@wllama/wllama/LICENCE',
    'node_modules/@wllama/wllama/esm/wasm/wllama.wasm',
    'node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.jsep.wasm',
  ]) {
    await mkdir(dirname(join(cwd, path)), { recursive: true });
    await writeFile(join(cwd, path), '');
  }
  const shell = shellFiles.map(([target]) => target);
  await writeFile(join(cwd, 'public/sw.bundled.js'), [
    'const fileInfo = {};',
    `const shellAssets = ${JSON.stringify(shell)};`,
    'const runtimeAssets = [];',
  ].join('\n'));
  return cwd;
}

function pack(cwd, output) {
  const result = spawnSync(process.execPath, [packager, output], {
    cwd, encoding: 'utf8', timeout: 5000,
  });
  if (result.error) throw result.error;
  return result;
}

test('Pages ships both exact Offhand faces and the shell saves them',
  async t => {
    const cwd = await fixture(t);
    const { status, stderr } = pack(cwd, 'site');
    assert.equal(status, 0, stderr);
    const shell = new Map(shellFiles);
    for (const path of [base, hint, license]) {
      assert.equal(shell.get(path), 'vendor/' + path);
    }
    for (const [path, expected] of Object.entries(faces)) {
      const bytes = await readFile(join(cwd, 'site', path));
      assert.equal(createHash('sha256').update(bytes).digest('hex'), expected);
    }
    const text = await readFile(join(cwd, 'site', license), 'utf8');
    assert.match(text, /LaTeX Project Public License/);
    for (const path of optionalFaces) {
      assert.equal(shell.has(path), false, path);
      const published = await readFile(join(cwd, 'site', path));
      assert.deepEqual(published, await readFile(repo('vendor/' + path)));
    }
  });

test('Pages rejects extra Offhand names and mismatched sources',
  async t => {
    const cwd = await fixture(t);
    for (const [i, [target, source, error]] of [
      ['fonts/offhand/extra.woff2', 'vendor/fonts/offhand/extra.woff2',
        /Unapproved public font path/],
      [hint.toLowerCase(), 'vendor/' + hint.toLowerCase(),
        /Unapproved public font path/],
      [hint, 'vendor/' + base, /Unexpected source for public font/],
    ].entries()) {
      const entries = JSON.stringify([[target, [source, 'font/woff2']]]);
      await writeFile(join(cwd, manifest), [
        'export const readingFontFiles = [];',
        'export const optionalFontFiles = [];',
        `export const offhandFontFiles = ${entries};`,
      ].join('\n'));
      const { status, stderr } = pack(cwd, `rejected-${i}`);
      assert.equal(status, 1, stderr);
      assert.match(stderr, error);
      assert.ok(stderr.includes(target), stderr);
    }
  });

test('Offhand opt-in is independent of Reading and Code / Terminal', t => {
  const descriptor = Object.getOwnPropertyDescriptor(globalThis,
    'localStorage');
  const data = new Map();
  const storage = {
    getItem: key => data.get(key) ?? null,
    setItem: (key, value) => data.set(key, value),
  };
  Object.defineProperty(globalThis, 'localStorage', {
    configurable: true, value: storage,
  });
  t.after(() => {
    if (descriptor) {
      Object.defineProperty(globalThis, 'localStorage', descriptor);
    } else {
      delete globalThis.localStorage;
    }
  });
  assert.equal(readOffhandFont(), 'regular');
  assert.equal(readReadingFont(), 'lexica');
  assert.equal(readMonoFont(), 'system');
  saveReadingFont('newsreader');
  saveMonoFont('jetbrains-mono');
  saveOffhandFont('small-hint');
  assert.equal(readOffhandFont(), 'small-hint');
  assert.equal(readReadingFont(), 'newsreader');
  assert.equal(readMonoFont(), 'jetbrains-mono');
  saveOffhandFont('regular');
  assert.equal(data.get('webllm-offhand-font'), 'regular');
  storage.setItem('webllm-offhand-font', 'unknown');
  assert.equal(readOffhandFont(), 'regular');
  Object.defineProperty(globalThis, 'localStorage', {
    get() { throw new Error('Storage is blocked'); },
  });
  saveOffhandFont('small-hint');
  assert.equal(readOffhandFont(), 'regular');
});

test('Reading and Code / Terminal keep their existing choices', () => {
  assert.deepEqual(Object.keys(readingFonts), [
    'lexica', 'system', 'ibm-plex-sans', 'source-sans-3', 'atkinson-next',
    'public-sans', 'lexend', 'newsreader',
  ]);
  assert.deepEqual(Object.keys(monoFamilies), [
    'ibm-plex-mono', 'jetbrains-mono', 'inconsolata', 'cascadia-mono',
  ]);
  assert.deepEqual(Object.keys(optionalFonts), [
    'lexend', 'newsreader', 'inconsolata', 'cascadia-mono',
  ]);
});
