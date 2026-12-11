// Observe only the MLContext owned by this model. A WebNN tensor handle and
// the physical device reported by its compiled graph are distinct observations.
export function observeDispatch(context, {allReads = false} = {}) {
  const dispatch = context.dispatch;
  if (typeof dispatch !== 'function') return;
  let calls = 0, callsWithDevices = 0, capacity = 0, reads = 0;
  let readTensorCalls = 0;
  const devices = new Set(), cacheDevices = new Set();
  function isKV(tensor) {
    const shape = tensor?.shape;
    return shape?.length === 3 && shape[0] === 8 &&
      ((shape[2] === 64 && (shape[1] === capacity || shape[1] === capacity - 1)) ||
       (shape[1] === 64 && shape[2] === capacity));
  }
  try {
    Object.defineProperty(context, 'dispatch', { configurable: true, value(graph, inputs, outputs) {
      const result = dispatch.call(this, graph, inputs, outputs);
      calls++;
      const kv = capacity && Object.values(outputs).some(isKV);
      if (graph.devices?.length) callsWithDevices++;
      for (const device of graph.devices ?? []) {
        devices.add(device);
        if (kv) cacheDevices.add(device);
      }
      return result;
    } });
  } catch { return; }
  let observesReads = false;
  const read = context.readTensor;
  if (typeof read === 'function') {
    try {
      Object.defineProperty(context, 'readTensor', { configurable: true, value(tensor, ...args) {
        if (allReads) readTensorCalls++;
        if (capacity && isKV(tensor)) reads++;
        return read.call(this, tensor, ...args);
      } });
      observesReads = true;
    } catch {} // Generation also works when browser methods cannot be instrumented.
  }
  return {
    watchKV(slots) { capacity = slots; },
    reset() { calls = callsWithDevices = reads = readTensorCalls = 0; devices.clear(); cacheDevices.clear(); },
    report() {
      return { calls, callsWithDevices, devices: [...devices],
        ...(allReads && observesReads ? {readTensorCalls} : {}), ...(capacity ? {
        cacheDevices: [...cacheDevices], cacheReads: observesReads ? reads : undefined,
      } : {}) };
    },
  };
}
