import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import {
  readReadingFont, saveReadingFont,
} from '../public/components/reading-font-pref.ts';
import {
  readMonoFont, saveMonoFont,
} from '../public/components/mono-font-pref.ts';
import { shellFiles } from '../shell-files.mjs';

test('reading and mono preferences restore only their own saved choices', t => {
  const saved = new Map();
  t.mock.getter(globalThis, 'localStorage', () => ({
    getItem: key => saved.get(key) ?? null,
    setItem: (key, value) => { saved.set(key, value); },
  }));
  assert.equal(readReadingFont(), 'lexica');
  assert.equal(readMonoFont(), 'system');
  saveMonoFont('jetbrains-mono');
  for (const choice of ['lexica', 'system', 'public-sans', 'ibm-plex-sans', 'source-sans-3',
    'atkinson-next']) {
    saveReadingFont(choice);
    assert.equal(readReadingFont(), choice);
    assert.equal(readMonoFont(), 'jetbrains-mono');
  }
  saveMonoFont('ibm-plex-mono');
  assert.equal(readMonoFont(), 'ibm-plex-mono');
  assert.equal(readReadingFont(), 'atkinson-next');
  saved.set('webllm-reading-font', 'jetbrains-mono');
  saved.set('webllm-mono-font', 'ibm-plex-sans');
  assert.equal(readReadingFont(), 'lexica');
  assert.equal(readMonoFont(), 'system');
  saveReadingFont('public-sans');
  saveMonoFont('ibm-plex-mono');
  saveReadingFont('system');
  assert.equal(readMonoFont(), 'ibm-plex-mono');
  saveMonoFont('system');
  assert.equal(readingAndMono().join('/'), 'system/system');

  function readingAndMono() { return [readReadingFont(), readMonoFont()]; }
});

test('blocked storage keeps Lexica for prose and System for code', t => {
  t.mock.getter(globalThis, 'localStorage', () => {
    throw new DOMException('Storage is blocked', 'SecurityError');
  });
  assert.equal(readReadingFont(), 'lexica');
  assert.equal(readMonoFont(), 'system');
});

test('an updated shell serves the opt-in faces and licenses offline',
  async () => {
    const scope = 'https://webllm.test/wllama/';
    const release = 'updated';
    const html = `<meta name="offline-release" content="${release}">`;
    const files = new Map(await Promise.all(shellFiles.map(
      async ([path, src]) =>
        [path, await readFile(new URL('../' + src, import.meta.url))],
    )));
    const fileInfo = Object.fromEntries([...files].map(([path, bytes]) =>
      [path, { bytes: bytes.length,
        hash: createHash('sha256').update(bytes).digest('hex') }]));
    const stores = new Map();
    const handlers = new Map();
    const open = async name => {
      if (!stores.has(name)) stores.set(name, new Map());
      const cache = stores.get(name);
      return {
        match: async url => cache.get(String(url))?.clone(),
        put: async (url, response) => cache.set(String(url), response),
        keys: async () => [...cache.keys()].map(url => ({ url })),
      };
    };
    let offline = false;
    const fetchFromOrigin = async url => {
      if (offline) throw new Error('app origin unavailable');
      const path = String(url).slice(scope.length);
      const body = path ? files.get(path) : html;
      const type = path.endsWith('.woff2') ? 'font/woff2' : 'text/plain';
      return new Response(body, {
        status: body === undefined ? 404 : 200,
        headers: { 'Content-Type': type },
      });
    };
    const source = await readFile(new URL('../public/sw.js', import.meta.url));
    runInNewContext(source.toString(), {
      release, shellAssets: [...files.keys()], fileInfo, runtimeAssets: [],
      AbortController, Blob, Headers, Response, URL, crypto,
      setTimeout, clearTimeout, fetch: fetchFromOrigin,
      caches: {
        open, keys: async () => [...stores.keys()],
        match: async (url, { cacheName }) => (await open(cacheName)).match(url),
      },
      self: {
        registration: { scope, active: {} },
        location: new URL(scope),
        clients: { matchAll: async () => [] },
        skipWaiting: async () => {},
        addEventListener: (event, handle) => handlers.set(event, handle),
      },
    });
    let installed;
    handlers.get('install')({ waitUntil: promise => { installed = promise; } });
    await installed;
    offline = true;
    const paths = [
      ...['Regular', 'Bold', 'Italic', 'BoldItalic'].flatMap(face => [
        `lexica-1.0/LexicaUltralegible-${face}.woff2`,
        `public-sans-2.001/PublicSans-${face}.woff2`,
        `ibm-plex-sans-1.3.6/IBMPlexSans-${face}-Latin1.woff2`,
      ]),
      ...['Regular', 'Bold'].flatMap(face => [
        `ibm-plex-mono-2.5.0/IBMPlexMono-${face}.woff2`,
        `jetbrains-mono-2.304/JetBrainsMono-${face}.woff2`,
      ]),
      'source-sans-3-3.052R/SourceSans3-Regular.ttf.woff2',
      'atkinson-next-7925f50/AtkinsonHyperlegibleNext-Regular.woff2',
      ...['lexica-1.0', 'public-sans-2.001', 'ibm-plex-sans-1.3.6',
        'ibm-plex-mono-2.5.0', 'jetbrains-mono-2.304',
        'source-sans-3-3.052R', 'atkinson-next-7925f50']
        .map(directory => `${directory}/OFL.txt`),
    ];
    for (const file of paths) {
      const path = `fonts/${file}`;
      let cached;
      handlers.get('fetch')({
        request: new Request(scope + path),
        respondWith: promise => { cached = promise; },
      });
      const response = await cached;
      const font = path.endsWith('.woff2');
      assert.equal(response?.headers.get('content-type'),
        font ? 'font/woff2' : 'text/plain', path);
      const bytes = Buffer.from(await response.arrayBuffer());
      if (font) assert.equal(bytes.toString('ascii', 0, 4), 'wOF2', path);
      else assert.match(bytes.toString('utf8'), /SIL OPEN FONT LICENSE/i, path);
      assert.deepEqual(bytes, files.get(path), path);
    }
  });
