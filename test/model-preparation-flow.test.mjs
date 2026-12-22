import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setImmediate } from 'node:timers/promises';
import { after, test } from 'node:test';
import { pathToFileURL } from 'node:url';
import { build } from 'esbuild';

// Exercise the app and its adapters; replace only browser/package boundaries.
const stubs = {
  './cold-press.mjs': '',
  '@wllama/wllama': `export const Wllama = globalThis.fixture.Wllama;
    export function ModelManager() {
      return new Wllama({default: ''}).modelManager;
    }`,
  './components/runtime-diagnostics-panel.ts': '',
  'onnxruntime-web/all': `export const env = {wasm: {}};
    export class Tensor {}
    export class InferenceSession {
      static async create() { fixture.calls.push('ONNX session created'); return {}; }
    }`,
  '@huggingface/tokenizers': 'export class Tokenizer { encode() { return {ids:[1]}; } }',
  './onnx-int4.js': 'export const createInt4Model = () => ({begin: fixture.begin});',
  '../onnx-export/k2-horizon-0.9b-int4/layout.json':
    'export default {weights: {}};',
  './components/workspace.ts': 'export function bindWorkspace() {}',
  './components/model-prepare-details.ts': '',
  './components/omp-session/trust-notice.ts': '',
  './transcript.js': `
    export const renderMessage = () => ({});
    export const renderThinking = () => ({update(){}, finish(){}});`,
  './generation.js': `
    export const trackGeneration = () => ({phase(){}, record(){}, update(){}, finish(){}});
    export const completeChat = (engine, {messages}) => {
      fixture.messages = messages;
      fixture.calls.push('Chat generation');
      return {choices:[{message:{content:'Answer'}}]};
    };`,
  './terminal-screen.js': `
    export const createTerminalScreen = () => ({
      connect(session){fixture.connected = session;},
      disconnect(){fixture.connected = undefined;}, dispose(){}});`,
  './components/terminal-boot-assets.js': `
    export const terminalInstalled = async () => true;
    export const loadTerminalBootAssets = () => fixture.bootAssets();`,
  './guest-terminal-transport.js': `
    export const openGuestTerminal = options => fixture.openGuest(options);`,
};
const { outputFiles: [bundle] } = await build({
  stdin: {
    contents: `import './public/app.js';
      export {generateONNX} from './public/onnx.js';
      export {captureONNXPreparationSource} from './public/onnx-prepare-source.js';
      export {prepareONNX} from './public/onnx-stage.js';
      export {PreparationRun} from './public/components/model-preparation.ts';`,
    resolveDir: process.cwd(),
  },
  bundle: true, write: false, platform: 'node', format: 'esm',
  define: {
    __OMP_CAPABILITIES__: '{"version":"omp-read-1","terminal":true}',
    __ONNX_FILES__: JSON.stringify(['tokenizer.json', 'tokenizer_config.json', 'model.onnx']
      .map(path => ({path, bytes: 2}))),
  },
  plugins: [{name: 'boundaries', setup(builder) {
    builder.onResolve({ filter: /.*/ }, ({ path }) => Object.hasOwn(stubs, path)
      ? {path, namespace: 'fixture'} : undefined);
    builder.onLoad({ filter: /.*/, namespace: 'fixture' }, ({ path }) =>
      ({contents: stubs[path]}));
  }}],
});
const temp = await mkdtemp(join(tmpdir(), 'model-preparation-'));
after(() => rm(temp, {recursive: true, force: true}));
const moduleURL = pathToFileURL(join(temp, 'app.mjs'));
await writeFile(moduleURL, bundle.text);

class Element extends EventTarget {
  textContent = '';
  value = '';
  dataset = {};
  style = {setProperty() {}};
  attributes = new Set();
  options = [{}];
  show() {}
  checkVisibility() { return !this.hidden; }
  closest(selector) {
    const dialog = this.doc.getElementById('settings-dialog');
    if (selector !== 'dialog[open]' || !dialog.open) return null;
    for (let node = this; node; node = node.parentElement) {
      if (node === dialog) return dialog;
    }
    return null;
  }
  getContext() { return null; }
  begin() { this.dataset.state = 'pressure'; }
  fit() { this.height = this.value.length; }
  reset() { this.dataset.state = 'rest'; }
  before(element) { this.parentElement.append(element); }
  prepend(element) {
    this.children.unshift(element);
    element.parentElement = this;
  }
  removeAttribute(name) { this.attributes.delete(name); }
  toggleAttribute(name, on) {
    if (on) this.attributes.add(name);
    else this.attributes.delete(name);
  }
  setAttribute(name) { this.attributes.add(name); }
  querySelector(selector) { return this.doc.querySelector(selector); }
  append(element) {
    this.children.push(element);
    element.parentElement = this;
  }
  replaceChildren() { this.children.length = 0; }
  focus() { this.doc.activeElement = this; }
  click() {
    if (!this.hidden && !this.disabled && !this.attributes.has('disabled')) {
      this.dispatchEvent(new Event('click'));
    }
  }
  constructor(doc) {
    super();
    this.doc = doc;
    this.children = [];
  }
}

function deferred() {
  let resolve;
  const promise = new Promise(done => { resolve = done; });
  return {promise, resolve};
}

const q4 = 'K2-Horizon-1B-Q4_K_M.gguf';
const q8 = 'K2-Horizon-1B-Q8_0.gguf';
const draft = '  Keep this exact draft.  ';
let instance = 0;

async function app(t) {
  const nodes = new Map();
  const doc = Object.assign(new EventTarget(), {
    baseURI: 'https://app.example.test/webllm/',
    querySelector(selector) {
      const id = /#([\w-]+)$/.exec(selector)?.[1] ?? selector;
      if (!nodes.has(id)) {
        const element = new Element(this);
        element.parentElement = new Element(this);
        nodes.set(id, element);
      }
      return nodes.get(id);
    },
    querySelectorAll(selector) { return [this.querySelector(selector)]; },
    getElementById(id) { return this.querySelector('#' + id); },
  });
  const node = id => doc.getElementById(id);
  for (const id of ['terminal-stop', 'stop-preparing',
    'prepare-feedback', 'retry-preparation', 'chat-prepare-model']) {
    node(id).hidden = true;
  }
  node('onnx-source').value = 'public';
  node('terminal-device').value = 'cpu';
  const runtimeMeta = doc.querySelector('meta[name="gguf-runtime-version"]');
  runtimeMeta.content = 'a'.repeat(64);
  const calls = [];
  const downloads = [];
  const loads = [];
  const saved = new Map();
  const fixture = {
    calls,
    cache: new Map(),
    Wllama: class {
      constructor({ default: url }) {
        this.kind = url.startsWith('blob:') ? 'terminal' : 'shared';
      }
      modelManager = {
        getModels: async () => [...saved.values()].filter(model =>
          model.validate() === 'valid'),
        downloadModel: async ({url}, options) => {
          const name = url.split('/').at(-1);
          const size = fixture.overrideDownloadBytes ?? (name === q4
            ? 666184064 : 1148614016);
          const model = {url, name, loraUrls: [], size,
            files: [{name: 'hash_' + name, size,
              metadata: {originalURL: url, originalSize: size}}],
            validate: () => size < 16 ? 'invalid' : 'valid'};
          downloads.push({name, signal: options.signal, kind: this.kind});
          options.progressCallback({loaded: 1, total: 2});
          await fixture.onDownload?.(downloads.length);
          saved.set(url, model);
          return model;
        },
        getModelOrDownload: async (options, config) => {
          calls.push('implicit model acquisition');
          return this.modelManager.downloadModel(options, config);
        },
      };
      async loadModel(model, options) {
        loads.push({name: model.name, kind: this.kind, options});
        await fixture.onLoad?.();
      }
      getChatTemplate() { return 'fixture'; }
      async exit() { calls.push(`released ${this.kind}`); }
    },
    bootAssets() {
      calls.push('Linux assets');
      return fixture.onBoot?.() ?? {};
    },
    openGuest(options) {
      calls.push('Linux guest');
      fixture.guest = options;
      const session = {
        write(input) { calls.push(`Linux input: ${input}`); },
        close() {
          calls.push('Linux closed');
          return fixture.onClose?.();
        },
      };
      return fixture.onGuest?.(session) ?? session;
    },
  };
  const storage = {getItem() { return null; }, setItem() {}};
  const globals = {
    location: new URL(doc.baseURI),
    matchMedia: () => ({matches: true}),
    document: doc, fixture, localStorage: storage, sessionStorage: storage,
    window: Object.assign(new EventTarget(), {
      isSecureContext: true, showDirectoryPicker() {},
      setInterval, clearInterval,
    }),
    caches: {open: async () => ({match: async key => {
      if (String(key).includes('wllama.wasm')) {
        calls.push('Terminal Wasm cache');
        if (!fixture.noWasm) return new Response(new Uint8Array([0]));
      }
      return fixture.cache.get(String(key))?.clone();
    }})},
    navigator: {gpu: {requestAdapter: async () => {
      calls.push('WebGPU adapter');
      return fixture.noAdapter ? null : {};
    }}, ml: {
      createContext() {
        if (fixture.allowONNX) return {};
        throw Error('Unprepared models must not initialize');
      },
    }, storage: {
      persist: async () => { calls.push('persist model'); },
    }},
    requestAnimationFrame: callback => setTimeout(callback, 0),
    cancelAnimationFrame: clearTimeout,
    fetch: async url => {
      calls.push(String(url));
      throw Error('Synthetic offline');
    },
  };
  for (const [key, value] of Object.entries(globals)) {
    const original = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {value, configurable: true});
    t.after(() => {
      if (original) Object.defineProperty(globalThis, key, original);
      else delete globalThis[key];
    });
  }
  const adapters = await import(`${moduleURL.href}?${++instance}`);
  function select(model, backend) {
    const event = new Event('runtime-picker-change');
    event.detail = {model: model.startsWith('k2-') || model.includes('/')
      ? model : '0.9B/1B-' + model, backend};
    node('webllm-runtime-picker').dispatchEvent(event);
  }
  async function showTerminal() {
    node('terminal-tab').click();
    const mode = new Event('change');
    Object.defineProperty(mode, 'target', {value: {value: 'linux'}});
    node('terminal-mode').dispatchEvent(mode);
    await until(() => !node('terminal-start').hidden, 'Linux start available');
    node('terminal-inference').open = true;
  }
  function send() {
    node('chat-form').dispatchEvent(new Event('submit', {cancelable: true}));
  }
  return {node, select, showTerminal, send, calls, downloads, loads, saved,
    fixture, ...adapters};
}

async function until(condition, label) {
  for (let step = 0; step < 100; step++) {
    if (condition()) return;
    await setImmediate();
    await new Promise(done => setTimeout(done, 1));
  }
  assert.ok(condition(), label);
}

test('Settings and Terminal share one explicit GGUF adapter', async t => {
  const a = await app(t);
  a.select('Q8_0', 'cpu');
  a.node('prepare-model').click();
  await until(() => a.node('prepare-status').dataset.receipt === 'done',
    'Q8 ready');
  const diagnostics = a.node('webllm-runtime-diagnostics').diagnostics;
  const before = diagnostics.snapshot().owners;
  assert.equal(before.chat.cachedModel, 'K2 Horizon 0.9B Q8');
  assert.equal(before.omp.phase, 'not-prepared');
  await a.showTerminal();
  a.node('terminal-prepare').click();
  await until(() => a.node('prepare-status').dataset.receipt === 'done',
    'Q4 attached');
  const after = diagnostics.snapshot().owners;
  assert.equal(after.omp.phase, 'ready');
  assert.equal(after.omp.loadedModel, 'K2 Horizon 0.9B Q4');
  assert.equal(after.chat.cachedModel, before.chat.cachedModel);
  assert.deepEqual(a.downloads.map(({name, kind}) => [name, kind]),
    [[q8, 'shared'], [q4, 'shared']]);
  a.node('terminal-tab').click();
  a.node('prompt').value = draft;
  a.send();
  await until(() => a.node('status').textContent === 'Generation complete.',
    'prepared Q8 generated');
  assert.equal(a.loads.at(-1).name, q8);
});

test('catalog size mismatch offers scoped recovery, not a cached Retry',
  async t => {
    const a = await app(t);
    a.select('Q4_K_M', 'cpu');
    a.fixture.overrideDownloadBytes = 42;
    a.node('prepare-model').click();
    const status = a.node('prepare-status');
    const retry = a.node('retry-preparation');
    await until(() => status.textContent.includes('expected 666184064 bytes'),
      'mismatch reported');
    assert.match(status.textContent, /found 42/);
    assert.match(status.textContent, /Origin Private File System/);
    assert.match(status.textContent, /remove only these entries/);
    assert.ok(status.textContent.includes('hash_' + q4));
    assert.ok(status.textContent.includes('__metadata__hash_' + q4));
    assert.match(status.textContent, /Choose another model or update/);
    assert.match(status.textContent, /Do not clear all site data/);
    assert.equal(status.dataset.receipt, undefined);
    assert.equal(retry.hidden, true);
    assert.equal(a.downloads.length, 1);
    const saved = [...a.saved.values()][0];

    a.node('prepare-model').click();
    await until(() => !a.node('prepare-model').disabled,
      'cached mismatch reported again');
    assert.match(status.textContent, /expected 666184064 bytes, found 42/);
    assert.equal(status.dataset.receipt, undefined);
    assert.equal(retry.hidden, true);
    assert.equal(a.downloads.length, 1);
    assert.equal([...a.saved.values()][0], saved);

    a.select('Q8_0', 'cpu');
    a.fixture.overrideDownloadBytes = undefined;
    a.fixture.onDownload = () => { throw Error('Test transfer failed'); };
    a.node('prepare-model').click();
    await until(() => !retry.hidden, 'transient failure offers Retry');
    assert.match(status.textContent, /Test transfer failed/);
    assert.equal(status.dataset.receipt, undefined);
    a.fixture.onDownload = undefined;
    retry.click();
    await until(() => status.dataset.receipt === 'done',
      'transient failure recovered');
    assert.deepEqual(a.downloads.map(({name}) => name), [q4, q8, q8]);
    assert.equal([...a.saved.values()][0], saved);
  });

test('a cold invalid short model does not offer an ineffective Retry',
  async t => {
    const a = await app(t);
    a.select('Q4_K_M', 'cpu');
    a.fixture.overrideDownloadBytes = 12;
    a.node('prepare-model').click();
    const status = a.node('prepare-status');
    await until(() => status.textContent.startsWith('Could not finish:'),
      'short model rejected');
    assert.match(status.textContent, /expected 666184064 bytes, found 12/);
    assert.equal(a.downloads.length, 1);
    assert.equal(a.node('retry-preparation').hidden, true);
    assert.equal(status.dataset.receipt, undefined);
    assert.equal([...a.saved.values()][0].validate(), 'invalid');
  });

test('Chat miss preserves its draft and offers explicit Prepare', async t => {
  const a = await app(t);
  a.select('Q8_0', 'cpu');
  a.node('prompt').value = draft;
  a.send();
  await until(() => !a.node('webllm-runtime-picker').disabled,
    'cache check finished');
  assert.equal(a.node('prompt').value, draft);
  assert.equal(a.node('conversation').children.length, 0);
  assert.match(a.node('status').textContent, /is not saved/);
  assert.equal(a.node('chat-prepare-model').hidden, false);
  a.node('chat-prepare-model').click();
  assert.equal(a.node('status').textContent, '');
  await until(() => a.node('prepare-status').dataset.receipt === 'done',
    'explicit Chat preparation finished');
  assert.deepEqual(a.downloads.map(({name, kind}) => [name, kind]),
    [[q8, 'shared']]);
  assert.equal(a.node('prepare-feedback').parentElement,
    a.node('chat-prepare-feedback'));
  assert.equal(a.node('prompt').value, draft);
  a.send();
  await until(() => a.node('status').textContent === 'Generation complete.',
    'prepared model used');
  assert.equal(a.loads[0].name, q8);
  assert.deepEqual(a.fixture.messages, [{role: 'user', content: draft.trim()}]);
  assert.equal(a.node('prompt').value, '');
});

test('Terminal rejects missing WASM or WebGPU before fetching Q4', async t => {
  for (const [flag, message] of [
    ['noWasm', /Synthetic offline/], ['noAdapter', /No WebGPU adapter/],
  ]) {
    await t.test(flag, async t => {
      const a = await app(t);
      await a.showTerminal();
      a.node('terminal-device').value = 'gpu';
      a.fixture[flag] = true;
      a.node('terminal-prepare').click();
      await until(() => !a.node('retry-preparation').hidden, 'preflight failed');
      assert.match(a.node('prepare-status').textContent, message);
      assert.deepEqual(a.downloads, []);
      a.fixture[flag] = false;
      a.calls.length = 0;
      a.fixture.onDownload = () => a.calls.push('Q4 transfer');
      a.node('retry-preparation').click();
      await until(() => a.node('prepare-status').dataset.receipt === 'done',
        'preflight retry attached');
      assert.equal(a.calls.filter(call => call === 'Terminal Wasm cache').length, 1);
      assert.ok(a.calls.indexOf('WebGPU adapter') < a.calls.indexOf('Q4 transfer'));
    });
  }
});

test('Chat or Terminal Retry keeps Stop and progress in open Settings', async t => {
  for (const surface of ['chat', 'terminal']) {
    await t.test(surface, async t => {
      const a = await app(t);
      if (surface === 'terminal') await a.showTerminal();
      else {
        a.select('Q4_K_M', 'cpu');
        a.node('prompt').value = draft;
        a.send();
        await until(() => !a.node('chat-prepare-model').hidden, 'Chat cache miss');
      }
      a.fixture.onDownload = () => { throw Error('Transfer failed'); };
      a.node(surface === 'chat' ? 'chat-prepare-model' : 'terminal-prepare').click();
      const retry = a.node('retry-preparation');
      await until(() => !retry.hidden, 'retry available');
      const dialog = a.node('settings-dialog');
      const slot = a.node('settings-prepare-feedback');
      const feedback = a.node('prepare-feedback');
      dialog.open = true;
      dialog.append(slot);
      slot.append(feedback);
      const transfer = deferred();
      a.fixture.onDownload = () => transfer.promise;
      try {
        retry.click();
        await until(() => a.downloads.length === 2, 'retry transferring');
        assert.ok(feedback.parentElement === slot, 'feedback stays in Settings');
        assert.equal(a.node('stop-preparing').hidden, false);
      } finally {
        a.node('stop-preparing').click();
        transfer.resolve();
        await until(() => a.node('prepare-status').textContent === 'Stopped.',
          'retry stopped');
      }
    });
  }
});

test('Chat cache misses are not inference failures', async t => {
  for (const [model, backend] of [['0.9B/1B-Q4_K_M', 'cpu'], ['k2-onnx', 'webnn']]) {
    await t.test(backend, async t => {
      const a = await app(t);
      a.select(model, backend);
      a.node('prompt').value = draft;
      a.send();
      await until(() => !a.node('chat-prepare-model').hidden, 'cache miss shown');
      const chat = a.node('webllm-runtime-diagnostics').diagnostics.snapshot().owners.chat;
      assert.equal(chat.phase, 'not-prepared');
      assert.equal(chat.errorClass, undefined);
      assert.equal(chat.timingsMs?.inference, undefined);
    });
  }
});

test('Terminal preparation reconciles Chat by its GGUF cache identity', async t => {
  for (const [model, matched] of [['Q4_K_M', true], ['Q8_0', false]]) {
    await t.test(model, async t => {
      const a = await app(t);
      a.select(model, 'cpu');
      a.node('prompt').value = draft;
      a.send();
      await until(() => !a.node('chat-prepare-model').hidden, 'Chat cache miss');
      await a.showTerminal();
      a.node('terminal-device').value = 'gpu'; // Same file even on another backend.
      a.node('terminal-prepare').click();
      await until(() => a.node('prepare-status').dataset.receipt === 'done',
        'Terminal cached Q4');
      a.node('terminal-tab').click();
      assert.equal(a.node('chat-prepare-model').hidden, matched);
      assert.equal(a.node('prompt').value, draft);
    });
  }
});

test('Matching Settings Prepare clears the stale Chat cache miss', async t => {
  const a = await app(t);
  a.select('Q8_0', 'cpu');
  a.node('prompt').value = draft;
  a.send();
  await until(() => !a.node('chat-prepare-model').hidden, 'Chat miss');
  assert.match(a.node('status').textContent, /is not saved/);
  a.node('prepare-model').click();
  await until(() => a.node('prepare-status').dataset.receipt === 'done',
    'Settings saved the matching model');
  assert.equal(a.node('status').textContent, '');
  assert.equal(a.node('chat-prepare-model').hidden, true);
  assert.equal(a.node('prompt').value, draft);
});

test('Retry labels the original selection and fresh Prepare uses the new one',
  async t => {
    const a = await app(t);
    a.select('Q8_0', 'cpu');
    a.fixture.onDownload = () => { throw Error('Test transfer failed'); };
    a.node('prepare-model').click();
    const retry = a.node('retry-preparation');
    await until(() => !retry.hidden, 'retry is visible');
    a.select('Q4_K_M', 'cpu');
    assert.match(retry.textContent, /Retry K2 Horizon 0\.9B Q8/);
    assert.match(retry.textContent, /CPU.*Hugging Face/);
    retry.click();
    await until(() => a.downloads.length === 2 && !retry.hidden,
      'original selection failed on retry');
    assert.equal(a.downloads[1].name, q8);
    a.fixture.onDownload = undefined;
    a.node('prepare-model').click();
    await until(() => a.node('prepare-status').dataset.receipt === 'done',
      'new selection was prepared');
    assert.equal(a.downloads[2].name, q4);
  });

test('Back to chat removes the failed Terminal retry', async t => {
  const a = await app(t);
  await a.showTerminal();
  a.fixture.onDownload = () => { throw Error('Transfer failed'); };
  a.node('terminal-prepare').click();
  await until(() => !a.node('retry-preparation').hidden, 'Terminal retry visible');
  a.node('terminal-tab').click();
  assert.equal(a.node('retry-preparation').hidden, true);
  assert.equal(a.node('prepare-feedback').hidden, true);
});

test('Terminal Retry replays Q4 and captured GPU, with a fresh reservation',
  async t => {
    const a = await app(t);
    await a.showTerminal();
    a.node('terminal-device').value = 'gpu';
    a.fixture.onDownload = count => {
      if (count === 1) throw Error('');
    };
    a.node('terminal-prepare').click();
    await until(() => !a.node('retry-preparation').hidden,
      'Terminal retry visible');
    assert.match(a.node('prepare-status').textContent,
      /The operation failed for an unrecognized reason/);
    const diagnostics = a.node('webllm-runtime-diagnostics').diagnostics;
    assert.equal(diagnostics.snapshot().owners.omp.phase, 'failed');
    assert.equal(diagnostics.snapshot().owners.chat.phase, 'idle');
    assert.equal(diagnostics.omp.preparationActive, false);
    assert.equal(a.node('prepare-feedback').parentElement,
      a.node('terminal-prepare-feedback'));
    a.select('Q8_0', 'cpu');
    a.node('terminal-device').value = 'cpu';
    a.node('retry-preparation').click();
    await until(() => a.node('prepare-status').dataset.receipt === 'done',
      'Terminal Retry succeeded');
    assert.equal(a.node('terminal-device').value, 'gpu');
    assert.equal(a.node('terminal-device').disabled, true);
    const [failed, retried] = a.downloads;
    assert.deepEqual(a.downloads.map(({name}) => name), [q4, q4]);
    assert.notEqual(retried.signal, failed.signal);
    assert.equal(a.loads[0].kind, 'terminal');
    assert.equal(Object.hasOwn(a.loads[0].options, 'n_gpu_layers'), false);
  });

test('Stop holds one owner and never attaches a late Terminal completion',
  async t => {
    const a = await app(t);
    await a.showTerminal();
    const loading = deferred();
    a.fixture.onLoad = () => loading.promise;
    a.node('terminal-prepare').click();
    await until(() => a.loads.length === 1, 'CPU attachment reached load');
    const stop = a.node('stop-preparing');
    assert.equal(stop.hidden, false);
    stop.click();
    a.node('prepare-model').click();
    assert.equal(a.downloads[0].signal.aborted, true);
    loading.resolve();
    await until(() => a.node('prepare-status').textContent === 'Stopped.',
      'late load reported stopped');
    assert.equal(a.loads[0].options.n_gpu_layers, 0);
    assert.equal(a.downloads.length, 1);
    assert.equal(a.node('prepare-status').dataset.receipt, undefined);
    assert.ok(a.calls.includes('released terminal'));
    a.node('terminal-start').click();
    await until(() => a.fixture.guest, 'Linux starts after stopped prep');
    assert.equal(a.fixture.guest.getModel(), undefined);
  });

test('Linux starts without a model and does not release a new Prepare owner',
  async t => {
    const a = await app(t);
    await a.showTerminal();
    a.node('terminal-start').click();
    await until(() => a.node('status').textContent === 'Linux is ready.',
      'Linux started');
    assert.deepEqual(a.calls, ['Linux assets', 'Linux guest']);
    assert.equal(a.fixture.guest.getModel(), undefined);
    assert.equal(a.node('prepare-model').disabled, true);
    assert.equal(a.node('terminal-prepare').disabled, false);
    const transfer = deferred();
    a.fixture.onDownload = () => transfer.promise;
    a.node('terminal-prepare').click();
    await until(() => a.downloads.length === 1, 'model started after Linux');
    a.node('terminal-stop').click();
    await until(() => a.node('terminal-stop').hidden, 'guest closed');
    assert.equal(a.node('prepare-model').disabled, true);
    transfer.resolve();
    await until(() => a.node('prepare-status').dataset.receipt === 'done',
      'independent preparation completed');
    assert.equal(a.node('prepare-model').disabled, false);
    a.node('terminal-start').click();
    await until(() => a.node('status').textContent === 'Linux is ready.',
      'Linux restarted');
    assert.equal(a.fixture.guest.getModel()?.kind, 'terminal');
  });

test('Linux blocks a saved Settings retry, not the Terminal Prepare action', async t => {
  const a = await app(t);
  a.select('Q4_K_M', 'cpu');
  a.fixture.onDownload = () => { throw new Error('Fixture transfer failed'); };
  a.node('prepare-model').click();
  const retry = a.node('retry-preparation');
  await until(() => !retry.hidden && !retry.attributes.has('disabled'), 'retry shown');

  await a.showTerminal();
  const boot = deferred();
  a.fixture.onBoot = () => boot.promise;
  try {
    a.node('terminal-start').click();
    assert.equal(a.node('prepare-model').disabled, true);
    assert.equal(retry.attributes.has('disabled'), true);
    retry.click();
    boot.resolve({});
    await until(() => a.fixture.connected, 'guest opened');
    assert.equal(retry.attributes.has('disabled'), true);
    assert.equal(a.node('terminal-prepare').disabled, false);
    assert.equal(a.downloads.length, 1);
    a.node('terminal-stop').click();
    await until(() => !retry.attributes.has('disabled'), 'retry restored');
    assert.equal(a.node('prepare-model').disabled, false);
  } finally {
    boot.resolve({});
  }
});

test('Chat keeps edits made while the submitted prompt is loading', async t => {
  const a = await app(t);
  a.select('Q4_K_M', 'cpu');
  a.node('prepare-model').click();
  await until(() => a.node('prepare-status').dataset.receipt === 'done', 'cached');
  const loading = deferred();
  a.fixture.onLoad = () => loading.promise;
  a.node('prompt').value = draft;
  a.send();
  await until(() => a.loads.length === 1, 'loading');
  a.node('prompt').value = 'Next draft';
  loading.resolve();
  await until(() => a.node('status').textContent === 'Generation complete.', 'complete');
  assert.deepEqual(a.fixture.messages, [{role: 'user', content: draft.trim()}]);
  assert.equal(a.node('prompt').value, 'Next draft');
});

test('Chat restores controls and displays a fallback for empty rejections', async t => {
  const a = await app(t);
  a.select('Q4_K_M', 'cpu');
  a.node('prepare-model').click();
  await until(() => a.node('prepare-status').dataset.receipt === 'done', 'cached');
  const send = a.node('chat-form').querySelector('button[type="submit"]');
  for (const reason of [new Error(''), null]) {
    a.fixture.onLoad = () => { throw reason; };
    a.node('prompt').value = draft;
    a.send();
    await until(() => a.node('status').textContent ===
      'The operation failed for an unrecognized reason.', 'fallback shown');
    assert.equal(send.disabled, false);
  }
  assert.equal(a.loads.length, 2);
});

test('INT4 Chat accepts the draft only after turn setup succeeds', async t => {
  const a = await app(t);
  a.fixture.allowONNX = true;
  const root = 'https://app.example.test/webllm/.onnx-cache/public/2/';
  for (const path of ['tokenizer.json', 'tokenizer_config.json']) {
    a.fixture.cache.set(root + path, new Response('{}'));
  }
  const chat = () => a.node('webllm-runtime-diagnostics').diagnostics.snapshot().owners.chat;
  const compile = deferred();
  let attempts = 0, disposed = 0;
  a.fixture.begin = async () => {
    if (++attempts === 1) throw Error('Cannot bind FP16 cache tensors');
    await compile.promise;
    return {
      capacity: 1024, rebuilt: true,
      async run() { throw Error('Prefill failed'); },
      dispose() { disposed++; },
    };
  };
  a.select('k2-onnx-int4', 'webnn');
  a.node('prompt').value = draft;
  a.send();
  await until(() => chat().phase === 'failed', 'setup failed');
  assert.equal(chat().failedDuring, 'loading');
  assert.equal(chat().timingsMs?.inference, undefined);
  assert.equal(a.node('prompt').value, draft);
  a.send();
  await until(() => attempts === 2, 'compiling');
  assert.equal(chat().phase, 'loading');
  assert.equal(a.node('prompt').value, draft);
  compile.resolve();
  await until(() => chat().phase === 'failed', 'prefill failed');
  assert.equal(chat().failedDuring, 'inference');
  assert.equal(a.node('prompt').value, '');
  assert.equal(attempts, 2);
  assert.equal(disposed, 1);
});

test('FP16 WebNN Chat misses without staging model files', async t => {
  const a = await app(t);
  await assert.rejects(a.generateONNX([], () => {}, () => {},
    new AbortController().signal, 'k2-onnx', 'webnn'),
  error => error.name === 'ModelNotPreparedError');
  assert.deepEqual(a.calls, []);
});

test('explicit ONNX preparation updates Chat diagnostics after a miss', async t => {
  const a = await app(t);
  const diagnostics = a.node('webllm-runtime-diagnostics').diagnostics;
  const chat = () => diagnostics.snapshot().owners.chat;
  a.select('k2-onnx', 'webnn');
  a.node('prompt').value = draft;
  a.send();
  await until(() => chat().phase === 'not-prepared', 'cold send missed');
  a.node('prepare-model').click();
  await until(() => !a.node('retry-preparation').hidden, 'offline prepare failed');
  assert.equal(chat().phase, 'failed');
  assert.equal(diagnostics.chat.preparationActive, false);

  const root = 'https://app.example.test/webllm/.onnx-cache/public/2/';
  for (const path of ['tokenizer.json', 'tokenizer_config.json', 'model.onnx']) {
    a.fixture.cache.set(root + path, new Response('{}'));
  }
  a.node('retry-preparation').click();
  await until(() => a.node('prepare-status').dataset.receipt === 'done', 'saved');
  assert.equal(chat().phase, 'cached');
  assert.equal(chat().errorClass, undefined);
  assert.ok(chat().savedModels.includes('K2 Horizon 0.9B FP16'));
  assert.equal(diagnostics.chat.preparationActive, false);
  assert.equal(a.node('prompt').value, draft);
});

test('warm FP16 WebNN keeps using its live session after cache eviction', async t => {
  const a = await app(t);
  a.fixture.allowONNX = true;
  const root = 'https://app.example.test/webllm/.onnx-cache/public/2/';
  a.fixture.cache.set(root + 'tokenizer.json', new Response('{}'));
  a.fixture.cache.set(root + 'tokenizer_config.json', new Response('{}'));
  a.fixture.cache.set(root + 'model.onnx', new Response('{}'));
  const loaded = new Error('stop after load');
  const turn = () => a.generateONNX([], () => {}, () => {},
    new AbortController().signal, 'k2-onnx', 'webnn', () => { throw loaded; });
  await assert.rejects(turn(), loaded);
  a.fixture.cache.clear();
  await assert.rejects(turn(), loaded);
  assert.equal(a.calls.filter(call => call === 'ONNX session created').length, 1);
});

test('ONNX preparation retains its mirror when preferences change',
  async t => {
    const a = await app(t);
    const mode = a.node('onnx-source');
    const mirror = a.node('onnx-mirror');
    mode.value = 'mirror';
    mode.dispatchEvent(new Event('change'));
    mirror.value = 'https://original.example.test/model';
    const captured = a.captureONNXPreparationSource('k2-onnx');
    const attempt = () => a.prepareONNX(new a.PreparationRun({
      model: 'K2 FP16', runtime: 'WebNN', source: 'Mirror',
    }, 'Opening preparation'), new AbortController().signal,
    'k2-onnx', captured);
    await assert.rejects(attempt, /Synthetic offline/);
    mirror.value = 'https://different.example.test/model';
    mirror.dispatchEvent(new Event('input'));
    await assert.rejects(attempt, /Synthetic offline/);
    assert.ok(a.calls.length >= 2);
    assert.ok(a.calls.every(url => url.startsWith('https://original.example.test/model/')));
  });

test('Linux can start while optional Terminal model download is held',
  async t => {
    const a = await app(t);
    await a.showTerminal();
    assert.equal(a.node('terminal-start').disabled ?? false, false);
    const transfer = deferred();
    a.fixture.onDownload = () => transfer.promise;
    try {
      a.node('terminal-prepare').click();
      await until(() => a.downloads.length === 1, 'model download held');
      const diagnostics = a.node('webllm-runtime-diagnostics').diagnostics;
      assert.equal(diagnostics.omp.preparationActive, true);
      a.node('terminal-start').click();
      assert.equal(a.node('terminal-start').disabled, false,
        'starting Linux remains available during model preparation');
      await until(() => a.fixture.guest, 'Linux starts before model resolves');
      assert.equal(a.fixture.guest.getModel(), undefined);
      assert.equal(a.node('status').textContent, 'Linux is ready.');
      assert.equal(a.node('prepare-status').dataset.receipt, undefined);
      a.node('terminal-start').click();
      assert.equal(a.calls.filter(call => call === 'Linux guest').length, 1);
      a.fixture.connected.write('pwd');
      assert.ok(a.calls.includes('Linux input: pwd'));
    } finally {
      transfer.resolve();
      await until(() => a.node('prepare-status').dataset.receipt === 'done',
        'model preparation drained');
    }
    assert.equal(a.fixture.guest.getModel()?.kind, 'terminal');
    const diagnostics = a.node('webllm-runtime-diagnostics').diagnostics;
    assert.equal(diagnostics.omp.preparationActive, false);
    assert.equal(diagnostics.snapshot().owners.omp.phase, 'ready');
    assert.equal(diagnostics.snapshot().owners.omp.errorClass, undefined);
  });

test('stopping a pending Linux boot does not release its model owner',
  async t => {
    const a = await app(t);
    await a.showTerminal();
    const boot = deferred();
    const transfer = deferred();
    a.fixture.onBoot = () => boot.promise;
    a.fixture.onDownload = () => transfer.promise;
    try {
      a.node('terminal-start').click();
      a.node('terminal-prepare').click();
      await until(() => a.downloads.length === 1, 'model started during boot');
      a.node('terminal-stop').click();
      await setImmediate();
      a.node('terminal-start').click();
      a.node('prepare-model').click();
      await setImmediate();
      assert.equal(a.calls.filter(call => call === 'Linux assets').length, 1);
      assert.equal(a.calls.filter(call => call === 'Linux guest').length, 0);
      assert.equal(a.fixture.connected, undefined);
      assert.equal(a.downloads.length, 1);
      assert.equal(a.downloads[0].signal.aborted, false);
      boot.resolve({});
      await until(() => a.node('terminal-stop').hidden, 'boot teardown settled');
      assert.equal(a.calls.filter(call => call === 'Linux guest').length, 0);
      assert.equal(a.fixture.connected, undefined);
      assert.equal(a.node('prepare-model').disabled, true);
      assert.equal(a.downloads[0].signal.aborted, false);
    } finally {
      boot.resolve({});
      transfer.resolve();
      await until(() => a.node('prepare-status').dataset.receipt === 'done',
        'model preparation completed');
    }
    assert.equal(a.node('prepare-model').disabled, false);
    a.node('terminal-start').click();
    await until(() => a.fixture.connected, 'new Linux guest connected');
    assert.equal(a.calls.filter(call => call === 'Linux guest').length, 1);
    assert.equal(a.fixture.guest.getModel()?.kind, 'terminal');
  });

test('stopping while guest transport starts waits for its late session',
  async t => {
    const a = await app(t);
    await a.showTerminal();
    const opening = deferred();
    const closing = deferred();
    let firstSession;
    a.fixture.onGuest = session => {
      firstSession = session;
      return opening.promise;
    };
    a.fixture.onClose = () => closing.promise;
    try {
      a.node('terminal-start').click();
      await until(() => firstSession, 'guest transport started');
      const firstGuest = a.fixture.guest;
      a.node('terminal-stop').click();
      await setImmediate();
      a.node('terminal-start').click();
      await setImmediate();
      assert.equal(a.calls.filter(call => call === 'Linux guest').length, 1);
      assert.equal(a.fixture.connected, undefined);
      assert.equal(firstGuest.signal.aborted, true);

      opening.resolve(firstSession);
      await until(() => a.calls.includes('Linux closed'), 'late guest closing');
      assert.equal(a.calls.filter(call => call === 'Linux guest').length, 1);
      assert.equal(a.fixture.connected, undefined);
      await setImmediate();
      a.node('terminal-start').click();
      await setImmediate();
      assert.equal(a.calls.filter(call => call === 'Linux guest').length, 1);
      assert.equal(a.fixture.connected, undefined);
      closing.resolve();
      await until(() => a.node('terminal-stop').hidden, 'late guest closed');
      a.fixture.onGuest = undefined;
      a.fixture.onClose = undefined;
      a.node('terminal-start').click();
      await until(() => a.fixture.connected, 'replacement guest connected');
      assert.equal(a.calls.filter(call => call === 'Linux guest').length, 2);
      assert.notEqual(a.fixture.guest, firstGuest);
      assert.notEqual(a.fixture.connected, firstSession);
    } finally {
      opening.resolve(firstSession);
      closing.resolve();
    }
  });

test('guest teardown prevents Chat generation until the guest has closed',
  async t => {
    const a = await app(t);
    a.select('Q4_K_M', 'cpu');
    await a.showTerminal();
    a.node('terminal-prepare').click();
    await until(() => a.node('prepare-status').dataset.receipt === 'done',
      'terminal model prepared');
    a.node('terminal-start').click();
    await until(() => a.fixture.connected, 'Linux connected');
    const close = deferred();
    a.fixture.onClose = () => close.promise;
    try {
      a.node('terminal-stop').click();
      await until(() => a.calls.includes('Linux closed'), 'teardown started');
      a.node('terminal-tab').click();
      a.node('prompt').value = draft;
      a.send();
      assert.equal(a.node('terminal-tab').disabled, true);
      assert.equal(a.calls.filter(call => call === 'Chat generation').length,
        0);
    } finally {
      close.resolve();
      await until(() => a.node('terminal-stop').hidden, 'teardown completed');
    }
    a.node('terminal-tab').click();
    a.send();
    await until(() => a.node('status').textContent === 'Generation complete.',
      'Chat generated after teardown');
    assert.equal(a.calls.filter(call => call === 'Chat generation').length, 1);
  });

test('changing the ONNX source invalidates the previous Chat miss', async t => {
  const a = await app(t);
  a.select('k2-onnx', 'webnn');
  a.node('prompt').value = draft;
  a.send();
  await until(() => !a.node('chat-prepare-model').hidden, 'Chat miss');
  a.node('onnx-source').value = 'mirror';
  a.node('onnx-source').dispatchEvent(new Event('change'));
  assert.equal(a.node('chat-prepare-model').hidden, true);
  assert.equal(a.node('status').textContent, '');
  assert.equal(a.node('prompt').value, draft);
});
