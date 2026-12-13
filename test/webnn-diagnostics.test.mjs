import assert from 'node:assert/strict';
import {test} from 'node:test';
import {observeDispatch} from '../public/webnn-dispatch.js';
import {createDecodeTimings} from '../public/webnn-timing.js';
import {runSingleRowSpan} from '../public/components/onnx-span.ts';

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

test('single-row graph accumulates the prompt and resets for decode', async () => {
  const {signal} = new AbortController();
  const calls = [], progress = [];
  async function step(id, final, active, cost) {
    assert.equal(active, signal);
    calls.push([id, final]);
    cost.layerRuns += 2;
    cost.layersMs += id;
    if (final) {
      cost.headRuns++;
      cost.headMs += 5;
      return id;
    }
  }
  const run = tokens =>
    runSingleRowSpan(tokens, signal, step, done => progress.push(done));
  assert.deepEqual(await run([1, 2, 3]), {
    logits: 3,
    cost: {layerRuns: 6, layersMs: 6, headRuns: 1, headMs: 5, sessionRuns: 7},
  });
  assert.deepEqual(await run([4]), {
    logits: 4,
    cost: {layerRuns: 2, layersMs: 4, headRuns: 1, headMs: 5, sessionRuns: 3},
  });
  assert.deepEqual(calls, [[1, false], [2, false], [3, true], [4, true]]);
  assert.deepEqual(progress, [1, 2]);
});

test('Stop between tokens prevents another layer or head invocation', async () => {
  const stop = new AbortController();
  const seen = [];
  await assert.rejects(runSingleRowSpan([4, 5], stop.signal,
    async id => { seen.push(id); }, () => stop.abort()), {name: 'AbortError'});
  assert.deepEqual(seen, [4]);
});

test('no logits cannot be reported as successful prefill', async () => {
  await assert.rejects(runSingleRowSpan([1], new AbortController().signal,
    async () => undefined, () => {}), /No logits/);
});
