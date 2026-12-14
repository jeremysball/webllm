// Controlled synthetic round-trip experiment: the same graph work runs once
// through a JavaScript host path (write + dispatch + read every step) and
// once through retained WebNN tensors (ping-pong buffers, one final read).
// Both paths must produce matching output within the preregistered tolerance
// before any timing is reported. Unsupported paths are surfaced explicitly.
// Timing is measured by the caller-supplied clock around each path's awaited
// completion, so queued compute is included in both paths equally.
import {summarizeTimings} from './webnn-timing.js';

export const SYNTHETIC_SIZES = [16, 64, 256, 1024];
export const DEFAULT_TOLERANCE = {atol: 0.05, rtol: 0.01};

function topId(values) {
  let top = -1, max = -Infinity;
  for (let i = 0; i < values.length; i++) {
    if (values[i] > max) { max = values[i]; top = i; }
  }
  return top;
}

export function compareOutputs(host, resident, {atol = 0.05, rtol = 0.01} = {}) {
  if (host.length !== resident.length) {
    return {matches: false, maxAbsDiff: Infinity, violations: Math.abs(host.length - resident.length), topIdMatches: false};
  }
  let maxAbsDiff = 0, violations = 0;
  for (let i = 0; i < host.length; i++) {
    const h = host[i], r = resident[i];
    if (!Number.isFinite(h) || !Number.isFinite(r)) { violations++; continue; }
    const diff = Math.abs(h - r);
    if (diff > maxAbsDiff) maxAbsDiff = diff;
    if (diff > atol + rtol * Math.abs(h)) violations++;
  }
  const topIdMatches = host.length > 0 && topId(host) === topId(resident);
  return {matches: violations === 0 && topIdMatches, maxAbsDiff, violations, topIdMatches};
}

function medianOf(values) {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

export function pairedStats(pairs) {
  const hostMs = pairs.map((pair) => pair.hostMs);
  const residentMs = pairs.map((pair) => pair.residentMs);
  const deltasMs = pairs.map((pair) => pair.hostMs - pair.residentMs);
  const host = summarizeTimings(hostMs);
  const resident = summarizeTimings(residentMs);
  return {
    count: pairs.length, deltasMs,
    medianDeltaMs: medianOf(deltasMs),
    medianHostMs: host.medianMs, p95HostMs: host.p95Ms,
    medianResidentMs: resident.medianMs, p95ResidentMs: resident.p95Ms,
    minDeltaMs: deltasMs.length ? Math.min(...deltasMs) : null,
    maxDeltaMs: deltasMs.length ? Math.max(...deltasMs) : null,
  };
}

function isUnsupported(error) {
  return error?.name === 'NotSupportedError' || error?.unsupported === true ||
    /unsupported/i.test(error?.message ?? '');
}

function errorText(error) {
  return `${error?.name ?? 'Error'}: ${error?.message ?? String(error)}`;
}

export async function runPairedExperiment({
  runHost, runResident, sizes = SYNTHETIC_SIZES, repetitions = 5, warmup = 2,
  clock = () => performance.now(), signal, tolerance = DEFAULT_TOLERANCE,
} = {}) {
  if (typeof runHost !== 'function' || typeof runResident !== 'function') {
    throw new TypeError('runPairedExperiment needs runHost and runResident functions.');
  }
  const results = [];
  const measure = async (path, size) => {
    const start = clock();
    const out = await path(size);
    return {output: out?.output ?? [], logicalBytes: out?.logicalBytes ?? 0,
      ms: Number.isFinite(out?.ms) ? out.ms : clock() - start};
  };
  for (const size of sizes) {
    const entry = {size, status: 'insufficient', pairs: [], errors: [],
      logicalBytesPerRun: 0, stats: pairedStats([])};
    results.push(entry);
    if (!SYNTHETIC_SIZES.includes(size)) {
      entry.status = 'unsupported';
      entry.errors.push('size is not in the synthetic allowlist');
      continue;
    }
    if (signal?.aborted) { entry.status = 'interrupted'; entry.errors.push('aborted before start'); continue; }
    try {
      // Warm up both paths equally before any measured repetition.
      for (let w = 0; w < warmup; w++) {
        signal?.throwIfAborted();
        const h = await measure(runHost, size);
        const r = await measure(runResident, size);
        if (!compareOutputs(h.output, r.output, tolerance).matches) {
          entry.status = 'invalid-output';
          break;
        }
      }
      if (entry.status === 'invalid-output') continue;
      const pairs = [];
      for (let rep = 0; rep < repetitions; rep++) {
        signal?.throwIfAborted();
        const hostFirst = rep % 2 === 0;
        let h, r;
        if (hostFirst) { h = await measure(runHost, size); r = await measure(runResident, size); }
        else { r = await measure(runResident, size); h = await measure(runHost, size); }
        const cmp = compareOutputs(h.output, r.output, tolerance);
        if (!cmp.matches) { entry.status = 'invalid-output'; pairs.length = 0; break; }
        if (rep === 0) entry.logicalBytesPerRun = h.logicalBytes;
        pairs.push({hostMs: h.ms, residentMs: r.ms,
          order: hostFirst ? 'host-first' : 'resident-first', maxAbsDiff: cmp.maxAbsDiff});
      }
      if (entry.status === 'invalid-output') continue;
      if (pairs.length === repetitions) {
        entry.status = 'ok';
        entry.pairs = pairs;
        entry.stats = pairedStats(pairs);
      }
    } catch (error) {
      if (signal?.aborted || error?.name === 'AbortError') {
        entry.status = 'interrupted';
      } else if (isUnsupported(error)) {
        entry.status = 'unsupported';
      } else {
        entry.status = 'error';
      }
      entry.pairs = [];
      entry.errors.push(errorText(error));
    }
  }
  const valid = results.length > 0 && results.every((entry) => entry.status === 'ok');
  const firstBad = results.find((entry) => entry.status !== 'ok');
  return {
    schema: 'webllm-roundtrip-v1', valid,
    decision: valid ? 'complete' : (firstBad?.status ?? 'insufficient'),
    sizes: results,
  };
}

function toFloat32(buffer) {
  if (buffer instanceof Float32Array) return buffer;
  if (buffer?.buffer instanceof ArrayBuffer) {
    return new Float32Array(buffer.buffer, buffer.byteOffset ?? 0,
      buffer.length ?? buffer.byteLength / 4);
  }
  return new Float32Array(buffer);
}

function seedData(size) {
  const data = new Float32Array(size * size);
  for (let i = 0; i < data.length; i++) data[i] = ((i * 7) % 13) - 6;
  return data;
}

// Browser-side synthetic runner over a real MLContext. The graph is a
// size×size matmul against the identity; the host path round-trips through
// JavaScript after every dispatch, the resident path keeps tensors on the
// device and ping-pongs between two buffers, reading once at the end. Both
// end at an awaited readTensor, so completion points match.
export function createSyntheticWebNNRunner({context, MLGraphBuilder: Builder} = {}) {
  if (!context || typeof Builder !== 'function') {
    throw new TypeError('createSyntheticWebNNRunner needs an MLContext and MLGraphBuilder.');
  }
  for (const method of ['createTensor', 'writeTensor', 'dispatch', 'readTensor']) {
    if (typeof context[method] !== 'function') {
      throw new TypeError(`MLContext is missing ${method}.`);
    }
  }
  async function buildGraph(size) {
    const desc = {dataType: 'float32', shape: [size, size]};
    const builder = new Builder(context);
    const input = builder.input('input', desc);
    const identity = new Float32Array(size * size);
    for (let i = 0; i < size; i++) identity[i * size + i] = 1;
    const weights = builder.constant(desc, identity);
    return builder.build({output: builder.matmul(input, weights)});
  }
  async function runHost(size, {iterations = 8} = {}) {
    const desc = {dataType: 'float32', shape: [size, size], writable: true, readable: true};
    const graph = await buildGraph(size);
    const input = await context.createTensor(desc);
    const output = await context.createTensor(desc);
    let data = seedData(size);
    let logicalBytes = 0;
    try {
      for (let i = 0; i < iterations; i++) {
        context.writeTensor(input, data);
        logicalBytes += data.byteLength;
        context.dispatch(graph, {input}, {output});
        const read = await context.readTensor(output);
        data = toFloat32(read);
        logicalBytes += data.byteLength;
      }
      return {output: Float32Array.from(data), logicalBytes, devices: [...(graph.devices ?? [])]};
    } finally {
      input.destroy?.();
      output.destroy?.();
    }
  }
  async function runResident(size, {iterations = 8} = {}) {
    const desc = {dataType: 'float32', shape: [size, size], writable: true, readable: true};
    const graph = await buildGraph(size);
    const ping = await context.createTensor(desc);
    const pong = await context.createTensor(desc);
    const buffers = [ping, pong];
    let current = 0;
    try {
      context.writeTensor(buffers[current], seedData(size));
      let logicalBytes = size * size * 4;
      for (let i = 0; i < iterations; i++) {
        const next = 1 - current;
        context.dispatch(graph, {input: buffers[current]}, {output: buffers[next]});
        current = next;
      }
      const read = await context.readTensor(buffers[current]);
      return {output: Float32Array.from(toFloat32(read)), logicalBytes,
        devices: [...(graph.devices ?? [])]};
    } finally {
      ping.destroy?.();
      pong.destroy?.();
    }
  }
  return {runHost, runResident};
}
