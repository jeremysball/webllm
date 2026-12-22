import assert from 'node:assert/strict';
import {test} from 'node:test';
import {RuntimeDiagnostics} from '../public/components/runtime-diagnostics.ts';
import {loadTs} from './helpers/load-ts.mjs';

const {createOmpK2Provider, ompModelBaseURL} = await loadTs('omp-provider/k2.ts');

function fixture(createChatCompletion) {
  let now = 0;
  const diagnostics = new RuntimeDiagnostics({now: () => now});
  const fetchModel = createOmpK2Provider({
    createChatCompletion,
    getLoadedContextInfo: () => ({n_ctx: 16384}),
  }, diagnostics.omp);
  return {
    complete: (stream = true) => fetchModel(new Request(`${ompModelBaseURL}/chat/completions`, {
      method: 'POST', body: JSON.stringify({model: 'k2', stream,
        messages: [{role: 'user', content: 'Fixture request'}]}),
    })),
    time: ms => { now += ms; },
    view: () => diagnostics.snapshot().owners.omp,
    copy: () => diagnostics.toText(),
    fetchModel,
  };
}

test('Browser OMP times inference until its streamed reply is delivered', async () => {
  const f = fixture(async ({onData}) => {
    assert.equal(f.view().phase, 'inference');
    f.time(15);
    onData({prompt_progress: {total: 32}});
    f.time(10);
    onData({choices: [{delta: {content: 'Fixture answer'}}]});
  });
  assert.equal((await f.fetchModel(new Request(`${ompModelBaseURL}/models`))).status, 200);
  assert.equal(f.view().phase, 'idle');
  const response = await f.complete();
  assert.match(await response.text(), /Fixture answer[\s\S]*\[DONE\]/);
  assert.equal(f.view().phase, 'delivery');
  assert.equal(f.view().timingsMs.inference, 25);
  assert.equal(f.view().timingsMs.firstToken, 25);
  assert.doesNotMatch(f.copy(), /Fixture request|Fixture answer/);
});

test('Browser OMP times a non-streaming response without inventing token timings', async () => {
  const f = fixture(async () => {
    f.time(12);
    return {usage: {prompt_tokens: 32}};
  });
  const response = await f.complete(false);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {usage: {prompt_tokens: 32}});
  assert.equal(f.view().phase, 'delivery');
  assert.deepEqual(f.view().timingsMs, {inference: 12});
});

test('canceling the Browser OMP response settles inference without delivery', async () => {
  let settled;
  const done = new Promise(resolve => { settled = resolve; });
  const f = fixture(async ({onData, abortSignal}) => {
    onData({prompt_progress: {total: 32}});
    await new Promise((_, reject) => abortSignal.addEventListener('abort', () => {
      reject(abortSignal.reason);
      settled();
    }, {once: true}));
  });
  const response = await f.complete();
  await response.body.cancel();
  await done;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(f.view().phase, 'canceled');
  assert.equal(f.view().failedDuring, 'inference');
  assert.equal(f.view().errorClass, 'AbortError');
});

test('Browser OMP records inference failures before and after SSE opens', async () => {
  for (const opened of [false, true]) {
    const f = fixture(async ({onData}) => {
      if (opened) onData({prompt_progress: {total: 32}});
      throw new Error('Fixture private inference error');
    });
    const response = await f.complete();
    if (opened) await assert.rejects(response.text(), /Fixture private/);
    else assert.equal(response.status, 500);
    assert.equal(f.view().phase, 'failed');
    assert.equal(f.view().failedDuring, 'inference');
    assert.doesNotMatch(f.copy(), /Fixture private/);
  }
});
