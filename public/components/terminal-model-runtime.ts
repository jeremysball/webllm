import { Wllama } from '@wllama/wllama';
import { findPreparedGGUF } from './prepare-gguf.js';

interface TerminalModel {
  readonly url: string;
  readonly bytes: number;
  readonly contextTokens: number;
}

type GPUNavigator = {
  readonly gpu?: { requestAdapter(): Promise<unknown> };
};

export async function preflightTerminalRuntime(
  device: 'cpu' | 'gpu', signal: AbortSignal,
): Promise<Blob> {
  const { gpu } = navigator as GPUNavigator;
  if (device === 'gpu' && !await gpu?.requestAdapter()) {
    throw new Error('No WebGPU adapter available.');
  }
  signal.throwIfAborted();
  const wasm = await prepareTerminalWasm(signal);
  signal.throwIfAborted();
  return wasm;
}

export async function loadTerminalModel(
  entry: TerminalModel, device: 'cpu' | 'gpu', wasm: Blob, signal: AbortSignal,
  options = {
    n_ctx: entry.contextTokens, jinja: true,
    default_template_kwargs: { reasoning_effort: 'low' },
  },
): Promise<Wllama> {
  const url = URL.createObjectURL(wasm);
  let instance: Wllama | undefined;
  try {
    instance = new Wllama({ default: url });
    const saved = await findPreparedGGUF(instance.modelManager,
      entry.url, signal);
    const validity: string | undefined = saved?.validate();
    if (saved?.size !== entry.bytes || validity !== 'valid') {
      throw new Error('Invalid local K2 Q4 package.');
    }
    await instance.loadModel(saved, {
      ...options,
      ...(device === 'cpu' ? { n_gpu_layers: 0 } : {}),
    });
    signal.throwIfAborted();
    if (!instance.getChatTemplate()) throw new Error('Missing K2 template.');
    return instance;
  } catch (error) {
    await instance?.exit().catch(() => {});
    throw error;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Only explicit model preparation may fetch a missing WASM runtime.
async function prepareTerminalWasm(
  signal: AbortSignal,
): Promise<Blob> {
  const version = document.querySelector<HTMLMetaElement>(
    'meta[name="gguf-runtime-version"]',
  )?.content;
  if (!version || !/^[\da-f]{64}$/u.test(version)) {
    throw new Error('This build does not identify its K2 runtime.');
  }
  const base = new URL('.', document.baseURI);
  const cache = await caches.open(`k2-horizon-runtimes:${base.pathname}`);
  const url = new URL('runtime/wasm/wllama.wasm', base);
  const key = `${url.href}?version=${version}`;
  const cached = await cache.match(key);
  if (cached) return cached.blob();
  const response = await fetch(url, {signal});
  if (!response.ok) throw new Error('K2 runtime download failed.');
  const bytes = await response.arrayBuffer();
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  const hex = Array.from(hash, b => b.toString(16).padStart(2, '0')).join('');
  if (hex !== version) throw new Error('K2 runtime integrity check failed.');
  signal.throwIfAborted();
  const wasm = new Blob([bytes], {type: 'application/wasm'});
  await cache.put(key, new Response(wasm));
  return wasm;
}
