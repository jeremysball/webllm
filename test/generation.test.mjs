import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeChat, trackGeneration } from '../public/generation.js';

test('streams chat text and reasoning without exposing model tool requests', async () => {
  const chunks = [
    { prompt_progress: { total: 30, processed: 12, cache: 4 }, choices: [] },
    { choices: [{ delta: { reasoning_content: 'internal' } }], timings: { predicted_n: 1 } },
    { choices: [{ delta: { content: 'Hello ' } }] },
    { choices: [{ delta: { content: 'there', tool_calls: [
      { index: 0, function: { name: 'read_file', arguments: '{"path":"./a"}' } },
    ] }, finish_reason: 'stop' }], timings: { predicted_n: 9 } },
  ];
  const engine = { createChatCompletion({ onData }) { chunks.forEach(onData); } };
  const events = [];
  const { choices } = await completeChat(engine, {}, data => events.push(data));
  assert.deepEqual(choices[0].message, { role: 'assistant', content: 'Hello there' });
  assert.equal(events[0].prompt.total, 30);
  assert.equal(events[1].reasoningDelta, 'internal');
  assert.equal(events.at(-2).tokens, 9);
  assert.equal(events.at(-2).phase, 'Writing answer');
  assert.equal(events.at(-1).stopReason, 'stop');
});

test('a tool-only stream cannot count as a completed chat answer', async () => {
  const engine = { createChatCompletion({ onData }) {
    onData({ choices: [{ delta: { tool_calls: [{ index: 0 }] },
      finish_reason: 'tool_calls' }] });
  } };
  await assert.rejects(completeChat(engine, {}), /without an answer/);
});

test('stopping a chat rejects after the last delivered text', async () => {
  const controller = new AbortController();
  const engine = { createChatCompletion({ onData }) {
    onData({ choices: [{ delta: { content: 'Partial answer' } }] });
    controller.abort();
  } };
  const events = [];
  await assert.rejects(completeChat(engine, { abortSignal: controller.signal },
    event => events.push(event)), { name: 'AbortError' });
  assert.equal(events.at(-1).text, 'Partial answer');
});

test('displays wall-clock decode rate without inflating it on repeated counts', t => {
  let now = 0;
  t.mock.method(performance, 'now', () => now);
  const log = { replaceChildren() {}, append() {} };
  globalThis.document = { createElement: () => ({ append() {} }) };
  const metrics = {};
  const tracker = trackGeneration('K2', metrics, { querySelector: () => log });
  t.after(() => {
    tracker.finish('Done');
    delete globalThis.document;
  });
  now = 4000;
  tracker.update({ tokens: 1, run: { stage: 'Prefill', ms: 3500, calls: 1, devices: ['npu'] } });
  now = 4500;
  tracker.update({ tokens: 3, rate: 99, run: { stage: 'Decode', ms: 200, calls: 0, devices: [] } });
  now = 8000;
  tracker.update({ tokens: 3 });
  assert.match(metrics.textContent, /4\.0 tok\/s/);
  assert.match(metrics.textContent, /Decode 200 ms · 0 WebNN dispatches/);
});
