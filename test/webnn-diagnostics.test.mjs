import assert from 'node:assert/strict';
import {test} from 'node:test';
import {observeDispatch} from '../public/webnn-dispatch.js';
import {createDecodeTimings} from '../public/webnn-timing.js';

test('partial device evidence stays partial and does not leak between steps', () => {
  const context = {dispatch() {}};
  const observer = observeDispatch(context);
  context.dispatch({}, {}, {});
  context.dispatch({devices:['gpu','npu']}, {}, {});
  assert.deepEqual(observer.report(), {calls:2,callsWithDevices:1,devices:['gpu','npu']});
  observer.reset();
  context.dispatch({devices:[]}, {}, {});
  assert.deepEqual(observer.report(), {calls:1,callsWithDevices:0,devices:[]});
});

test('steady median excludes warmup and expires old decode steps', () => {
  const timing = createDecodeTimings(2);
  for (const ms of [100, 200, 300]) assert.equal(timing.add(ms), undefined);
  assert.deepEqual(timing.add(70), {medianMs:70,samples:1});
  timing.add(10);
  assert.deepEqual(timing.add(30), {medianMs:20,samples:2});
});
