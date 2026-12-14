import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runTestingSuite } from '../public/testing-operations.js';

const expectedCounts = {
  'model-setup': 7,
  chat: 8,
  omp: 11,
  ui: 6,
};

for (const id of Object.keys(expectedCounts)) {
  test(`suite ${id} passes its named fixture assertions`, async () => {
    const controller = new AbortController();
    const passed = await runTestingSuite(id, controller.signal);
    assert.equal(passed, expectedCounts[id]);
  });
}

test('suites run without a signal', async () => {
  assert.equal(await runTestingSuite('ui', undefined), expectedCounts.ui);
});

test('unknown and prototype suite ids are refused', async () => {
  for (const id of ['everything', '__proto__', 'constructor', '', 42]) {
    await assert.rejects(runTestingSuite(id, new AbortController().signal),
      /Unknown testing suite/);
  }
});

test('an already aborted signal aborts every suite', async () => {
  for (const id of Object.keys(expectedCounts)) {
    const controller = new AbortController();
    controller.abort();
    await assert.rejects(runTestingSuite(id, controller.signal), error =>
      error?.name === 'AbortError' || error === controller.signal.reason);
  }
});

test('a non-signal abort argument is refused', async () => {
  await assert.rejects(runTestingSuite('chat', {}), TypeError);
});
