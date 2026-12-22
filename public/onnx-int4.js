import * as ort from 'onnxruntime-web/all';
import {runSingleRowSpan} from './components/onnx-span.ts';
import { layout } from './onnx-int4-source.js';
import { inputCheckpoint, paintCheckpoint } from './ui-checkpoint.js';

const layers = 28;
const bucketFor = required => Math.max(64, 2 ** Math.ceil(Math.log2(required)));
const graph = name => Uint8Array.from(atob(layout.graphs[name]), c => c.charCodeAt(0));

const heads = 8, channels = 64, hiddenSize = 1536;
const weightNames = Object.keys(layout.weights).filter(path => path.startsWith('model.model.layers.0.'))
  .map(path => path.slice('model.model.layers.0.'.length) + '.q4');
weightNames.push('input_layernorm.weight', 'post_attention_layernorm.weight');

async function tensorOnContext(context, dims) {
  const mlTensor = await context.createTensor({ dataType: 'float16', shape: dims, writable: true });
  try { return ort.Tensor.fromMLTensor(mlTensor, { dataType: 'float16', dims, dispose: () => mlTensor.destroy() }); }
  catch (error) { mlTensor.destroy(); throw error; }
}

export function createInt4Model(context, read, onStatus) {
  const options = { graphOptimizationLevel: 'basic', executionProviders: [{ name: 'webnn', context }] };
  const blocks = [];
  let head, embeddings, capacity = 0;
  async function bytes(path, signal) {
    signal.throwIfAborted();
    const r = await read(path);
    if (!r) throw new Error(path + ' is missing from browser storage.');
    return new Uint8Array(await r.arrayBuffer());
  }
  async function release() {
    const sessions = [...blocks.splice(0), head].filter(Boolean);
    head = embeddings = undefined;
    capacity = 0;
    let failure;
    for (const session of sessions) {
      try { await session.release(); } catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
  }
  async function compile(required, signal, status) {
    capacity = bucketFor(required);
    const layerGraph = graph('layer');
    const headGraph = graph('head');
    try {
      const checkpoint = inputCheckpoint(signal);
      for (let layer = 0; layer < layers; layer++) {
        status('Compiling INT4 layer ' + (layer + 1) + '/' + layers + ' · ' + capacity + ' cache slots');
        const externalData = [];
        for (const path of weightNames) {
          externalData.push({ path, data: await bytes('model.model.layers.' + layer + '.' + path, signal) });
          await checkpoint();
        }
        await paintCheckpoint(signal);
        blocks.push(await ort.InferenceSession.create(layerGraph, { ...options, externalData,
          freeDimensionOverrides: { capacity },
          preferredOutputLocation: { present_key: 'ml-tensor', present_value: 'ml-tensor', output: 'ml-tensor' },
        }));
      }
      const externalData = [];
      for (const path of ['model.model.norm.weight', 'model.lm_head.weight.q4']) {
        externalData.push({ path, data: await bytes(path, signal) });
      }
      status('Compiling INT4 output layer…');
      await paintCheckpoint(signal);
      head = await ort.InferenceSession.create(headGraph, { ...options, externalData });
      const data = await bytes('model.model.embed_tokens.weight', signal);
      embeddings = new Uint16Array(data.buffer, data.byteOffset, data.byteLength / 2);
      signal.throwIfAborted();
    } catch (error) {
      await release();
      throw error;
    }
  }

  async function begin(required, signal, status = onStatus, {exactCapacity = false} = {}) {
    const rebuilt = !head || (exactCapacity ? capacity !== bucketFor(required) : capacity < required);
    if (rebuilt) {
      await release();
      const limits = context.opSupportLimits?.();
      if (limits && (!limits.input.dataTypes.includes('float16') || !limits.output.dataTypes.includes('float16'))) {
        throw new Error('This WebNN context cannot bind FP16 cache tensors. Select K2 Horizon FP16 or CPU Q4.');
      }
      await compile(required, signal, status);
    }
    const past = [];
    const shared = {};
    let position = 0;
    function dispose() {
      for (const outputs of past.splice(0)) {
        outputs?.present_key.dispose();
        outputs?.present_value.dispose();
      }
      for (const tensor of Object.values(shared)) tensor.dispose();
    }
    try {
      const cacheShape = [heads, capacity, channels];
      shared.zero = await tensorOnContext(context, cacheShape);
      context.writeTensor(shared.zero.mlTensor, new Uint16Array(heads * capacity * channels));
      for (const [name, size] of [['mask', capacity], ['cos', channels], ['sin', channels]]) {
        shared[name] = await tensorOnContext(context, [size]);
      }
    } catch (error) { dispose(); throw error; }

    const mask = new Float16Array(capacity).fill(-65504);
    const cos = new Float16Array(channels), sin = new Float16Array(channels);
    async function step(id, wantLogits, signal, cost) {
      signal.throwIfAborted();
      if (position >= capacity) throw new Error('INT4 context capacity exceeded.');
      mask[capacity - position - 1] = 0;
      context.writeTensor(shared.mask.mlTensor, mask);
      for (let j = 0; j < 32; j++) {
        const angle = Math.fround(position * layout.rope[j]);
        cos[j] = cos[j + 32] = Math.fround(Math.cos(angle)) * layout.factor;
        sin[j] = sin[j + 32] = Math.fround(Math.sin(angle)) * layout.factor;
      }
      context.writeTensor(shared.cos.mlTensor, cos);
      context.writeTensor(shared.sin.mlTensor, sin);
      let hidden = new ort.Tensor('float16', embeddings.subarray(id * hiddenSize, (id + 1) * hiddenSize), [1, hiddenSize]);
      try {
        const layerStart = performance.now();
        for (let layer = 0; layer < blocks.length; layer++) {
          signal.throwIfAborted();
          const previous = past[layer];
          const next = await blocks[layer].run({ hidden, cos: shared.cos, sin: shared.sin, mask: shared.mask,
            past_key: previous?.present_key ?? shared.zero, past_value: previous?.present_value ?? shared.zero });
          cost.layerRuns++;
          hidden.dispose();
          hidden = next.output;
          previous?.present_key.dispose();
          previous?.present_value.dispose();
          past[layer] = { present_key: next.present_key, present_value: next.present_value };
          if (next.present_key.location !== 'ml-tensor' || next.present_value.location !== 'ml-tensor') {
            throw new Error('This runtime returned the KV cache in host memory. Select the FP16 model for compatibility.');
          }
        }
        cost.layersMs += performance.now()-layerStart;
        position++;
        if (wantLogits) {
          const headStart = performance.now();
          const result = await head.run({ hidden });
          cost.headRuns++;
          cost.headMs += performance.now()-headStart;
          return result[head.outputNames[0]];
        }
      } finally { hidden.dispose(); }
    }
    return {
      run: (tokens, signal, progress, timeStep) =>
        runSingleRowSpan(tokens, signal, timeStep
          ? (id, final, signal, cost) => timeStep(() => step(id, final, signal, cost))
          : step, progress),
      dispose, capacity, rebuilt,
      deviceCacheBytes: layers * 2 * heads * capacity * channels * 2,
    };
  }
  return { begin, release };
}
