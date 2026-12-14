export interface LocalModelIdentity {
  readonly id: string;
  readonly name: string;
  readonly contextTokens: number;
  // Load-time template kwargs declared by the catalog entry itself.
  // Only unsupported entries carry this (preserving their prior
  // default); thinking-supported entries serialize per request.
  readonly defaultTemplateKwargs?: {
    readonly reasoning_effort: string;
  };
}

export interface LocalModelLoadOptions {
  n_ctx: number;
  jinja: true;
  default_template_kwargs?: { reasoning_effort: string };
  n_gpu_layers?: number;
}

export interface LocalModelDecision {
  modelKey: string;
  statusText: string;
  needsLoad: boolean;
  needsEviction: boolean;
}

export type GGUFBlockCountScan =
  | { readonly status: 'found'; readonly totalLayers: number }
  | { readonly status: 'incomplete' }
  | { readonly status: 'absent' };

export const GGUF_METADATA_CAP_BYTES = 32 * 1024 * 1024;

const ggufValueSizes: Readonly<Record<number, number>> = {
  0: 1, 1: 1, 2: 2, 3: 2, 4: 4, 5: 4, 6: 4, 7: 1, 10: 8, 11: 8, 12: 8,
};

export function scanGGUFBlockCount(
  bytes: Uint8Array,
): GGUFBlockCountScan {
  if (bytes.length < 4) return { status: 'incomplete' };
  const magic = String.fromCharCode(...bytes.subarray(0, 4));
  if (magic !== 'GGUF') {
    throw new Error('Not a GGUF file: bad magic.');
  }
  if (bytes.length < 8) return { status: 'incomplete' };
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const version = view.getUint32(4, true);
  if (version !== 2 && version !== 3) {
    throw new Error(`Unsupported GGUF version ${String(version)}.`);
  }
  if (bytes.length < 24) return { status: 'incomplete' };
  const kvCount = view.getBigUint64(16, true);
  const decoder = new TextDecoder();
  let offset = 24;
  const incomplete = (): GGUFBlockCountScan => ({ status: 'incomplete' });
  const readLength = (): number | undefined => {
    if (offset + 8 > bytes.length) return undefined;
    const size = view.getBigUint64(offset, true);
    offset += 8;
    if (size > BigInt(bytes.length - offset)) return undefined;
    return Number(size);
  };
  const readKey = (): string | undefined => {
    const length = readLength();
    if (length === undefined) return undefined;
    const text = decoder.decode(bytes.subarray(offset, offset + length));
    offset += length;
    return text;
  };
  const skipString = (): boolean => {
    const length = readLength();
    if (length === undefined) return false;
    offset += length;
    return true;
  };
  const skipValue = (type: number): boolean => {
    const fixed = ggufValueSizes[type];
    if (type === 8) return skipString();
    if (type === 9) {
      if (offset + 12 > bytes.length) return false;
      const elementType = view.getUint32(offset, true);
      const count = view.getBigUint64(offset + 4, true);
      offset += 12;
      if (elementType === 8) {
        for (let index = 0n; index < count; index++) {
          if (!skipString()) return false;
        }
        return true;
      }
      const elementSize = ggufValueSizes[elementType];
      if (elementSize === undefined) {
        throw new Error('Unsupported GGUF metadata type ' +
          `${String(elementType)}.`);
      }
      if (count > BigInt(Math.floor(
        (bytes.length - offset) / elementSize))) return false;
      offset += Number(count) * elementSize;
      return true;
    }
    if (fixed === undefined) {
      throw new Error(`Unsupported GGUF metadata type ${String(type)}.`);
    }
    if (offset + fixed > bytes.length) return false;
    offset += fixed;
    return true;
  };
  for (let index = 0n; index < kvCount; index++) {
    const key = readKey();
    if (key === undefined || offset + 4 > bytes.length) return incomplete();
    const type = view.getUint32(offset, true);
    offset += 4;
    if (key.endsWith('.block_count')) {
      const total = readBlockCount(view, bytes, type, offset);
      if (total === undefined) return incomplete();
      return { status: 'found', totalLayers: total };
    }
    if (!skipValue(type)) return incomplete();
  }
  return { status: 'absent' };
}

function readBlockCount(
  view: DataView, bytes: Uint8Array, type: number, offset: number,
): number | undefined {
  const readers: Readonly<Record<number, () => bigint>> = {
    0: () => BigInt(view.getUint8(offset)),
    1: () => BigInt(view.getInt8(offset)),
    2: () => BigInt(view.getUint16(offset, true)),
    3: () => BigInt(view.getInt16(offset, true)),
    4: () => BigInt(view.getUint32(offset, true)),
    5: () => BigInt(view.getInt32(offset, true)),
    10: () => view.getBigUint64(offset, true),
    11: () => view.getBigInt64(offset, true),
  };
  const read = readers[type];
  if (!read) {
    throw new Error(`Unsupported GGUF block_count type ${String(type)}.`);
  }
  const size = ggufValueSizes[type] ?? 0;
  if (offset + size > bytes.length) return undefined;
  const value = read();
  if (value <= 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new Error(`Invalid GGUF block_count ${String(value)}.`);
  }
  return Number(value);
}

export async function ggufBlockCount(
  source: Blob, maxReadBytes: number = GGUF_METADATA_CAP_BYTES,
): Promise<number> {
  const candidate: unknown = source;
  const notBlob = new Error('GGUF source is not a Blob. ' +
    'Open the cached model shards first.');
  if (candidate === null || typeof candidate !== 'object') throw notBlob;
  const probe = candidate as {
    readonly slice?: unknown; readonly size?: unknown;
  };
  if (typeof probe.slice !== 'function' ||
    typeof probe.size !== 'number') {
    throw notBlob;
  }
  if (!Number.isSafeInteger(maxReadBytes) || maxReadBytes <= 0) {
    throw new Error('Invalid GGUF metadata read cap.');
  }
  if (source.size === 0) {
    throw new Error('GGUF file is empty: no block_count metadata.');
  }
  const limit = Math.min(source.size, maxReadBytes);
  let readSize = Math.min(limit, 256 * 1024);
  for (;;) {
    const bytes = new Uint8Array(
      await source.slice(0, readSize).arrayBuffer());
    const scan = scanGGUFBlockCount(bytes);
    if (scan.status === 'found') return scan.totalLayers;
    if (scan.status === 'absent') {
      throw new Error('GGUF metadata has no block_count entry.');
    }
    if (readSize >= limit) {
      if (limit < source.size) {
        throw new Error('GGUF metadata exceeds the read cap ' +
          `of ${String(maxReadBytes)} bytes before the block_count entry.`);
      }
      throw new Error('GGUF metadata is truncated before block_count.');
    }
    readSize = Math.min(limit, readSize * 2);
  }
}

export function halfGpuLayerCount(totalLayers: number): number {
  if (!Number.isSafeInteger(totalLayers) || totalLayers < 2) {
    throw new Error('Cannot derive a half layer count from ' +
      `${String(totalLayers)} layers.`);
  }
  return Math.floor(totalLayers / 2);
}

// Page-lifetime remembered derived half counts, keyed by catalog
// entry id. Scalar only — never a Blob or model copy. Set only after
// the cached file passed validation and its header scan succeeded,
// so an unchanged loaded instance can skip cache resolution entirely.
const rememberedHalfCounts = new Map<string, number>();

export function rememberedHalfGpuLayers(entryId: string): number | undefined {
  return rememberedHalfCounts.get(entryId);
}

export function rememberHalfGpuLayers(entryId: string, count: number): void {
  rememberedHalfCounts.set(entryId, validGpuLayers(count));
}

function validGpuLayers(gpuLayers: number): number {
  if (!Number.isSafeInteger(gpuLayers) || gpuLayers < 0) {
    throw new Error(`Invalid GPU layer count ${String(gpuLayers)}.`);
  }
  return gpuLayers;
}

export function gpuLayersCacheIdentity(gpuLayers: number): string {
  return `layers:${String(validGpuLayers(gpuLayers))}`;
}

export type ProbeGpuPlacement =
  | { readonly kind: 'legacy' }
  | { readonly kind: 'half' }
  | { readonly kind: 'layers'; readonly count: number };

export function probeGpuPlacement(search: string): ProbeGpuPlacement {
  const value = new URLSearchParams(search).get('gpu_layers');
  if (value === null || value === 'max') return { kind: 'legacy' };
  if (value === 'half') return { kind: 'half' };
  if (/^\d+$/u.test(value)) {
    const count = Number(value);
    if (Number.isSafeInteger(count)) return { kind: 'layers', count };
  }
  throw new Error('Invalid gpu_layers probe value. Use half, max, ' +
    'or a non-negative integer layer count.');
}

export function localModelDecision(
  loadedModel: string | undefined, device: string, entryId: string,
  identity: string,
): LocalModelDecision {
  if (!identity) {
    throw new Error('Missing cache identity for local model load.');
  }
  const modelKey = device + '/' + entryId + '/' + identity;
  const needsLoad = loadedModel !== modelKey;
  return {
    modelKey,
    statusText: needsLoad
      ? 'Checking model cache…'
      : 'Starting the local run…',
    needsLoad,
    needsEviction: needsLoad && Boolean(loadedModel),
  };
}

export function localModelLoadOptions(
  entry: LocalModelIdentity, device: string, gpuLayers?: number,
): LocalModelLoadOptions {
  // No n_threads, deliberately: Wllama's default is
  // floor(hardwareConcurrency / 2) when SharedArrayBuffer multithreading
  // is supported, else one thread. Measured on the 8-core reference host
  // (Kit direct comparison, same GGUF/contract): 1/2/4/8 threads gave
  // 7.41/13.57/22.78/18.66 tok/s decode and best TTFT at 4 — the auto
  // value. The observed count belongs in diagnostics (noteWllamaThreads),
  // not in a pinned request the isolation gate would silently override.
  const options: LocalModelLoadOptions = {
    n_ctx: entry.contextTokens,
    jinja: true,
  };
  // Thinking-supported entries serialize per request
  // (chat_template_kwargs), so no load-time kwargs are set for them and
  // the model default applies until on/off is picked. Entries that
  // declare defaultTemplateKwargs keep that load-time default; the
  // cache identity records it, so changing it reloads the model.
  if (entry.defaultTemplateKwargs !== undefined) {
    options.default_template_kwargs = {
      reasoning_effort: entry.defaultTemplateKwargs.reasoning_effort,
    };
  }
  if (gpuLayers !== undefined) {
    const count = validGpuLayers(gpuLayers);
    if (device === 'cpu' && count > 0) {
      throw new Error('CPU placement cannot request GPU layers. ' +
        'Select the GPU backend for an explicit layer count.');
    }
    options.n_gpu_layers = count;
  } else if (device === 'cpu') {
    options.n_gpu_layers = 0;
  }
  return options;
}

export function loadOptionsCacheIdentity(
  options: LocalModelLoadOptions,
): string {
  if (!Number.isSafeInteger(options.n_ctx) || options.n_ctx <= 0) {
    throw new Error(`Invalid context token count ${String(options.n_ctx)}.`);
  }
  const jinja: unknown = options.jinja;
  if (jinja !== true) {
    throw new Error('Load options cache identity requires jinja mode.');
  }
  let identity = `ctx:${String(options.n_ctx)}`;
  if (options.n_gpu_layers !== undefined) {
    identity += `,${gpuLayersCacheIdentity(options.n_gpu_layers)}`;
  }
  identity += ',jinja:1';
  const kwargs = options.default_template_kwargs;
  if (kwargs !== undefined) {
    const effort = kwargs.reasoning_effort;
    if (typeof effort !== 'string' || !/^[A-Za-z0-9_-]+$/u.test(effort)) {
      throw new Error('Invalid template kwargs in load options.');
    }
    identity += `,kwargs:reasoning_effort=${effort}`;
  }
  return identity;
}

export function effectivePlacementIdentity(
  entry: LocalModelIdentity, device: string, gpuLayers?: number,
): string {
  return loadOptionsCacheIdentity(
    localModelLoadOptions(entry, device, gpuLayers));
}

export interface LocalModelCaller {
  readonly evictLoaded: () => Promise<void>;
  readonly loadModel: () => Promise<void>;
}

export async function runLocalModelLoad(
  loadedModel: string | undefined, decision: LocalModelDecision,
  caller: LocalModelCaller,
): Promise<string> {
  if (!decision.needsLoad) return loadedModel ?? decision.modelKey;
  if (decision.needsEviction) await caller.evictLoaded();
  await caller.loadModel();
  return decision.modelKey;
}

export function webgpuAdapterError(
  device: string, hasAdapter: boolean,
): string | null {
  if (device === 'gpu' && !hasAdapter) {
    return 'No WebGPU adapter is available. Select CPU (Wasm).';
  }
  return null;
}

export function missingChatTemplateError(
  entryName: string, chatTemplate: string | null,
): string | null {
  if (chatTemplate) return null;
  return entryName + ' has no embedded chat template. ' +
    'Select another model.';
}
