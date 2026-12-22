import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {test} from 'node:test';
import {runInNewContext} from 'node:vm';
import {build} from 'esbuild';
import {packedGitHubRef} from '../public/onnx-source.js';

const rangeSize = 4 * 1024 * 1024;
const cols = (Math.ceil((rangeSize + 1) / 18) + 1) * 32;
const projection = 'model.fixture.weight';
const q4 = Buffer.alloc(cols * 18 / 32, 42);
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const version = 'fixture';
const origin = 'https://app.example';
const directory = 'https://raw.githubusercontent.com/jeremysball/' +
  `webllm-int4-assets/${packedGitHubRef}/${version}/`;
const body = new Map();
function fixture(path, bytes, hash = sha(bytes)) {
  body.set(path, bytes);
  return {path, bytes: bytes.length, sha256: hash};
}
const file = fixture(projection + '.q4', q4);
const assembled = fixture('assembled.bin', q4);
const misassembled = fixture('misassembled.bin', q4);
const parts = (file, bad) => ({...file, parts: [
  fixture(file.path + '.part-01', q4.subarray(0, rangeSize + 1)),
  fixture(file.path + '.part-02', q4.subarray(rangeSize + 1, -1)),
  fixture(file.path + '.part-03', bad ? Buffer.of(0) : q4.subarray(-1)),
]});
const manifest = {version, files: [file, assembled, misassembled]};
const transport = {split: [parts(assembled, false), parts(misassembled, true)]};
body.set('manifest.json', JSON.stringify(manifest));
body.set('transport.json', JSON.stringify(transport) + '\n');

async function bundle(layoutHash) {
  const pins = {'layout.json': {weights: {[projection]: [1, cols, layoutHash]}},
    'k2-packed-manifest.json': manifest, 'k2-packed-transport.json': transport};
  const result = await build({bundle: true, format: 'esm', write: false,
    minify: true,
    stdin: {resolveDir: process.cwd(), contents: `
      export {stageInt4} from './public/onnx-int4-source.js';
      export {publicPackedSource} from './public/onnx-packed-source.js';
    `},
    define: {__INT4_VERIFY_WORKER_URL__: '"./assets/verify.js"'},
    plugins: [{name: 'fixture-pins', setup(b) {
      b.onResolve({filter: /(?:layout|k2-packed-manifest|k2-packed-transport)\.json$/},
        args => ({path: args.path.split('/').at(-1), namespace: 'pins'}));
      b.onLoad({filter: /.*/, namespace: 'pins'}, args => ({
        contents: JSON.stringify(pins[args.path]), loader: 'json',
      }));
    }}],
  });
  return import('data:text/javascript;base64,' +
    Buffer.from(result.outputFiles[0].contents).toString('base64'));
}
const app = bundle(file.sha256);
let workerBundle;

function workerScript() {
  return workerBundle ??= build({bundle: true, format: 'iife', write: false,
    entryPoints: ['public/components/int4-verify-worker.ts'],
  }).then(built => built.outputFiles[0].text);
}

function setup(t, {mode, badRange = false} = {}) {
  const records = [];
  const terminated = [];
  const requests = [];
  const cache = new Map();
  const source = {id: 'public', packedDirectory: directory};
  const replace = (key, value) => {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, {configurable: true, value});
    t.after(() => previous ? Object.defineProperty(globalThis, key, previous)
      : delete globalThis[key]);
  };
  replace('location', {origin});
  replace('document', {baseURI: origin + '/'});
  replace('caches', {open: async () => ({
    match: async key => cache.get(String(key))?.clone(),
    put: async (key, response) => cache.set(String(key), response),
  })});
  replace('fetch', async (url, options) => {
    options.signal.throwIfAborted();
    assert.ok(url.href.startsWith(directory));
    const path = url.href.slice(directory.length);
    requests.push(path);
    let bytes = body.get(path);
    assert.notEqual(bytes, undefined, path);
    let headers, status;
    if (options.headers?.Range) {
      const [, start, end] = /^bytes=(\d+)-(\d+)$/.exec(options.headers.Range);
      headers = {'Content-Range': `bytes ${start}-${end}/${bytes.length}`};
      bytes = bytes.subarray(Number(start), Number(end) + 1);
      status = 206;
      if (path === file.path && badRange && Number(start) === rangeSize) {
        bytes = Buffer.from(bytes);
        bytes[0] ^= 1;
      }
    } else if (typeof bytes !== 'string') {
      assert.equal(options.integrity,
        'sha256-' + Buffer.from(sha(bytes), 'hex').toString('base64'));
    }
    const response = new Response(bytes, {status, headers});
    Object.defineProperty(response, 'url', {value: url.href});
    return response;
  });
  let release;
  const inFlight = new Promise(resolve => { release = resolve; });
  replace('Worker', mode === 'unavailable' ? undefined : class {
    outstanding = new Map();
    constructor(url, options) {
      assert.equal(url.href, origin + '/assets/verify.js');
      assert.equal(options.type, 'module');
      if (mode === 'constructor') throw new Error('Worker unavailable');
    }
    postMessage(request, transfer) {
      const {bytes} = request;
      assert.deepEqual(transfer, [bytes.buffer]);
      const record = {size: bytes.byteLength};
      records.push(record);
      if (mode === 'post') throw new DOMException('Not sent', 'DataCloneError');
      const data = structuredClone(request, {transfer: mode === 'cloned' ? [] : transfer});
      record.detached = bytes.byteLength;
      if (mode === 'post-detached') throw new Error('Transfer lost');
      if (mode === 'abort-upstream' ||
          (mode === 'abort-downstream' && records.length === 2)) {
        release(() => this.onmessage?.({data: {...data, kind: 'verified'}}));
        return;
      }
      if (mode === 'error' || mode === 'messageerror' || mode === 'bad-reply') {
        queueMicrotask(() => {
          if (mode === 'error') this.onerror({preventDefault() {}});
          else if (mode === 'messageerror') this.onmessageerror({});
          else this.onmessage({data: {...data, kind: 'verified', bytes: Uint8Array.of(42)}});
        });
        return;
      }
      this.outstanding.set(request.id, record);
      void workerScript().then(script => {
        if (!this.handle) runInNewContext(script, {
          ArrayBuffer, Uint8Array, crypto,
          addEventListener: (_type, handler) => { this.handle = handler; },
          postMessage: (reply, {transfer = []} = {}) => {
            const sent = this.outstanding.get(reply.id);
            this.outstanding.delete(reply.id);
            const returned = structuredClone(reply, {transfer});
            sent.returned = returned.bytes?.byteLength;
            sent.returnDetached = reply.bytes?.byteLength;
            this.onmessage?.({data: returned});
          },
        });
        this.handle({data});
      }).catch(() => this.onerror?.({preventDefault() {}}));
    }
    terminate() { terminated.push(this); }
  });
  const stage = async (signal = new AbortController().signal, code = app) =>
    (await code).stageInt4(source, [], () => {}, () => {}, signal);
  const open = async path => {
    const signal = new AbortController().signal;
    return (await (await app).publicPackedSource(source, signal)).open(path, signal);
  };
  return {stage, open, records, cache, requests, terminated, inFlight};
}

test('whole raw and layout pins transfer original full buffers, then reuse cache', async t => {
  const {stage, records, requests, terminated} = setup(t);
  const read = await stage();
  assert.deepEqual(records, Array.from({length: 2}, () => ({size: q4.length,
    detached: 0, returned: q4.length, returnDetached: 0})));
  assert.equal(terminated.length, 1);
  assert.equal(sha(new Uint8Array(await (await read(file.path)).arrayBuffer())), file.sha256);
  requests.length = 0;
  await stage();
  assert.deepEqual(requests, []);
  assert.equal(records.length, 2);
});

test('a bad tail range is not returned, downloaded again, or cached', async t => {
  const {stage, records, requests, cache} = setup(t, {badRange: true});
  await assert.rejects(stage(), /ranged INT4 integrity check/);
  assert.deepEqual(records, [{size: q4.length, detached: 0,
    returned: undefined, returnDetached: undefined}]);
  assert.deepEqual(requests, ['manifest.json', 'transport.json', file.path, file.path]);
  assert.equal(cache.size, 0);
});

test('valid split reconstruction checks both a ranged part and the whole pin', async t => {
  const {open, records} = setup(t);
  const result = await open(assembled.path);
  assert.equal(sha(new Uint8Array(await result.arrayBuffer())), assembled.sha256);
  assert.deepEqual(records.map(r => [r.size, r.detached, r.returned]),
    [[rangeSize + 1, 0, rangeSize + 1], [q4.length, 0, q4.length]]);
  await assert.rejects(open(misassembled.path), /Reconstructed INT4 integrity check/);
  assert.equal(records.at(-1).returned, undefined);
});

test('upstream success cannot bypass the separate layout hash', async t => {
  const {stage, cache, records} = setup(t);
  await assert.rejects(stage(undefined, bundle('0'.repeat(64))), /INT4 integrity check failed/);
  assert.deepEqual(records.map(r => r.returned), [q4.length, undefined]);
  assert.equal(cache.size, 0);
});

for (const mode of ['unavailable', 'constructor', 'post']) {
  test(`${mode}: fallback still verifies the pins before caching`, async t => {
    const {stage, cache, records} = setup(t, {mode});
    await assert.rejects(stage(undefined, bundle('0'.repeat(64))), /INT4 integrity check failed/);
    assert.equal(cache.size, 0);
    const read = await stage();
    assert.equal(sha(new Uint8Array(await (await read(file.path)).arrayBuffer())), file.sha256);
    assert.deepEqual(records, mode === 'post'
      ? Array.from({length: 4}, () => ({size: q4.length})) : []);
  });
}

for (const [mode, error] of [
  ['error', /INT4 verification worker failed/],
  ['messageerror', /unreadable/],
  ['bad-reply', /invalid result/],
  ['post-detached', /Transfer lost/],
  ['cloned', /did not take ownership/],
]) {
  test(`${mode}: invalid transport cannot populate cache`, async t => {
    const {stage, cache, records, terminated} = setup(t, {mode});
    await assert.rejects(stage(), error);
    assert.deepEqual(records, [{size: q4.length, detached: mode === 'cloned' ? q4.length : 0}]);
    assert.equal(cache.size, 0);
    assert.equal(terminated.length, 1);
  });
}

for (const mode of ['abort-upstream', 'abort-downstream']) {
  test(`${mode}: reject promptly and ignore a late verified reply`,
    {timeout: 2000}, async t => {
      const {stage, cache, records, terminated, inFlight} = setup(t, {mode});
      const controller = new AbortController();
      const result = stage(controller.signal);
      const reason = new Error('cancel preparation');
      const late = await Promise.race([inFlight, result.then(() => {
        assert.fail('staging completed without waiting for the verification worker');
      })]);
      const rejected = assert.rejects(result, error => error === reason);
      assert.equal(records.at(-1).detached, 0);
      controller.abort(reason);
      await rejected;
      late();
      assert.equal(terminated.length, 1);
      assert.equal(cache.size, 0);
    });
}

test('already aborted preparation neither fetches nor transfers bytes', async t => {
  const {stage, requests, records, cache} = setup(t);
  const reason = new Error('cancel before preparing');
  await assert.rejects(stage(AbortSignal.abort(reason)), error => error === reason);
  assert.deepEqual(requests, []);
  assert.deepEqual(records, []);
  assert.equal(cache.size, 0);
});
