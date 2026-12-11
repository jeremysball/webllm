// Only explicit model preparation may fetch a missing WASM runtime.
export async function prepareTerminalWasm(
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
