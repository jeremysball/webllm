import assert from 'node:assert/strict';
import { test } from 'node:test';
import { completeChat, trackGeneration } from '../public/generation.js';

test('sampling options are forwarded to the engine', async () => {
  let seen;
  const engine = { createChatCompletion(options) {
    seen = options;
    options.onData({choices: [{delta: {content: 'Hi'},
      finish_reason: 'stop'}]});
  } };
  await completeChat(engine, {messages: [], temp: 0.3, top_p: 0.8,
    max_tokens: 99});
  assert.equal(seen.temp, 0.3);
  assert.equal(seen.top_p, 0.8);
  assert.equal(seen.max_tokens, 99);
});

test('thinking chat template kwargs are forwarded when present', async () => {
  const seen = [];
  const engine = { createChatCompletion(options) {
    seen.push(options);
    options.onData({choices: [{delta: {content: 'Hi'},
      finish_reason: 'stop'}]});
  } };
  await completeChat(engine, {messages: [], chat_template_kwargs: {
    enable_thinking: false,
  }});
  assert.deepEqual(seen[0].chat_template_kwargs, { enable_thinking: false });
  await completeChat(engine, {messages: []});
  assert.equal('chat_template_kwargs' in seen[1], false);
});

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

for (const evidence of [
  { tokens: 1 }, { text: 'Answer' }, { reasoningDelta: 'Thought' },
]) {
  const source = Object.keys(evidence)[0];
  test(`timestamps activity from request start: ${source}`, t => {
    let now = 250;
    t.mock.method(performance, 'now', () => now);
    const createElement = tag => ({
      tag, children: [],
      append(...children) { this.children.push(...children); },
      replaceChildren() { this.children.length = 0; },
    });
    const list = createElement('ol');
    globalThis.document = { createElement };
    const metrics = {};
    const activity = { querySelector: () => list };
    const tracker = trackGeneration('Local model', metrics, activity);
    t.after(() => {
      tracker.finish('Done');
      delete globalThis.document;
    });
    now = 350;
    tracker.update({
      phase: 'Thinking', tokens: 0, text: '', reasoningDelta: '',
    });
    now = 550;
    tracker.update({
      phase: 'Generating', run: { stage: 'Prefill', ms: 75, calls: 0 },
    });
    now = 800;
    tracker.update(evidence);
    now = 950;
    tracker.update({ tokens: 2, text: 'More', stopReason: 'stop' });
    now = 1050;
    tracker.record('error', 'Example', 'Expandable text');
    now = 1250;
    tracker.finish('Done');

    const rows = list.children.map(({ children: [first, suffix] }) => {
      const [time, label] = first.tag === 'details'
        ? first.children[0].children : [first, suffix];
      assert.equal(time.tag, 'time');
      return [time.dateTime, time.textContent, label];
    });
    const points = rows.filter(([, , label]) =>
      label !== ' · Thinking · local model');
    assert.deepEqual(points, [
      ['PT0S', ':00', ' · Local model'],
      ['PT0S', ':00', ' · Thinking'],
      ['PT0S', ':00', ' · Prefill 75 ms · 0 WebNN dispatches'],
      ['PT0S', ':00', ' · Generating'],
      ['PT0S', ':00', ' · First token observed'],
      ['PT0S', ':00', ' · Model stop · stop'],
      ['PT0S', ':00', ' · Error · Example'],
      ['PT1S', ':01', ' · Done'],
    ]);
    const errorBody = list.children.at(-2).children[0].children[1];
    assert.equal(errorBody.textContent, 'Expandable text');
    assert.match(metrics.textContent, /First token 0\.6 s/);
  });
}
