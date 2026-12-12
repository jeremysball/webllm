import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {test} from 'node:test';
import {SourceTextModule, SyntheticModule, createContext} from 'node:vm';
import * as probe from '../public/components/webnn-kv-probe.ts';

const source = file => readFile(new URL('../public/' + file, import.meta.url),
  'utf8');

test('adapter pins prepared bytes and releases the context after both arms',
  async () => {
    let sealed = false, sessions = 0, destroyed = false, first;
    const files = ['model.onnx','test.weight'].map(path => ({path}));
    const bytes = Uint8Array.of(1,2).buffer;
    const saved = {ok:true, arrayBuffer:async () => {
      assert.equal(sealed, false);
      return bytes;
    }};
    const caches = {async match(url, {cacheName}) {
      assert.equal(cacheName, 'k2-horizon-runtimes:/');
      assert.equal(url.search, '?version=fixed');
      assert.equal(sealed, false);
      return saved;
    }, async open(name) {
      assert.equal(name, 'k2-onnx-export-v1');
      return {match(key) {
        assert.equal(sealed, false);
        assert.ok(files.some(f => 'source/' + f.path === key));
        return saved;
      }};
    }};
    const ctx = {destroy() { destroyed = true; }};
    class Tensor {
      constructor(type,data) { Object.assign(this,{type,data,location:'cpu'}); }
      dispose() {
        assert.notEqual(this.location,'disposed');
        this.location = 'disposed';
      }
    }
    const env = {wasm:{}};
    const InferenceSession = {async create(graph, options) {
      assert.equal(env.wasm.wasmBinary, bytes);
      assert.equal(options.executionProviders[0].context, ctx);
      assert.equal(options.graphOptimizationLevel, 'disabled');
      const resident = Boolean(options.preferredOutputLocation);
      if (!first) first = {graph, weights:options.externalData};
      else {
        assert.equal(graph, first.graph);
        assert.equal(options.externalData, first.weights);
        assert.equal(sealed,true);
      }
      assert.equal(sessions++,0);
      return {async run(feeds) {
        assert.equal(sealed,true);
        const out = {logits:new Tensor('float16',Uint16Array.of(0,1))};
        for (const key of Object.keys(feeds)) {
          if (!key.startsWith('past.')) continue;
          const k = key.replace('past.','present.');
          out[k] = new Tensor('float16',Uint16Array.of(7));
          if (resident) {
            assert.equal(options.preferredOutputLocation[k],'ml-tensor');
            out[k].location = 'ml-tensor';
          }
        }
        assert.equal(Object.keys(out).length,57);
        return out;
      }, release() { sessions--; }};
    }};
    const context = createContext({__ONNX_FILES__:files, caches, URL,
      navigator:{ml:{createContext:async () => ctx}}, performance,
      Float16Array:Uint16Array, document:{baseURI:'https://fixture.invalid/',
        querySelector:() => ({content:'fixed'})}});
    const module = new SourceTextModule(await source('onnx.js'), {context});
    const deps = {
      'onnxruntime-web/all':{Tensor, env, InferenceSession},
      '@huggingface/tokenizers':{Tokenizer:undefined},
      './onnx-source.js':{selectedONNXSource:() => ({id:'source'}),
        onnxCacheKey:(id,f) => id + '/' + f.path},
      './onnx-stage.js':{stageONNX:undefined},
      './ui-checkpoint.js':{inputCheckpoint:undefined, paintCheckpoint:()=>{}},
      './webnn-dispatch.js':{observeDispatch:() => undefined},
      './webnn-timing.js':{createDecodeTimings:undefined},
      './onnx-int4.js':{createInt4Model:undefined},
      './onnx-int4-source.js':{cachedInt4:undefined},
      './components/webnn-kv-probe.ts':probe,
    };
    await module.link(id => new SyntheticModule(Object.keys(deps[id]),
      function () {
        for (const [k,v] of Object.entries(deps[id])) this.setExport(k,v);
      }, {context}));
    await module.evaluate();
    const r = await module.namespace.runFP16KV(false,
      new AbortController().signal, () => {}, () => { sealed = true; }, {});
    assert.equal(r.valid,true);
    assert.equal(r.host.samples[0].hostKVBytes,112);
    assert.equal(r.resident.samples[0].hostKVBytes,0);
    assert.equal(destroyed,true);
    assert.equal(sessions,0);
    assert.equal(env.wasm.wasmBinary,undefined);
  });
