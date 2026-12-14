// Opt-in WebNN benchmark counters. Disabled by default: when disabled every
// method is a no-op and timed() runs the work without recording, so normal
// inference pays only a branch. API (logical) bytes are element counts times
// the data-type width; they are not physical memory traffic. Completion is
// observed through the existing awaited output read, so wait time includes
// queued compute. No extra fences are taken inside timed runs.
import {summarizeTimings} from './webnn-timing.js';

export const PURPOSES = ['kv', 'activation', 'logits', 'input', 'other'];
export const PHASES = ['compile', 'prefill', 'decode', 'sampling', 'load'];
const DEVICES = new Set(['cpu', 'gpu', 'npu']);
const CALL_KINDS = new Set(['dispatch', 'read', 'write']);
const BYTES_PER_ELEMENT = {
  int8: 1, uint8: 1, int16: 2, uint16: 2, float16: 2,
  int32: 4, uint32: 4, float32: 4, int64: 8, uint64: 8, float64: 8,
};

export function logicalBytes(shape, dataType) {
  if (!Array.isArray(shape) || !shape.length) return 0;
  const width = BYTES_PER_ELEMENT[dataType];
  if (!width) return 0;
  let elements = 1;
  for (const dim of shape) {
    if (!Number.isFinite(dim) || dim < 0) return 0;
    elements *= dim;
  }
  return elements * width;
}

export function classifyTensorPurpose(name, tensor) {
  const key = String(name ?? '').toLowerCase();
  const shape = tensor?.shape;
  if (key.includes('logits')) return 'logits';
  if (key.includes('present') || key.includes('past') ||
      /(^|[._-])(key|value|kv)([._-]|$)/.test(key) || key.includes('kv')) return 'kv';
  // Retired KV tensors are identified by the cache shape (heads, slots, channels).
  if (Array.isArray(shape) && shape.length === 3 && shape[0] === 8 && shape[2] === 64) {
    return 'kv';
  }
  if (key.includes('input') || key.includes('position') || key.includes('attention') ||
      /(^|[._-])(mask|cos|sin)([._-]|$)/.test(key)) return 'input';
  if (key.includes('hidden') || key.includes('activation')) return 'activation';
  return 'other';
}

function validDevices(devices) {
  if (!Array.isArray(devices)) return [];
  return [...new Set(devices.filter((device) => DEVICES.has(device)))];
}

export function classifyObservedDevices(devices) {
  const unique = validDevices(devices);
  if (!unique.length) return 'unknown';
  return unique.length === 1 ? unique[0] : 'mixed';
}

// The request is recorded separately from evidence. Speed is never evidence.
export function deviceEvidence({requested, observed} = {}) {
  const requestedDevice = DEVICES.has(requested) ? requested : 'unknown';
  const observedDevices = validDevices(observed);
  const observedDevice = classifyObservedDevices(observedDevices);
  return {
    requestedDevice, observedDevice, observedDevices: [...observedDevices],
    fallback: (requestedDevice === 'npu' || requestedDevice === 'gpu') &&
      observedDevice === 'cpu',
  };
}

function emptyPhase() {
  return {count: 0, totalMs: 0, submitMs: 0, waitMs: 0};
}
function emptyPurpose() {
  return {calls: 0, bytes: 0, dispatches: 0, reads: 0, writes: 0};
}

export function createBenchmarkCounters({enabled = false, now} = {}) {
  const clock = typeof now === 'function' ? now : () => performance.now();
  const phases = Object.fromEntries(PHASES.map((phase) => [phase, emptyPhase()]));
  const byPurpose = Object.fromEntries(PURPOSES.map((purpose) => [purpose, emptyPurpose()]));
  const decodeSamples = [];
  const phaseStarts = new Map();
  let coldMs = null, warmFirstTokenMs = null;
  let requested = 'unknown', observed = [];

  const counters = {
    enabled: Boolean(enabled),
    setRequestedDevice(device) {
      if (DEVICES.has(device)) requested = device;
    },
    observeDevices(devices) {
      for (const device of validDevices(devices)) {
        if (!observed.includes(device)) observed.push(device);
      }
    },
    beginPhase(phase) {
      if (!enabled || !phases[phase]) return;
      phaseStarts.set(phase, clock());
    },
    endPhase(phase) {
      if (!enabled || !phases[phase] || !phaseStarts.has(phase)) return;
      const ms = clock() - phaseStarts.get(phase);
      phaseStarts.delete(phase);
      phases[phase].count++;
      phases[phase].totalMs += ms;
    },
    // Runs fn, records the synchronous submission span separately from the
    // awaited completion span. Returns all three so callers can report the
    // split instead of a single blended duration.
    async timed(phase, fn) {
      if (!enabled || !phases[phase]) {
        return {value: await fn(), submitMs: null, completionMs: null, waitMs: null};
      }
      const start = clock();
      let pending;
      try {
        pending = fn();
      } catch (error) {
        const submitMs = clock() - start;
        phases[phase].count++;
        phases[phase].submitMs += submitMs;
        phases[phase].totalMs += submitMs;
        throw error;
      }
      const submitMs = clock() - start;
      try {
        const value = await pending;
        const completionMs = clock() - start;
        phases[phase].count++;
        phases[phase].submitMs += submitMs;
        phases[phase].waitMs += Math.max(0, completionMs - submitMs);
        phases[phase].totalMs += completionMs;
        return {value, submitMs, completionMs, waitMs: Math.max(0, completionMs - submitMs)};
      } catch (error) {
        const completionMs = clock() - start;
        phases[phase].count++;
        phases[phase].submitMs += submitMs;
        phases[phase].waitMs += Math.max(0, completionMs - submitMs);
        phases[phase].totalMs += completionMs;
        throw error;
      }
    },
    recordCall(kind, purpose, bytes) {
      if (!enabled || !CALL_KINDS.has(kind) || !byPurpose[purpose]) return;
      if (!Number.isFinite(bytes) || bytes < 0) return;
      const entry = byPurpose[purpose];
      entry.calls++;
      entry.bytes += bytes;
      if (kind === 'dispatch') entry.dispatches++;
      else if (kind === 'read') entry.reads++;
      else entry.writes++;
    },
    noteColdLoad(ms) {
      if (enabled && Number.isFinite(ms) && ms >= 0) coldMs = ms;
    },
    noteWarmFirstToken(ms) {
      if (enabled && Number.isFinite(ms) && ms >= 0) warmFirstTokenMs = ms;
    },
    noteDecode(ms) {
      if (enabled && Number.isFinite(ms) && ms >= 0) decodeSamples.push(ms);
    },
    // Performance marks are for separate diagnostic trace runs only; they
    // are never taken implicitly during timed benchmark runs.
    mark(name) {
      if (!enabled) return;
      try { globalThis.performance?.mark(`webnn-bench:${name}`); } catch { /* traces are optional */ }
    },
    reset() {
      for (const phase of PHASES) phases[phase] = emptyPhase();
      for (const purpose of PURPOSES) byPurpose[purpose] = emptyPurpose();
      decodeSamples.length = 0;
      phaseStarts.clear();
      coldMs = warmFirstTokenMs = null;
      observed = [];
    },
    snapshot() {
      const evidence = deviceEvidence({requested, observed});
      return {
        enabled: Boolean(enabled),
        requestedDevice: evidence.requestedDevice,
        observedDevice: evidence.observedDevice,
        observedDevices: evidence.observedDevices,
        fallback: evidence.fallback,
        coldMs, warmFirstTokenMs,
        steady: summarizeTimings(decodeSamples),
        phases: Object.fromEntries(PHASES.map((phase) => [phase, {...phases[phase]}])),
        byPurpose: Object.fromEntries(PURPOSES.map((purpose) => [purpose, {...byPurpose[purpose]}])),
        logicalBytesTotal: PURPOSES.reduce((sum, purpose) => sum + byPurpose[purpose].bytes, 0),
      };
    },
  };
  return counters;
}

// Wrap an MLContext so dispatch/readTensor/writeTensor are counted. Returns
// undefined when counters are disabled (callers branch on that, mirroring
// observeDispatch). purposeForTensor(name, tensor) defaults to name/shape
// classification; writes carry no name, so callers with labelled tensors
// should pass an explicit mapping.
export function instrumentContext(context, counters, {purposeForTensor} = {}) {
  if (!counters?.enabled || !context) return undefined;
  const purposeFor = purposeForTensor ??
    ((name, tensor) => classifyTensorPurpose(name, tensor));
  const originals = new Map();
  function wrap(method, record) {
    const original = context[method];
    if (typeof original !== 'function') return;
    originals.set(method, {hadOwn: Object.hasOwn(context, method), original});
    context[method] = function (...args) {
      const result = original.apply(this, args);
      record(...args, result);
      return result;
    };
  }
  wrap('dispatch', (graph, _inputs, outputs) => {
    counters.observeDevices(graph?.devices);
    if (outputs && typeof outputs === 'object') {
      for (const [name, tensor] of Object.entries(outputs)) {
        counters.recordCall('dispatch', purposeFor(name, tensor),
          logicalBytes(tensor?.shape, tensor?.dataType));
      }
    }
  });
  wrap('readTensor', (tensor) => {
    counters.recordCall('read', purposeFor('', tensor),
      logicalBytes(tensor?.shape, tensor?.dataType));
  });
  wrap('writeTensor', (tensor, data) => {
    const bytes = Number.isFinite(data?.byteLength) ? data.byteLength :
      logicalBytes(tensor?.shape, tensor?.dataType);
    counters.recordCall('write', purposeFor('', tensor), bytes);
  });
  return {
    restore() {
      for (const [method, {hadOwn, original}] of originals) {
        if (hadOwn) context[method] = original;
        else delete context[method];
      }
      originals.clear();
    },
  };
}
