import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  createBenchmarkCounters, logicalBytes, classifyTensorPurpose,
  classifyObservedDevices, deviceEvidence, instrumentContext,
} from '../public/webnn-instrumentation.js';
import {summarizeTimings} from '../public/webnn-timing.js';

test('summarizeTimings reports median, p95 and count, empty stays null-safe', () => {
  assert.deepEqual(summarizeTimings([]),
    {count: 0, medianMs: null, p95Ms: null, minMs: null, maxMs: null, meanMs: null});
  const s = summarizeTimings([10, 20, 30, 40, 100]);
  assert.equal(s.count, 5);
  assert.equal(s.medianMs, 30);
  assert.equal(s.p95Ms, 100);
  assert.equal(s.minMs, 10);
  assert.equal(s.maxMs, 100);
  assert.equal(s.meanMs, 40);
  assert.equal(summarizeTimings([5]).p95Ms, 5);
  assert.equal(summarizeTimings([NaN, -1, Infinity, 7]).count, 1);
});

test('logicalBytes counts API elements by data type, not physical traffic', () => {
  assert.equal(logicalBytes([8, 128, 64], 'float16'), 8 * 128 * 64 * 2);
  assert.equal(logicalBytes([1, 1536], 'float32'), 1536 * 4);
  assert.equal(logicalBytes([1, 32], 'int64'), 32 * 8);
  assert.equal(logicalBytes([], 'float32'), 0);
  assert.equal(logicalBytes([4], 'bogus'), 0);
});

test('tensor purpose classification separates KV, logits, inputs and activations', () => {
  assert.equal(classifyTensorPurpose('present.3.key'), 'kv');
  assert.equal(classifyTensorPurpose('past.3.value'), 'kv');
  assert.equal(classifyTensorPurpose('logits'), 'logits');
  assert.equal(classifyTensorPurpose('input_ids'), 'input');
  assert.equal(classifyTensorPurpose('attention_mask'), 'input');
  assert.equal(classifyTensorPurpose('hidden'), 'activation');
  assert.equal(classifyTensorPurpose('mystery'), 'other');
});

test('device evidence never infers NPU from the request', () => {
  assert.equal(classifyObservedDevices([]), 'unknown');
  assert.equal(classifyObservedDevices(undefined), 'unknown');
  assert.equal(classifyObservedDevices(['npu', 'npu']), 'npu');
  assert.equal(classifyObservedDevices(['npu', 'cpu']), 'mixed');
  assert.deepEqual(deviceEvidence({requested: 'npu', observed: []}),
    {requestedDevice: 'npu', observedDevice: 'unknown', fallback: false, observedDevices: []});
  const fb = deviceEvidence({requested: 'npu', observed: ['cpu']});
  assert.equal(fb.observedDevice, 'cpu');
  assert.equal(fb.fallback, true);
  assert.equal(deviceEvidence({requested: 'npu', observed: ['npu']}).fallback, false);
  assert.equal(deviceEvidence({requested: 'bogus', observed: ['gpu']}).requestedDevice, 'unknown');
});

test('disabled counters record nothing and timed() still runs the work', async () => {
  const c = createBenchmarkCounters({enabled: false, now: () => 0});
  const r = await c.timed('compile', async () => 42);
  assert.equal(r.value, 42);
  c.recordCall('dispatch', 'kv', 100);
  c.noteDecode(5);
  const snap = c.snapshot();
  assert.equal(snap.enabled, false);
  assert.equal(snap.byPurpose.kv.calls, 0);
  assert.equal(snap.steady.count, 0);
  assert.equal(snap.phases.compile.count, 0);
});

test('enabled counters separate cold, warm first-token and steady decode', () => {
  const c = createBenchmarkCounters({enabled: true, now: () => 0});
  c.setRequestedDevice('npu');
  c.observeDevices(['npu']);
  c.noteColdLoad(1200);
  c.noteWarmFirstToken(300);
  for (const ms of [10, 20, 30, 40]) c.noteDecode(ms);
  const snap = c.snapshot();
  assert.equal(snap.coldMs, 1200);
  assert.equal(snap.warmFirstTokenMs, 300);
  assert.equal(snap.steady.count, 4);
  assert.equal(snap.steady.medianMs, 25);
  assert.equal(snap.observedDevice, 'npu');
  assert.equal(snap.requestedDevice, 'npu');
  assert.equal(snap.fallback, false);
});

test('timed() splits submission from completion; read wait includes queued compute', async () => {
  let t = 100;
  const now = () => t;
  const c = createBenchmarkCounters({enabled: true, now});
  const r = await c.timed('decode', () => {
    t += 5;
    return Promise.resolve().then(() => { t += 45; return 'done'; });
  });
  assert.equal(r.value, 'done');
  assert.equal(r.submitMs, 5);
  assert.equal(r.completionMs, 50);
  assert.equal(r.waitMs, 45);
  const snap = c.snapshot();
  assert.equal(snap.phases.decode.count, 1);
  assert.equal(snap.phases.decode.submitMs, 5);
  assert.equal(snap.phases.decode.totalMs, 50);
});

test('recordCall aggregates calls and logical bytes by purpose', () => {
  const c = createBenchmarkCounters({enabled: true, now: () => 0});
  c.recordCall('dispatch', 'kv', 1000);
  c.recordCall('read', 'kv', 1000);
  c.recordCall('write', 'input', 16);
  c.recordCall('read', 'logits', 32000);
  const snap = c.snapshot();
  assert.deepEqual(snap.byPurpose.kv,
    {calls: 2, bytes: 2000, dispatches: 1, reads: 1, writes: 0});
  assert.equal(snap.byPurpose.input.writes, 1);
  assert.equal(snap.byPurpose.logits.reads, 1);
  assert.equal(snap.logicalBytesTotal, 34016);
  c.recordCall('bogus', 'kv', 5);
  c.recordCall('read', 'bogus', 5);
  assert.equal(c.snapshot().byPurpose.kv.calls, 2);
});

test('instrumentContext counts dispatch/read/write and can restore', async () => {
  const ctx = {
    dispatch(graph, inputs, outputs) { this.last = [graph, inputs, outputs]; },
    readTensor(tensor) { return Promise.resolve(tensor.data); },
    writeTensor(tensor, data) { this.written = data.byteLength; },
  };
  const c = createBenchmarkCounters({enabled: true, now: () => 0});
  const inst = instrumentContext(ctx, c, {
    purposeForTensor: (name, tensor) => tensor?.shape?.[1] === 100 ? 'logits' :
      classifyTensorPurpose(name, tensor),
  });
  assert.ok(inst);
  const kv = {shape: [8, 128, 64], dataType: 'float16'};
  const logits = {shape: [1, 100], dataType: 'float16'};
  ctx.dispatch({devices: ['npu']}, {}, {'0.key': kv, logits});
  await ctx.readTensor(kv);
  ctx.writeTensor(logits, new Float32Array(100));
  const snap = c.snapshot();
  assert.equal(snap.byPurpose.kv.dispatches, 1);
  // Dispatch output plus the later readTensor of the same tensor.
  assert.equal(snap.byPurpose.kv.bytes, 2 * 8 * 128 * 64 * 2);
  assert.equal(snap.byPurpose.kv.reads, 1);
  assert.equal(snap.byPurpose.logits.writes, 1);
  // Dispatch output is 200 logical bytes; the write carries 400 API bytes.
  assert.equal(snap.byPurpose.logits.bytes, 600);
  assert.equal(snap.byPurpose.logits.calls, 2);
  inst.restore();
  ctx.dispatch({devices: ['cpu']}, {}, {'0.key': kv});
  assert.equal(c.snapshot().byPurpose.kv.dispatches, 1);
});

test('instrumentContext is inert when counters are disabled', () => {
  const ctx = {dispatch() {}, readTensor() {}, writeTensor() {}};
  const c = createBenchmarkCounters({enabled: false, now: () => 0});
  assert.equal(instrumentContext(ctx, c), undefined);
  assert.equal(instrumentContext(ctx, undefined), undefined);
});
