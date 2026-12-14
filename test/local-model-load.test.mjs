import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  effectivePlacementIdentity, ggufBlockCount, gpuLayersCacheIdentity,
  halfGpuLayerCount, loadOptionsCacheIdentity, localModelDecision,
  localModelLoadOptions, missingChatTemplateError, probeGpuPlacement,
  rememberHalfGpuLayers, rememberedHalfGpuLayers,
  scanGGUFBlockCount, webgpuAdapterError,
} from '../public/components/local-model-load.ts';

test('local model decision loads when nothing is loaded yet', () => {
  assert.deepEqual(localModelDecision(undefined, 'gpu', 'model-a',
    'ctx:4096'), {
    modelKey: 'gpu/model-a/ctx:4096',
    statusText: 'Checking model cache…',
    needsLoad: true,
    needsEviction: false,
  });
});

test('local model decision reuses the same model on the same backend', () => {
  assert.deepEqual(localModelDecision('gpu/model-a/ctx:4096', 'gpu',
    'model-a', 'ctx:4096'), {
    modelKey: 'gpu/model-a/ctx:4096',
    statusText: 'Starting the local run…',
    needsLoad: false,
    needsEviction: false,
  });
});

test('local model decision evicts a different loaded model', () => {
  assert.deepEqual(localModelDecision('gpu/model-a/ctx:4096', 'gpu',
    'model-b', 'ctx:4096'), {
    modelKey: 'gpu/model-b/ctx:4096',
    statusText: 'Checking model cache…',
    needsLoad: true,
    needsEviction: true,
  });
});

test('local model decision evicts on a backend switch for one model', () => {
  assert.deepEqual(localModelDecision('cpu/model-a/ctx:4096', 'gpu',
    'model-a', 'ctx:4096'), {
    modelKey: 'gpu/model-a/ctx:4096',
    statusText: 'Checking model cache…',
    needsLoad: true,
    needsEviction: true,
  });
  assert.deepEqual(localModelDecision('gpu/model-a/ctx:4096', 'cpu',
    'model-a', 'ctx:4096'), {
    modelKey: 'cpu/model-a/ctx:4096',
    statusText: 'Checking model cache…',
    needsLoad: true,
    needsEviction: true,
  });
});

test('local model decision refuses a missing cache identity', () => {
  assert.throws(() => localModelDecision('gpu/model-a/ctx:4096', 'gpu',
    'model-a', ''), /cache identity/);
});

test('remembered half count is a validated scalar per entry id', () => {
  assert.equal(rememberedHalfGpuLayers('entry-half-a'), undefined);
  rememberHalfGpuLayers('entry-half-a', 14);
  assert.equal(rememberedHalfGpuLayers('entry-half-a'), 14);
  // No stale cross-entry identity: a different entry remembers nothing.
  assert.equal(rememberedHalfGpuLayers('entry-half-b'), undefined);
  rememberHalfGpuLayers('entry-half-a', 7);
  assert.equal(rememberedHalfGpuLayers('entry-half-a'), 7);
  assert.throws(() => rememberHalfGpuLayers('entry-half-a', -1),
    /layer count/);
});

test('effective identity records context, layers, and jinja', () => {
  const k2 = {
    id: 'k2', name: 'K2 Horizon 0.9B Q4', contextTokens: 4096,
  };
  const other = {
    id: 'qwen', name: 'Qwen2.5-Coder 1.5B Instruct Q4',
    contextTokens: 4096,
  };
  // Load options carry no template kwargs: thinking mode travels
  // per request, so toggling it never changes the loaded identity.
  assert.equal(effectivePlacementIdentity(k2, 'gpu'),
    'ctx:4096,jinja:1');
  assert.equal(effectivePlacementIdentity(k2, 'gpu', 14),
    'ctx:4096,layers:14,jinja:1');
  assert.equal(effectivePlacementIdentity(k2, 'cpu'),
    'ctx:4096,layers:0,jinja:1');
  assert.equal(effectivePlacementIdentity(other, 'gpu', 14),
    'ctx:4096,layers:14,jinja:1');
  assert.notEqual(effectivePlacementIdentity(
    { ...k2, contextTokens: 8192 }, 'gpu'),
  effectivePlacementIdentity(k2, 'gpu'));
  assert.throws(() => effectivePlacementIdentity(k2, 'cpu', 3),
    /GPU layers/);
  // The identity format still records load-time template kwargs when
  // a caller supplies them.
  assert.equal(loadOptionsCacheIdentity({
    n_ctx: 4096, jinja: true,
    default_template_kwargs: { reasoning_effort: 'low' },
  }), 'ctx:4096,jinja:1,kwargs:reasoning_effort=low');
});

test('catalog-declared default kwargs ride load options and identity', () => {
  const legacy = {
    id: '3.7B/4B-Q4_K_M', name: 'K2 Horizon 3.7B Q4',
    contextTokens: 4096,
    defaultTemplateKwargs: { reasoning_effort: 'low' },
  };
  assert.deepEqual(localModelLoadOptions(legacy, 'cpu'), {
    n_ctx: 4096,
    jinja: true,
    default_template_kwargs: { reasoning_effort: 'low' },
    n_gpu_layers: 0,
  });
  assert.equal(effectivePlacementIdentity(legacy, 'gpu'),
    'ctx:4096,jinja:1,kwargs:reasoning_effort=low');
  const plain = {
    id: '3.7B/4B-Q4_K_M', name: 'K2 Horizon 3.7B Q4',
    contextTokens: 4096,
  };
  assert.equal('default_template_kwargs' in
    localModelLoadOptions(plain, 'cpu'), false);
  assert.equal(effectivePlacementIdentity(plain, 'gpu'),
    'ctx:4096,jinja:1');
});

test('load options pin context and jinja for a K2 model on CPU', () => {
  const entry = {
    id: '0.9B/1B-Q4_K_M', name: 'K2 Horizon 0.9B Q4', contextTokens: 8192,
  };
  assert.deepEqual(localModelLoadOptions(entry, 'cpu'), {
    n_ctx: 8192,
    jinja: true,
    n_gpu_layers: 0,
  });
});

test('load options omit GPU layers off CPU for every entry', () => {
  const k2 = {
    id: 'k2', name: 'K2 Horizon 0.9B Q4', contextTokens: 4096,
  };
  const other = {
    id: 'qwen', name: 'Qwen2.5-Coder 1.5B Instruct Q4',
    contextTokens: 4096,
  };
  assert.deepEqual(localModelLoadOptions(k2, 'gpu'), {
    n_ctx: 4096,
    jinja: true,
  });
  assert.deepEqual(localModelLoadOptions(other, 'cpu'), {
    n_ctx: 4096,
    jinja: true,
    n_gpu_layers: 0,
  });
  assert.deepEqual(localModelLoadOptions(other, 'gpu'), {
    n_ctx: 4096,
    jinja: true,
  });
  assert.deepEqual(localModelLoadOptions(
    { id: 'x', name: 'k2 horizon lowercase', contextTokens: 4096 }, 'gpu'), {
    n_ctx: 4096,
    jinja: true,
  });
});

test('webgpu adapter error fires only for gpu without an adapter', () => {
  assert.equal(webgpuAdapterError('gpu', false),
    'No WebGPU adapter is available. Select CPU (Wasm).');
  assert.equal(webgpuAdapterError('gpu', true), null);
  assert.equal(webgpuAdapterError('cpu', false), null);
  assert.equal(webgpuAdapterError('webnn', false), null);
});

test('changed layer count reloads once and unchanged count reuses', () => {
  const changed = localModelDecision('gpu/model-a/ctx:4096,layers:7', 'gpu',
    'model-a', 'ctx:4096,layers:14');
  assert.equal(changed.modelKey, 'gpu/model-a/ctx:4096,layers:14');
  assert.equal(changed.needsLoad, true);
  assert.equal(changed.needsEviction, true);
  const unchanged = localModelDecision('gpu/model-a/ctx:4096,layers:14',
    'gpu', 'model-a', 'ctx:4096,layers:14');
  assert.equal(unchanged.modelKey, 'gpu/model-a/ctx:4096,layers:14');
  assert.equal(unchanged.needsLoad, false);
  assert.equal(unchanged.needsEviction, false);
  const contextChanged = localModelDecision(
    'gpu/model-a/ctx:4096,layers:14', 'gpu', 'model-a',
    'ctx:8192,layers:14');
  assert.equal(contextChanged.needsLoad, true);
  assert.equal(contextChanged.needsEviction, true);
});

test('load options set an explicit GPU layer count only when given', () => {
  const entry = { id: 'k2', name: 'K2 Horizon 0.9B Q4', contextTokens: 4096 };
  assert.deepEqual(localModelLoadOptions(entry, 'gpu', 14), {
    n_ctx: 4096,
    jinja: true,
    n_gpu_layers: 14,
  });
  assert.throws(() => localModelLoadOptions(entry, 'cpu', 3),
    /CPU.*GPU layers|GPU layers.*CPU/);
  assert.throws(() => localModelLoadOptions(entry, 'gpu', -1),
    /layer count/);
  assert.throws(() => localModelLoadOptions(entry, 'gpu', 1.5),
    /layer count/);
});

test('half layer count derives from the model total', () => {
  assert.equal(halfGpuLayerCount(28), 14);
  assert.equal(halfGpuLayerCount(5), 2);
  assert.equal(halfGpuLayerCount(2), 1);
  assert.throws(() => halfGpuLayerCount(1), /half/);
  assert.throws(() => halfGpuLayerCount(0), /half|layer/);
  assert.throws(() => halfGpuLayerCount(2.5), /layer/);
  assert.equal(gpuLayersCacheIdentity(14), 'layers:14');
  assert.throws(() => gpuLayersCacheIdentity(-1), /layer count/);
});

test('guided probe placement parses explicit values and refuses invalid ones', () => {
  assert.deepEqual(probeGpuPlacement(''), { kind: 'legacy' });
  assert.deepEqual(probeGpuPlacement('?gpu_layers=max'), { kind: 'legacy' });
  assert.deepEqual(probeGpuPlacement('?gpu_layers=half'), { kind: 'half' });
  assert.deepEqual(probeGpuPlacement('?gpu_layers=0'),
    { kind: 'layers', count: 0 });
  assert.deepEqual(probeGpuPlacement('?gpu_layers=14'),
    { kind: 'layers', count: 14 });
  assert.throws(() => probeGpuPlacement('?gpu_layers=-1'), /gpu_layers/);
  assert.throws(() => probeGpuPlacement('?gpu_layers=1.5'), /gpu_layers/);
  assert.throws(() => probeGpuPlacement('?gpu_layers=abc'), /gpu_layers/);
  assert.throws(() => probeGpuPlacement('?gpu_layers='), /gpu_layers/);
});

function ggufString(text) {
  const body = Buffer.from(text, 'utf8');
  const head = Buffer.alloc(8);
  head.writeBigUInt64LE(BigInt(body.length));
  return Buffer.concat([head, body]);
}

function ggufHeader(entries, version = 3) {
  const parts = [Buffer.from('GGUF', 'ascii'), Buffer.alloc(4 + 8 + 8)];
  parts[1].writeUInt32LE(version, 0);
  parts[1].writeBigUInt64LE(0n, 4);
  parts[1].writeBigUInt64LE(BigInt(entries.length), 12);
  for (const entry of entries) {
    parts.push(ggufString(entry.key));
    const type = Buffer.alloc(4);
    type.writeUInt32LE(entry.type);
    parts.push(type, entry.value);
  }
  return new Uint8Array(Buffer.concat(parts));
}

function uintValue(type, value) {
  const out = Buffer.alloc(type === 10 ? 8 : 4);
  if (type === 10) out.writeBigUInt64LE(BigInt(value));
  else out.writeUInt32LE(value);
  return out;
}

test('GGUF scan skips string and array values to find the block count', () => {
  const arrayHead = Buffer.alloc(4 + 8);
  arrayHead.writeUInt32LE(4, 0);
  arrayHead.writeBigUInt64LE(3n, 4);
  const elements = Buffer.alloc(12);
  elements.writeUInt32LE(1, 0);
  elements.writeUInt32LE(2, 4);
  elements.writeUInt32LE(3, 8);
  const header = ggufHeader([
    { key: 'general.name', type: 8, value: ggufString('synthetic') },
    { key: 'some.array', type: 9, value: Buffer.concat([arrayHead, elements]) },
    { key: 'llama.block_count', type: 4, value: uintValue(4, 28) },
  ]);
  assert.deepEqual(scanGGUFBlockCount(header),
    { status: 'found', totalLayers: 28 });
  const wide = ggufHeader([
    { key: 'testarch.block_count', type: 10, value: uintValue(10, 36) },
  ]);
  assert.deepEqual(scanGGUFBlockCount(wide),
    { status: 'found', totalLayers: 36 });
});

test('GGUF scan skips a string array value to find the block count', () => {
  const arrayHead = Buffer.alloc(4 + 8);
  arrayHead.writeUInt32LE(8, 0);
  arrayHead.writeBigUInt64LE(2n, 4);
  const header = ggufHeader([
    {
      key: 'tokenizer.tokens', type: 9,
      value: Buffer.concat([arrayHead, ggufString('alpha-token'),
        ggufString('beta-token')]),
    },
    { key: 'llama.block_count', type: 4, value: uintValue(4, 28) },
  ]);
  assert.deepEqual(scanGGUFBlockCount(header),
    { status: 'found', totalLayers: 28 });
});

test('GGUF scan accepts versions 2 and 3 and refuses others', () => {
  const entries = [
    { key: 'llama.block_count', type: 4, value: uintValue(4, 28) },
  ];
  assert.deepEqual(scanGGUFBlockCount(ggufHeader(entries, 2)),
    { status: 'found', totalLayers: 28 });
  assert.deepEqual(scanGGUFBlockCount(ggufHeader(entries, 3)),
    { status: 'found', totalLayers: 28 });
  assert.throws(() => scanGGUFBlockCount(ggufHeader(entries, 1)),
    /version/);
  assert.throws(() => scanGGUFBlockCount(ggufHeader(entries, 4)),
    /version/);
});

test('GGUF scan distinguishes incomplete, absent, and malformed input', () => {
  const header = ggufHeader([
    { key: 'llama.block_count', type: 4, value: uintValue(4, 28) },
  ]);
  assert.deepEqual(scanGGUFBlockCount(header.slice(0, header.length - 2)),
    { status: 'incomplete' });
  const absent = ggufHeader([
    { key: 'general.name', type: 8, value: ggufString('synthetic') },
  ]);
  assert.deepEqual(scanGGUFBlockCount(absent), { status: 'absent' });
  assert.throws(() => scanGGUFBlockCount(new Uint8Array([1, 2, 3, 4])),
    /GGUF/);
});

test('bounded GGUF block count reads a Blob and refuses over-cap metadata', async () => {
  const header = ggufHeader([
    { key: 'llama.block_count', type: 4, value: uintValue(4, 28) },
  ]);
  assert.equal(await ggufBlockCount(new Blob([header])), 28);
  await assert.rejects(ggufBlockCount(new Blob([header]), 8),
    /metadata|cap|exceeds/);
  const absent = ggufHeader([
    { key: 'general.name', type: 8, value: ggufString('synthetic') },
  ]);
  await assert.rejects(ggufBlockCount(new Blob([absent])),
    /block_count|block count/);
});

test('bounded GGUF block count refuses a cache entry shape, not a Blob',
  async () => {
    const cacheEntry = {
      name: 'model.gguf', size: 666184064,
      metadata: { originalURL: 'https://example.invalid/m.gguf',
        originalSize: 666184064 },
    };
    await assert.rejects(ggufBlockCount(cacheEntry), /Blob/);
    await assert.rejects(ggufBlockCount(null), /Blob/);
  });

test('load options leave threads to the Wllama auto default', () => {
  // Kit measured 1/2/4/8 threads at 7.41/13.57/22.78/18.66 tok/s decode
  // on the 8-core reference host; 4 is Wllama's auto value there
  // (floor(hardwareConcurrency / 2), gated on SharedArrayBuffer). Pinning
  // a count here would fight that gate, so no n_threads crosses either
  // placement, and the cache identity stays thread-free.
  const entry = {
    id: '0.9B/1B-Q4_K_M', name: 'K2 Horizon 0.9B Q4', contextTokens: 4096,
  };
  for (const device of ['cpu', 'gpu']) {
    assert.equal('n_threads' in localModelLoadOptions(entry, device), false);
  }
  assert.equal(effectivePlacementIdentity(entry, 'cpu'),
    'ctx:4096,layers:0,jinja:1');
});

test('missing chat template error names the model or stays null', () => {
  assert.equal(missingChatTemplateError('Llama 3.2 3B Instruct Q4', null),
    'Llama 3.2 3B Instruct Q4 has no embedded chat template. ' +
    'Select another model.');
  assert.equal(missingChatTemplateError('Model B', ''),
    'Model B has no embedded chat template. Select another model.');
  assert.equal(missingChatTemplateError('Model B', '{% for m in messages %}'),
    null);
});
