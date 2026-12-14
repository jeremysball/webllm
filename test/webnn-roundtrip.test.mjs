import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  compareOutputs, pairedStats, runPairedExperiment, createSyntheticWebNNRunner,
  SYNTHETIC_SIZES,
} from '../public/webnn-roundtrip-experiment.js';

test('compareOutputs applies preregistered tolerance and exact top match', () => {
  const ok = compareOutputs([1, 2, 3], [1.01, 2.02, 2.99]);
  assert.equal(ok.matches, true);
  assert.equal(ok.topIdMatches, true);
  assert.equal(ok.violations, 0);
  const bad = compareOutputs([1, 2, 3], [1, 9, 3]);
  assert.equal(bad.matches, false);
  assert.equal(bad.topIdMatches, false);
  assert.ok(bad.violations >= 1);
  assert.equal(compareOutputs([1], [1, 2]).matches, false);
});

test('pairedStats reports raw deltas, medians and p95 per path', () => {
  const s = pairedStats([
    {hostMs: 100, residentMs: 80},
    {hostMs: 110, residentMs: 90},
    {hostMs: 90, residentMs: 70},
  ]);
  assert.equal(s.count, 3);
  assert.deepEqual(s.deltasMs, [20, 20, 20]);
  assert.equal(s.medianDeltaMs, 20);
  assert.equal(s.medianHostMs, 100);
  assert.equal(s.medianResidentMs, 80);
  assert.equal(s.p95HostMs, 110);
  assert.equal(s.p95ResidentMs, 90);
  assert.equal(pairedStats([]).count, 0);
  assert.equal(pairedStats([]).medianDeltaMs, null);
});

test('paired experiment alternates order, warms up, and gates on correctness', async () => {
  const order = [];
  const host = async (size) => { order.push('host'); return {output: [size, 1], logicalBytes: size * 8}; };
  const resident = async (size) => { order.push('resident'); return {output: [size, 1], logicalBytes: 0}; };
  let t = 0;
  const clock = () => (t += 10);
  const r = await runPairedExperiment({
    runHost: host, runResident: resident, sizes: [64],
    repetitions: 5, warmup: 2, clock,
  });
  assert.equal(r.valid, true);
  assert.equal(r.decision, 'complete');
  const size = r.sizes[0];
  assert.equal(size.status, 'ok');
  assert.equal(size.pairs.length, 5);
  // 2 warmups per path, then paired reps alternate first-runner.
  assert.deepEqual(order.slice(0, 4), ['host', 'resident', 'host', 'resident']);
  assert.equal(order[4], 'host');
  assert.equal(order[5], 'resident');
  assert.equal(order[6], 'resident');
  assert.equal(size.stats.count, 5);
  assert.equal(size.logicalBytesPerRun, 512);
});

test('drift invalidates the size and forbids speed claims', async () => {
  const r = await runPairedExperiment({
    runHost: async () => ({output: [1, 2], logicalBytes: 16}),
    runResident: async () => ({output: [1, 99], logicalBytes: 0}),
    sizes: [16], repetitions: 5, warmup: 2, clock: () => 0,
  });
  assert.equal(r.valid, false);
  assert.equal(r.sizes[0].status, 'invalid-output');
  assert.equal(r.sizes[0].pairs.length, 0);
});

test('unsupported resident path is surfaced explicitly, not timed', async () => {
  const err = new Error('no ml-tensor binding');
  err.name = 'NotSupportedError';
  const r = await runPairedExperiment({
    runHost: async () => ({output: [1], logicalBytes: 8}),
    runResident: async () => { throw err; },
    sizes: [16], repetitions: 5, warmup: 2, clock: () => 0,
  });
  assert.equal(r.valid, false);
  assert.equal(r.sizes[0].status, 'unsupported');
  assert.match(r.sizes[0].errors[0], /NotSupportedError/);
});

test('interrupted run excludes the size with a reason', async () => {
  const ac = new AbortController();
  ac.abort();
  const r = await runPairedExperiment({
    runHost: async () => ({output: [1], logicalBytes: 8}),
    runResident: async () => ({output: [1], logicalBytes: 0}),
    sizes: [16], repetitions: 5, warmup: 0, clock: () => 0, signal: ac.signal,
  });
  assert.equal(r.sizes[0].status, 'interrupted');
  assert.equal(r.valid, false);
});

test('synthetic sizes are the bounded allowlist set', () => {
  assert.deepEqual(SYNTHETIC_SIZES, [16, 64, 256, 1024]);
});

function fakeWebNN() {
  const reads = [];
  const writes = [];
  const tensors = new Map();
  let clock = 0;
  const context = {
    async createTensor(desc) {
      const t = {desc, data: null, ['Symbol.toStringTag']: 'MLTensor'};
      tensors.set(t, desc);
      return t;
    },
    writeTensor(tensor, data) { writes.push(data.length); tensor.data = Float32Array.from(data); },
    async readTensor(tensor) {
      reads.push(tensor);
      clock += 1;
      return tensor.data ?? new Float32Array(tensor.desc.shape[0] * tensor.desc.shape[1]);
    },
    dispatch(graph, inputs, outputs) {
      clock += 10;
      const input = Object.values(inputs)[0];
      const output = Object.values(outputs)[0];
      output.data = Float32Array.from(input.data.map(v => v * 2 + 1));
    },
  };
  const builder = {
    input(name, desc) { return {name, desc}; },
    constant(desc, data) { return {desc, data: Float32Array.from(data)}; },
    matmul(a, b) { return {op: 'matmul', a, b}; },
    async build(outputs) { return {devices: ['npu'], outputs}; },
  };
  return {context, builder, reads, writes, get clock() { return clock; }};
}

test('synthetic runner: resident path reads once, host path reads every step, outputs match', async () => {
  const {context, builder, reads} = fakeWebNN();
  MLGraphBuilderFake: {
    // createSyntheticWebNNRunner takes the builder class/factory explicitly.
  }
  const runner = createSyntheticWebNNRunner({context, MLGraphBuilder: class {
    constructor(ctx) { this.ctx = ctx; }
    input(n, d) { return builder.input(n, d); }
    constant(d, data) { return builder.constant(d, data); }
    matmul(a, b) { return builder.matmul(a, b); }
    build(o) { return builder.build(o); }
  }});
  const hostReadsBefore = reads.length;
  const h = await runner.runHost(4, {iterations: 3});
  const hostReads = reads.length - hostReadsBefore;
  const rReadsBefore = reads.length;
  const r = await runner.runResident(4, {iterations: 3});
  const residentReads = reads.length - rReadsBefore;
  assert.equal(hostReads, 3);
  assert.equal(residentReads, 1);
  assert.deepEqual([...r.output], [...h.output]);
  assert.ok(h.logicalBytes > 0);
});
