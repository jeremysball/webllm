import * as ort from 'onnxruntime-web/all';
import {
  createInt4Inputs, fillInt4Inputs,
} from './components/int4-inputs.ts';
import {runSingleRowSpan} from './components/onnx-span.ts';
import { layout } from './onnx-int4-source.js';
import { inputCheckpoint, paintCheckpoint } from './ui-checkpoint.js';

const layers = 28;
const bucketFor = required => Math.max(64, 2 ** Math.ceil(Math.log2(required)));
const graph = name =>
  Uint8Array.from(atob(layout.graphs[name]), c => c.charCodeAt(0));

const heads = 8, channels = 64, hiddenSize = 1536;
const prefix = 'model.model.layers.0.';
const weightNames = Object.keys(layout.weights)
  .filter(path => path.startsWith(prefix))
  .map(path => path.slice(prefix.length) + '.q4');
weightNames.push('input_layernorm.weight', 'post_attention_layernorm.weight');

async function tensorOnContext(context, dims) {
  const mlTensor = await context.createTensor({
    dataType: 'float16', shape: dims, writable: true,
  });
  try {
    return ort.Tensor.fromMLTensor(mlTensor, {
      dataType: 'float16', dims, dispose: () => mlTensor.destroy(),
    });
  } catch (error) { mlTensor.destroy(); throw error; }
}

export function createInt4Model(context, read, onStatus) {
  const options = {
    graphOptimizationLevel: 'basic',
    executionProviders: [{ name: 'webnn', context }],
  };
  const blocks = [];
  const prefillBlocks = [];
  let head, embeddings, capacity = 0;
  async function bytes(path, signal) {
    signal.throwIfAborted();
    const r = await read(path);
    if (!r) throw new Error(path + ' is missing from browser storage.');
    return new Uint8Array(await r.arrayBuffer());
  }
  async function release() {
    const sessions = [
      ...blocks.splice(0), ...prefillBlocks.splice(0), head,
    ].filter(Boolean);
    head = embeddings = undefined;
    capacity = 0;
    let failure;
    for (const session of sessions) {
      try { await session.release(); } catch (error) { failure ??= error; }
    }
    if (failure) throw failure;
  }
  async function compile(required, signal, status, batched = true) {
    capacity = bucketFor(required);
    const layerGraph = graph('layer');
    const headGraph = graph('head');
    const batchGraph = batched && graph('prefill');
    const lastGraph = batched && graph('prefillLast');
    let retry = false;
    async function create(model, config) {
      try {
        return await ort.InferenceSession.create(model, config);
      } catch (error) {
        retry = batched && blocks.length > 0;
        throw error;
      }
    }
    try {
      const checkpoint = inputCheckpoint(signal);
      for (let layer = 0; layer < layers; layer++) {
        status('Compiling INT4 layer ' + (layer + 1) + '/' + layers +
          ' · ' + capacity + ' cache slots');
        const externalData = [];
        for (const path of weightNames) {
          const name = 'model.model.layers.' + layer + '.' + path;
          externalData.push({ path, data: await bytes(name, signal) });
          await checkpoint();
        }
        await paintCheckpoint(signal);
        const config = {
          ...options, externalData,
          freeDimensionOverrides: { capacity },
          preferredOutputLocation: {
            present_key: 'ml-tensor', present_value: 'ml-tensor',
            output: 'ml-tensor',
          },
        };
        blocks.push(await create(layerGraph, config));
        if (batched) {
          await paintCheckpoint(signal);
          const model = layer === layers - 1 ? lastGraph : batchGraph;
          prefillBlocks.push(await create(model, config));
        }
      }
      const externalData = [];
      const paths = ['model.model.norm.weight', 'model.lm_head.weight.q4'];
      for (const path of paths) {
        externalData.push({ path, data: await bytes(path, signal) });
      }
      status('Compiling INT4 output layer…');
      await paintCheckpoint(signal);
      head = await create(headGraph, { ...options, externalData });
      const data = await bytes('model.model.embed_tokens.weight', signal);
      embeddings = new Uint16Array(data.buffer, data.byteOffset,
        data.byteLength / 2);
      signal.throwIfAborted();
    } catch (error) {
      await release();
      if (!retry || signal.aborted) throw error;
      // A backend may support only single-row shapes, or lack room for
      // both sets of sessions. Retry before touching any turn state.
      status('Batch setup failed. Preparing single-token INT4…');
      await compile(required, signal, status, false);
    }
  }

  async function begin(required, signal, status = onStatus,
    {exactCapacity = false} = {}) {
    const rebuilt = !head || (exactCapacity
      ? capacity !== bucketFor(required) : capacity < required);
    if (rebuilt) {
      await release();
      const limits = context.opSupportLimits?.();
      if (limits && (!limits.input.dataTypes.includes('float16') ||
          !limits.output.dataTypes.includes('float16'))) {
        throw new Error('This WebNN context cannot bind FP16 cache ' +
          'tensors. Select K2 Horizon FP16 or CPU Q4.');
      }
      const batch = new URLSearchParams(globalThis.location?.search).get('prefill') === '32';
      await compile(required, signal, status, batch);
    }
    try {
      return await createTurn(rebuilt);
    } catch (error) {
      if (!prefillBlocks.length || signal.aborted) throw error;
      await release();
      status('Batch allocation failed. Preparing single-token INT4…');
      await compile(required, signal, status, false);
      return createTurn(true);
    }
  }

  async function createTurn(rebuilt) {
    const past = [];
    const owned = [];
    let zero, single, batch;
    let position = 0;
    function dispose() {
      for (const outputs of past.splice(0)) {
        outputs?.present_key.dispose();
        outputs?.present_value.dispose();
      }
      for (const tensor of owned.splice(0)) tensor.dispose();
    }
    async function allocate(shape) {
      const tensor = await tensorOnContext(context, shape);
      owned.push(tensor);
      return tensor;
    }
    async function bindings(rows, sessions) {
      const rotation = rows === 1 ? [channels] : [rows, 1, channels];
      const mask = rows === 1 ? [capacity] : [rows * 4, capacity];
      return {
        sessions, inputs: createInt4Inputs(rows, capacity),
        feeds: {
          mask: await allocate(mask), cos: await allocate(rotation),
          sin: await allocate(rotation),
        },
      };
    }
    try {
      zero = await allocate([heads, capacity, channels]);
      context.writeTensor(zero.mlTensor,
        new Uint16Array(heads * capacity * channels));
      single = await bindings(1, blocks);
      if (prefillBlocks.length) {
        batch = await bindings(layout.prefillRows, prefillBlocks);
      }
    } catch (error) { dispose(); throw error; }

    async function step(ids, offset, binding, signal, cost) {
      const {inputs, feeds, sessions} = binding;
      signal.throwIfAborted();
      const count = fillInt4Inputs(inputs, layout, embeddings, ids,
        offset, position);
      for (const name of ['mask', 'cos', 'sin']) {
        context.writeTensor(feeds[name].mlTensor, inputs[name]);
      }
      let hidden = new ort.Tensor('float16', inputs.hidden,
        [inputs.rows, hiddenSize]);
      try {
        const layerStart = performance.now();
        for (let layer = 0; layer < sessions.length; layer++) {
          signal.throwIfAborted();
          const previous = past[layer];
          const next = await sessions[layer].run({
            hidden, ...feeds,
            past_key: previous?.present_key ?? zero,
            past_value: previous?.present_value ?? zero,
          });
          cost.layerRuns++;
          hidden.dispose();
          hidden = next.output;
          previous?.present_key.dispose();
          previous?.present_value.dispose();
          past[layer] = {
            present_key: next.present_key,
            present_value: next.present_value,
          };
          if (next.present_key.location !== 'ml-tensor' ||
              next.present_value.location !== 'ml-tensor') {
            throw new Error('This runtime returned the KV cache in host ' +
              'memory. Select the FP16 model for compatibility.');
          }
        }
        cost.layersMs += performance.now() - layerStart;
        position += count;
        signal.throwIfAborted();
        if (offset + count === ids.length) {
          const start = performance.now();
          const result = await head.run({ hidden });
          cost.headMs += performance.now() - start;
          cost.headRuns++;
          return result[head.outputNames[0]];
        }
      } finally { hidden.dispose(); }
    }
    async function run(ids, signal, progress, timeStep) {
      signal.throwIfAborted();
      if (!ids.length || position + ids.length > capacity) {
        throw new Error('Invalid INT4 prompt length or context capacity.');
      }
      const start = position;
      const binding = start === 0 && ids.length > 1 && batch ? batch : single;
      function advance(cost) {
        const offset = position - start;
        return timeStep
          ? timeStep(() => step(ids, offset, binding, signal, cost))
          : step(ids, offset, binding, signal, cost);
      }
      if (binding === single) {
        const span = await runSingleRowSpan(ids, signal,
          (_id, _final, _signal, cost) => advance(cost), progress);
        if (start === 0) span.cost.promptBatchSize = 1;
        return span;
      }
      const cost = {
        layersMs: 0, headMs: 0, layerRuns: 0, headRuns: 0,
        promptBatchSize: binding.inputs.rows,
      };
      let logits;
      while (position < ids.length) {
        logits = await advance(cost);
        if (position < ids.length) progress?.(position);
      }
      cost.sessionRuns = cost.layerRuns + cost.headRuns;
      return {logits, cost};
    }
    return {
      run, dispose, capacity, rebuilt,
      deviceCacheBytes: layers * 2 * heads * capacity * channels * 2,
    };
  }
  return { begin, release };
}
