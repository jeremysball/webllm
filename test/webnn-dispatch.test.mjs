import assert from 'node:assert/strict';
import { test } from 'node:test';
import { observeDispatch } from '../public/webnn-dispatch.js';

test('counts only successful dispatches on the model context and resets per run', () => {
  const context = { dispatch(graph) { assert.equal(this, context); if (!graph) throw Error('failed'); } };
  const stats = observeDispatch(context);
  assert.deepEqual(stats.report(), { calls: 0, callsWithDevices: 0, devices: [] });
  context.dispatch({ devices: ['cpu'] });
  context.dispatch({ devices: ['npu'] });
  context.dispatch({});
  assert.throws(() => context.dispatch(null), /failed/);
  assert.deepEqual(stats.report(), { calls: 3, callsWithDevices: 2, devices: ['cpu', 'npu'] });
  stats.reset();
  assert.deepEqual(stats.report(), { calls: 0, callsWithDevices: 0, devices: [] });
  assert.equal(observeDispatch(Object.freeze({ dispatch() {} })), undefined);
});

test('reports the devices writing KV tensors and host reads at the cache shape', () => {
  const data = {};
  const context = { dispatch() {}, readTensor(t) { assert.equal(this, context); return data; } };
  const stats = observeDispatch(context);
  const kv = { shape: [8, 128, 64] }, hidden = { shape: [1, 1536] };
  stats.watchKV(128);
  context.dispatch({ devices: ['npu'] }, {}, { key: kv });
  context.dispatch({ devices: ['cpu'] }, {}, { output: hidden });
  context.readTensor(hidden);
  assert.equal(stats.report().cacheReads, 0);
  assert.deepEqual(stats.report().cacheDevices, ['npu']);
  assert.equal(context.readTensor(kv), data);
  assert.equal(stats.report().cacheReads, 1);
  stats.reset();
  assert.equal(stats.report().cacheReads, 0);
});
