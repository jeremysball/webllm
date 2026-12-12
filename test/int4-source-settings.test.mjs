import assert from 'node:assert/strict';
import test from 'node:test';
import { build } from 'esbuild';

const {outputFiles: [bundle]} = await build({
  stdin: {resolveDir: process.cwd(), contents: `
    import './public/components/int4-source-settings.ts';
    export {readInt4PackSource, saveInt4PackSource}
      from './public/components/int4-pack-preference.ts';
  `},
  bundle: true, write: false, platform: 'node', format: 'esm',
});
const moduleURL = `data:text/javascript;base64,${Buffer.from(bundle.contents)
  .toString('base64')}`;

function form(source, prefix = '') {
  const data = new FormData();
  data.set('source', source);
  data.set('prefix', prefix);
  return data;
}

function storage() {
  const values = new Map();
  return {
    values,
    open: () => ({
      getItem: key => values.get(key) ?? null,
      setItem: (key, value) => values.set(key, value),
    }),
  };
}

function setupLocation(t) {
  const previous = Object.getOwnPropertyDescriptor(globalThis, 'location');
  Object.defineProperty(globalThis, 'location', {
    configurable: true, value: {origin: 'https://app.example'},
  });
  t.after(() => previous ? Object.defineProperty(globalThis, 'location', previous)
    : Reflect.deleteProperty(globalThis, 'location'));
}

function text(template) {
  return template.strings.reduce((output, part, index) => {
    const value = template.values[index];
    return output + part + (value?.strings ? text(value)
      : typeof value === 'string' ? value : '');
  }, '').replace(/\s+/g, ' ');
}

test('Settings shows the effective INT4 preparation source without fetching', async t => {
  setupLocation(t);
  const fetch = t.mock.method(globalThis, 'fetch', async () => {
    throw new Error('INT4 source settings must not fetch');
  });
  const {saveInt4PackSource} = await import(moduleURL);
  const {open, values} = storage();
  values.set('webllm-package-source', 'https://unapproved.example/pack/');
  const window = Object.getOwnPropertyDescriptor(globalThis, 'window');
  Object.defineProperty(globalThis, 'window', {
    configurable: true, value: {localStorage: open()},
  });
  t.after(() => window ? Object.defineProperty(globalThis, 'window', window)
    : Reflect.deleteProperty(globalThis, 'window'));
  const Settings = customElements.get('webllm-int4-source-settings');
  const panel = new Settings();
  // Exercise the Lit lifecycle and template without committing DOM in Node.
  t.mock.method(panel, 'scheduleUpdate', () => {});
  panel.connectedCallback();
  const initial = text(panel.render());
  assert.match(initial, /Selected source: GitHub \(pinned release\)/);
  assert.match(initial, /only to Prepare model for the prepacked INT4 model/);
  assert.doesNotMatch(initial, /unapproved.example|Local Import/);
  panel.disconnectedCallback();

  saveInt4PackSource(form('https', 'https://mirror.example/releases'), open);
  panel.connectedCallback();
  const restored = text(panel.render());
  assert.match(restored, /Selected source: https:\/\/mirror\.example\/releases\//);
  assert.equal(fetch.mock.callCount(), 0);
  panel.disconnectedCallback();
});

test('only the chosen INT4 approval is saved, not version or pins', async t => {
  setupLocation(t);
  const {readInt4PackSource, saveInt4PackSource} = await import(moduleURL);
  const {open, values} = storage();
  const data = form('https', 'https://mirror.example/releases');
  data.set('version', 'unapproved-runtime');
  data.set('sha256', 'unapproved-pin');
  saveInt4PackSource(data, open);
  assert.deepEqual(readInt4PackSource(open).preference, {
    kind: 'https', prefix: 'https://mirror.example/releases/',
  });
  assert.deepEqual([...values.values()], ['https://mirror.example/releases/']);

  saveInt4PackSource(form('github', 'https://127.0.0.1/private/'), open);
  assert.deepEqual(readInt4PackSource(open).preference, {kind: 'github'});
  assert.deepEqual([...values.values()], ['github']);
});

test('invalid or unsaved directories cannot replace a mirror approval', async t => {
  setupLocation(t);
  const {readInt4PackSource, saveInt4PackSource} = await import(moduleURL);
  const {open, values} = storage();
  const approved = 'https://mirror.example/releases/';
  saveInt4PackSource(form('https', approved), open);
  for (const data of [new FormData(), form('import'), form('https'),
    form('https', 'https://app.example/pack/'),
    form('https', 'https://user@mirror.example/releases/'),
    form('https', 'https://mirror.example/releases/?token=secret')]) {
    const result = saveInt4PackSource(data, open);
    assert.match(result.message, /Choose GitHub/);
    assert.equal(result.preference, undefined);
    assert.deepEqual(readInt4PackSource(open).preference,
      {kind: 'https', prefix: approved});
  }
  const blocked = () => { throw new Error('Storage blocked'); };
  assert.match(readInt4PackSource(blocked).message, /storage is unavailable/);
  const result = saveInt4PackSource(form('github'), blocked);
  assert.match(result.message, /not saved/i);
  assert.equal(result.preference, undefined);
  const [key] = values.keys();
  values.set(key, '{"kind":"github","prefix":"https://127.0.0.1/"}');
  assert.match(readInt4PackSource(open).message, /invalid/);
  assert.equal(readInt4PackSource(open).preference, undefined);
});
