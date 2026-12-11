// Let queued input and a paint run between loading units. This cannot interrupt a native call already in progress.
export async function paintCheckpoint(signal) {
  signal?.throwIfAborted();
  await new Promise(resolve => {
    let frame;
    const finish = () => {
      clearTimeout(fallback);
      if (frame !== undefined) cancelAnimationFrame(frame);
      signal?.removeEventListener('abort', finish);
      resolve();
    };
    const fallback = setTimeout(finish, 75);
    signal?.addEventListener('abort', finish, { once: true });
    if (typeof requestAnimationFrame === 'function')
      frame = requestAnimationFrame(() => { frame = requestAnimationFrame(finish); });
  });
  signal?.throwIfAborted();
}

export function inputCheckpoint(signal, budgetMs = 8) {
  let start = performance.now();
  return async () => {
    if (performance.now() - start < budgetMs) return;
    signal?.throwIfAborted();
    if (typeof globalThis.scheduler?.yield === 'function') await globalThis.scheduler.yield();
    else await new Promise(resolve => setTimeout(resolve, 0));
    signal?.throwIfAborted();
    start = performance.now();
  };
}
