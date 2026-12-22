import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {build} from 'esbuild';
import {PreparationRun} from '../public/components/model-preparation.ts';
import {packedGitHubRef} from '../public/onnx-source.js';

const version = 'k2-horizon-09b-int4-v1';
const github = 'https://raw.githubusercontent.com/jeremysball/webllm-int4-assets/' +
  packedGitHubRef + '/' + version + '/';
const mirror = 'https://mirror.example/pack/';
const preferenceKey = 'k2-int4-packed-source-v1';
const projection = 'model.a.weight';
const share = 'tokenizer.json';
const large = 'model.embed.weight';
const rangeBytes = 4 * 1024 * 1024;
const hash = (data, encoding = 'hex') =>
  createHash('sha256').update(data).digest(encoding);
const bodies = new Map([
  [projection + '.q4', Buffer.from('88888888888888888888888888888888003c', 'hex')],
  [share, Buffer.from('{}\n')],
  [large, Buffer.alloc(rangeBytes + 1, 42)],
]);
const pin = (path, data) => ({path, bytes: data.length, sha256: hash(data)});
const files = Array.from(bodies, ([path, data]) => ({...pin(path, data),
  kind: path.endsWith('.q4') ? 'projection' : 'common'}));
const [weight, common] = files;
const manifest = {schema: 1, version, checkpoint: 'synthetic', files};
const parts = Array.from(bodies.get(share), (byte, i) => {
  const path = `${share}.part-0${i + 1}`;
  const data = Buffer.from([byte]);
  bodies.set(path, data);
  return pin(path, data);
});
const transport = {schema: 1, version, split: [{...common, parts}]};
bodies.set('manifest.json', Buffer.from(JSON.stringify(manifest)));
bodies.set('transport.json', Buffer.from(JSON.stringify(transport) + '\n'));
const checkpoint = Buffer.alloc(64);
const blockBytes = 32;
const blockHash = hash(checkpoint.subarray(0, blockBytes), 'base64');
const fixtures = {
  'layout.json': {weights: {[projection]: [1, 32, weight.sha256]}},
  'k2-packed-manifest.json': manifest,
  'k2-packed-transport.json': transport,
  'k2-tensors.json': {total: checkpoint.length, block: blockBytes,
    tensors: {[projection]: [0, checkpoint.length, [blockHash, blockHash]]}},
};
const modelFiles = [{path: projection, bytes: 64}, ...files.slice(1)];

// Import the real Prepare and inference entry points, without native runtimes.
const {outputFiles: [bundle]} = await build({
  stdin: {resolveDir: process.cwd(), contents: `
    export {prepareONNX} from './public/onnx-stage.js';
    export {generateONNX} from './public/onnx.js';
    export {captureONNXPreparationSource} from './public/onnx-prepare-source.js';
    export {selectedONNXSource, onnxCacheKey} from './public/onnx-source.js';
    import {hasSavedInt4Pack} from './public/components/int4-pack-cache.ts';
    import {onnxCacheKey} from './public/onnx-source.js';
    export const checkPack = () => hasSavedInt4Pack(onnxCacheKey);
  `}, bundle: true, write: false, format: 'esm', platform: 'node',
  define: {__ONNX_FILES__: JSON.stringify(modelFiles)},
  plugins: [{name: 'small-pinned-pack', setup(b) {
    b.onResolve({filter: /(?:layout|k2-packed-manifest|k2-packed-transport|k2-tensors)\.json$/},
      a => ({path: a.path.split('/').at(-1), namespace: 'fixture'}));
    b.onResolve({filter: /^(onnxruntime-web\/all|@huggingface\/tokenizers)$/},
      a => ({path: a.path, namespace: 'runtime'}));
    b.onLoad({filter: /.*/, namespace: 'fixture'}, a => ({
      contents: JSON.stringify(fixtures[a.path]), loader: 'json',
    }));
    b.onLoad({filter: /.*/, namespace: 'runtime'}, () => ({
      contents: 'export const env = {wasm: {}}; export class Tokenizer {} ' +
        'export class Tensor {} export class InferenceSession {}',
    }));
  }}],
});
const moduleURL = 'data:text/javascript;base64,' +
  Buffer.from(bundle.contents).toString('base64');

function environment(t, {preference = null, provider = github, corrupt,
  mode = 'public', responseURL, checkpointBody} = {}) {
  const stored = new Map(preference === null ? [] : [[preferenceKey, preference]]);
  const controls = mode === 'public' ? {} : {
    '#onnx-source': {value: mode, addEventListener() {}},
    '#onnx-mirror': {value: '', addEventListener() {}},
    '#onnx-folder': {files: modelFiles.map(({path, bytes}) =>
      Object.assign(new Blob([Buffer.alloc(bytes)]), {
        name: path, webkitRelativePath: 'export/' + path,
      }))},
  };
  if (mode !== 'public') stored.set('k2-onnx-source-v1', JSON.stringify({mode}));
  const storage = {getItem: key => stored.get(key) ?? null,
    setItem: (key, value) => stored.set(key, value)};
  const entries = new Map();
  const cache = {
    match: url => entries.get(url.href)?.clone(),
    async put(url, response) {
      entries.set(url.href, new Response(await response.arrayBuffer()));
    },
  };
  const requests = [];
  let online = true;
  for (const [name, value] of Object.entries({
    location: {origin: 'https://app.example'},
    localStorage: storage,
    window: {localStorage: storage},
    document: {baseURI: 'https://app.example/wllama/',
      querySelector: selector => controls[selector] ?? null},
    caches: {open: async () => cache, match: async url => cache.match(url)},
    async fetch(input, init) {
      const url = new URL(input);
      requests.push(url.href);
      assert.ok(online, `network denied: ${url}`);
      if (checkpointBody && url.host === 'huggingface.co') {
        assert.equal(init.headers.Range, 'bytes=0-63');
        return new Response(checkpointBody, {status: 206,
          headers: {'Content-Range': 'bytes 0-63/64'}});
      }
      assert.ok(url.href.startsWith(provider), `wrong source: ${url}`);
      assert.equal(init.mode, 'cors');
      assert.equal(init.credentials, 'omit');
      assert.equal(init.redirect, 'error');
      assert.equal(init.referrerPolicy, 'no-referrer');
      const name = url.href.slice(provider.length);
      let data = bodies.get(name);
      assert.ok(data, `unexpected asset: ${url}`);
      if (corrupt === name) {
        data = Buffer.from(data);
        data[0] ^= 1; // Change content without changing pinned size.
      }
      let status = 200;
      const headers = {};
      if (name === large) {
        const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(init.headers.Range);
        assert.ok(Number(end) - Number(start) < rangeBytes);
        headers['Content-Range'] = `bytes ${start}-${end}/${data.length}`;
        data = data.subarray(Number(start), Number(end) + 1);
        status = 206;
      } else if (!name.endsWith('.json')) {
        // Fetch handles SRI in the browser; reproduce that boundary in Node.
        if (init.integrity !== 'sha256-' + hash(data, 'base64')) {
          throw new TypeError('Fetch rejected the integrity metadata');
        }
      }
      const response = new Response(data, {status, headers});
      return Object.defineProperty(response, 'url', {value: responseURL ?? url.href});
    },
  })) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, {configurable: true, value});
    t.after(() => previous ? Object.defineProperty(globalThis, name, previous)
      : Reflect.deleteProperty(globalThis, name));
  }
  return {stored, entries, requests, denyNetwork: () => {online = false;}};
}

const id = 'k2-onnx-int4';
const ignore = () => {};
const signal = new AbortController().signal;
const newRun = () => new PreparationRun({
  model: 'Fixture ONNX', runtime: 'WebNN (request NPU)', source: 'Test source',
}, 'Opening model preparation');
async function prepare(runtime, run = newRun(), model = id) {
  await runtime.prepareONNX(run, signal, model,
    runtime.captureONNXPreparationSource(model));
  return run.read(true);
}
const send = runtime => runtime.generateONNX([], ignore, ignore, signal, id);

test('startup and unprepared INT4 Send do not contact the approved mirror', async t => {
  const env = environment(t, {preference: mirror, provider: mirror});
  env.denyNetwork();
  const runtime = await import(moduleURL);
  assert.equal(runtime.selectedONNXSource().id, 'public');
  assert.equal(await runtime.checkPack(), false);
  await assert.rejects(send(runtime), {name: 'ModelNotPreparedError'});
  assert.deepEqual(env.requests, []);
  assert.equal(env.entries.size, 0);
});

for (const provider of [github, mirror]) {
  test(`explicit INT4 Prepare uses ${new URL(provider).host}`, async t => {
    const env = environment(t, {provider, preference: provider === github ? null : mirror});
    const runtime = await import(moduleURL);
    const download = await prepare(runtime);
    assert.match(download.origin, /Network source manifests checked/);
    assert.equal(download.measures.get('Model files staged').value, files.length);
    assert.equal(download.measures.get('Model output size').value,
      files.reduce((sum, file) => sum + file.bytes, 0));
    assert.equal(download.transfer, undefined, 'no invented packed transport progress');
    assert.deepEqual(env.requests.map(url => url.slice(provider.length)).sort(),
      ['manifest.json', 'transport.json', ...parts.map(p => p.path),
        large, large, weight.path].sort());
    assert.equal(await runtime.checkPack(), true);
    assert.equal(env.entries.size, files.length, 'only model bytes belong in this cache');
    env.denyNetwork();
    env.stored.set(preferenceKey, 'https://other.example/approved/');
    env.requests.length = 0;
    const cache = await prepare(runtime);
    assert.match(cache.origin, /found in the browser cache/);
    assert.equal(cache.measures.get('Files found in model cache').value, files.length);
    assert.equal(cache.transfer, undefined);
    // The real inference cache lookup succeeded before runtime capability checks.
    await assert.rejects(send(runtime), /WebNN is unavailable/);
    assert.equal(await runtime.checkPack(), true);
    assert.deepEqual(env.requests, []);
    assert.equal(env.entries.size, files.length);
  });
}

for (const [name, corrupt, pattern] of [
  ['wrong manifest', 'manifest.json', /manifest.*does not match/],
  ['wrong transport', 'transport.json', /transport.*does not match/],
  ['same-sized corrupt split part', parts[1].path, /integrity/],
  ['same-sized corrupt ranged bytes', large, /ranged INT4 integrity/],
  ['same-sized corrupt projection', weight.path, /integrity/],
]) {
  test(`mirror declines ${name} without leaving a ready pack`, async t => {
    const env = environment(t, {preference: mirror, provider: mirror, corrupt});
    const runtime = await import(moduleURL);
    const run = newRun();
    await assert.rejects(prepare(runtime, run), pattern);
    const view = run.read(true);
    assert.match(view.phases.at(-1).label, name.includes('manifest') ||
      name.includes('transport') ? /Checking saved INT4/ : /Downloading and verifying/);
    assert.equal(view.measures.has('Model files staged'), false);
    assert.ok(env.requests.every(url => url.startsWith(mirror)));
    assert.equal(await runtime.checkPack(), false);
    env.requests.length = 0;
    await assert.rejects(send(runtime), {name: 'ModelNotPreparedError'});
    assert.deepEqual(env.requests, []);
  });
}

test('unapproved stored directory and a mismatched response cannot seed a pack', async t => {
  const env = environment(t, {preference: 'https://user@mirror.example/pack/',
    provider: mirror, responseURL: 'https://elsewhere.example/pack/manifest.json'});
  const runtime = await import(moduleURL);
  await assert.rejects(prepare(runtime), /source preference.*invalid/i);
  assert.deepEqual(env.requests, []);
  env.stored.set(preferenceKey, mirror);
  await assert.rejects(prepare(runtime), /unexpected.*manifest/i);
  assert.deepEqual(env.requests, [mirror + 'manifest.json']);
  assert.equal(env.entries.size, 0);
});

test('Drive and local imports still use the existing unpacked folder', async t => {
  for (const mode of ['drive', 'local']) {
    await t.test(mode, async t => {
      const env = environment(t, {preference: 'invalid', mode});
      env.denyNetwork();
      const runtime = await import(moduleURL + '#' + mode);
      const run = newRun();
      await prepare(runtime, run, 'k2-onnx');
      const {origin, measures, transfer} = run.read(true);
      const bytes = modelFiles.reduce((sum, file) => sum + file.bytes, 0);
      assert.equal(origin, 'Local folder');
      assert.equal(measures.get('Files size-checked and saved').value, modelFiles.length);
      assert.equal(measures.get('Bytes size-checked and saved').value, bytes);
      assert.deepEqual(transfer, {loaded: bytes, total: bytes});
      assert.equal(measures.has('Checkpoint bytes SHA-256 checked'), false);
      const again = newRun();
      await prepare(runtime, again, 'k2-onnx');
      assert.match(again.read(true).origin, /Complete model found in the browser cache/);
      assert.equal(again.read(true).transfer, undefined);
      assert.deepEqual(env.requests, []);
      assert.equal(env.entries.size, modelFiles.length);
      assert.equal(await runtime.checkPack(), false);
    });
  }
});

test('FP16 Prepare counts only checkpoint blocks that pass SHA-256', async t => {
  for (const [name, checkpointBody] of [
    ['complete checkpoint', checkpoint],
    ['truncated during second block', checkpoint.subarray(0, 41)],
  ]) {
    await t.test(name, async t => {
      const env = environment(t, {checkpointBody});
      const runtime = await import(moduleURL);
      for (const file of modelFiles.slice(1)) {
        env.entries.set(runtime.onnxCacheKey('public', file).href,
          new Response(bodies.get(file.path)));
      }
      const run = newRun();
      const action = prepare(runtime, run, 'k2-onnx');
      const complete = checkpointBody.length === checkpoint.length;
      if (complete) await action;
      else await assert.rejects(action, /ended early/);
      const {origin, measures} = run.read(true);
      assert.match(origin, /Checkpoint source verified/);
      assert.equal(measures.get('Files found in model cache').value, 2);
      assert.equal(measures.get('Checkpoint blocks SHA-256 checked').value,
        complete ? 2 : 1);
      assert.equal(measures.get('Checkpoint bytes SHA-256 checked').value,
        complete ? checkpoint.length : blockBytes);
      assert.equal(measures.get('Bytes read for staging').value,
        complete ? checkpoint.length : blockBytes);
      if (complete) {
        assert.equal(measures.get('Files size-checked and saved').value, 1);
      } else assert.equal(measures.has('Files size-checked and saved'), false);
      assert.equal(env.requests.length, 1);
    });
  }
});
