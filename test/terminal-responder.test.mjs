import assert from 'node:assert/strict';
import { test } from 'node:test';
import { terminalResponder } from '../public/guest-terminal-transport.js';
import { RuntimeDiagnostics } from '../public/components/runtime-diagnostics.ts';

const decoder = new TextDecoder();
const secretPrompt = 'SECRET-PROMPT summarize my tax return';
const userRoot = ['', 'ho' + 'me', 'alice'].join('/');
const readTool = { type: 'function', function: { name: 'read',
  parameters: { type: 'object', properties: { path: { type: 'string' } } } } };
const firstRequest = {
  messages: [{ role: 'user', content: secretPrompt }], tools: [readTool],
};
const callJSON = JSON.stringify({ id: 'call1', name: 'read',
  arguments: { path: 'a.txt' } });
const goodReply = content => ({
  id: 'r1', created: 1,
  choices: [{ finish_reason: 'stop', message: { content } }],
});

// The oversize case needs the second turn: the first reply must be a read
// call, and only the final answer can be arbitrarily long.
const secondRequest = {
  messages: [
    { role: 'user', content: secretPrompt },
    { role: 'assistant', content: null, tool_calls: [{ id: 'call1',
      type: 'function',
      function: { name: 'read', arguments: '{"path":"a.txt"}' } }] },
    { role: 'tool', tool_call_id: 'call1', content: 'file text' },
  ],
  tools: [readTool],
};

// Answers the read call, then returns `answer` as the final reply.
function twoTurnModel(answer) {
  let turn = 0;
  return { createChatCompletion: async () => goodReply(
    turn++ === 0 ? callJSON : answer) };
}

async function oversize(model, diagnostics) {
  const { sent, respond } = harness({ model, diagnostics });
  await respond(firstRequest);
  sent.length = 0;
  await respond(secondRequest);
  return sent;
}

function harness({ model, diagnostics, signal = new AbortController().signal }
  = {}) {
  const sent = [];
  const respond = terminalResponder(() => model, new Set(['a.txt']),
    { signal, progress() {}, diagnostics }, bytes => sent.push(bytes));
  return { sent, respond };
}

// The guest reads a byte count line, then that many bytes of SSE.
function reply(sent) {
  assert.equal(sent.length, 2);
  const body = decoder.decode(sent[1]);
  assert.equal(decoder.decode(sent[0]), sent[1].length + '\n');
  const chunk = JSON.parse(body.split('\n\n')[0].slice('data: '.length));
  return { body, content: chunk.choices[0].delta.content };
}

test('a missing engine says no K2 model is loaded', async () => {
  const { sent, respond } = harness({ model: undefined });
  await respond(firstRequest);
  const { content } = reply(sent);
  assert.match(content, /no browser K2 model is loaded/i);
  assert.match(content, /Prepare K2 Q4/);
  assert.doesNotMatch(content, /rejected/);
});

test('an inference or request failure is reported as a failed request', async () => {
  const model = { createChatCompletion() {
    throw new Error(secretPrompt + ' ' + userRoot + '/x.md');
  } };
  const { sent, respond } = harness({ model });
  await respond(firstRequest);
  const { body, content } = reply(sent);
  assert.match(content, /request failed or was rejected/i);
  assert.match(content, /No model answer was returned/);
  // Absence paired with the positive case above.
  assert.ok(!body.includes('SECRET-PROMPT'));
  assert.ok(!body.includes(userRoot));
});

test('a request the bridge rejects is also a failed request', async () => {
  const model = { createChatCompletion() { throw new Error('unreached'); } };
  const { sent, respond } = harness({ model });
  await respond({ messages: [], tools: [readTool] });
  assert.match(reply(sent).content, /request failed or was rejected/i);
});

test('an oversize response is reported as too large', async () => {
  const sent = await oversize(twoTurnModel('x'.repeat(70000)));
  const { content } = reply(sent);
  assert.match(content, /too large/i);
  assert.doesNotMatch(content, /xxxx/);
});

test('the three failures use three distinct messages', async () => {
  const contents = [];
  for (const model of [undefined,
    { createChatCompletion() { throw new Error('boom'); } }]) {
    const { sent, respond } = harness({ model });
    await respond(firstRequest);
    contents.push(reply(sent).content);
  }
  contents.push(reply(await oversize(twoTurnModel('x'.repeat(70000)))).content);
  assert.equal(new Set(contents).size, 3);
  for (const content of contents) {
    assert.doesNotMatch(content, /K2 unavailable or request rejected/);
  }
});

test('a good request still delivers the model reply', async () => {
  const model = { createChatCompletion: async () => goodReply(callJSON) };
  const { sent, respond } = harness({ model });
  await respond(firstRequest);
  const { body } = reply(sent);
  assert.match(body, /"tool_calls"/);
  assert.match(body, /"name":"read"/);
  assert.doesNotMatch(body, /OMP error/);
});

test('an aborted guest sends nothing and records an abort', async () => {
  const controller = new AbortController();
  const diagnostics = new RuntimeDiagnostics();
  const model = { createChatCompletion: async () => {
    controller.abort();
    throw new Error('aborted');
  } };
  const { sent, respond } = harness({
    model, diagnostics: diagnostics.omp, signal: controller.signal,
  });
  await assert.rejects(respond(firstRequest));
  assert.equal(sent.length, 0);
  assert.equal(diagnostics.snapshot().owners.omp.errorClass, 'AbortError');
});

test('failures record a sanitized class on the OMP owner only', async () => {
  const cases = [
    [undefined, 'MissingEngine', 'not-prepared'],
    [{ createChatCompletion() { throw new Error(secretPrompt); } },
      'RequestFailed', 'failed'],
    [twoTurnModel('x'.repeat(70000)), 'ResponseTooLarge', 'failed'],
  ];
  for (const [model, errorClass, phase] of cases) {
    const diagnostics = new RuntimeDiagnostics();
    let sent;
    if (errorClass === 'ResponseTooLarge') {
      sent = await oversize(model, diagnostics.omp);
    } else {
      const h = harness({ model, diagnostics: diagnostics.omp });
      await h.respond(firstRequest);
      sent = h.sent;
    }
    assert.equal(sent.length, 2);
    const view = diagnostics.snapshot().owners;
    assert.equal(view.omp.errorClass, errorClass);
    assert.equal(view.omp.phase, phase);
    assert.equal(view.chat.errorClass, undefined);
    assert.equal(view.chat.phase, 'idle');
    assert.ok(!diagnostics.toText().includes('SECRET-PROMPT'));
  }
});

test('a delivered reply records bridge delivery and inference time', async () => {
  let time = 0;
  const diagnostics = new RuntimeDiagnostics({ now: () => time });
  const model = { createChatCompletion: async () => {
    time += 750;
    return goodReply(callJSON);
  } };
  const { respond } = harness({ model, diagnostics: diagnostics.omp });
  await respond(firstRequest);
  const view = diagnostics.snapshot().owners.omp;
  assert.equal(view.phase, 'delivery');
  assert.equal(view.errorClass, undefined);
  assert.equal(view.timingsMs.inference, 750);
});

test('Chat cached as Q8 and OMP never prepared explains the OMP error', async () => {
  const diagnostics = new RuntimeDiagnostics();
  diagnostics.chat.cached('K2 Horizon 0.9B Q8');
  diagnostics.omp.notPrepared('K2 Horizon 0.9B Q4');
  const { sent, respond } = harness({
    model: undefined, diagnostics: diagnostics.omp,
  });
  await respond(firstRequest);
  assert.match(reply(sent).content, /no browser K2 model is loaded/i);
  const view = diagnostics.snapshot().owners;
  assert.equal(view.chat.cachedModel, 'K2 Horizon 0.9B Q8');
  assert.equal(view.chat.loadedModel, undefined);
  assert.equal(view.omp.loadedModel, undefined);
  assert.equal(view.omp.phase, 'not-prepared');
  assert.equal(view.omp.errorClass, 'MissingEngine');
  assert.match(view.omp.explanation, /OMP needs K2 Horizon 0.9B Q4/);
  assert.match(view.omp.explanation, /Chat has K2 Horizon 0.9B Q8 saved/);
});

test('missing engine during preparation leaves preparation diagnostics alone',
  async () => {
    const diagnostics = new RuntimeDiagnostics();
    const { omp } = diagnostics;
    const { sent, respond } = harness({ diagnostics: omp });
    await respond(firstRequest);
    assert.match(reply(sent).content, /no browser K2 model is loaded/i);
    assert.equal(omp.state.phase, 'not-prepared');
    assert.equal(omp.state.errorClass, 'MissingEngine');

    omp.startPreparation();
    for (const phase of ['checking-cache', 'downloading', 'saving',
      'verifying', 'cached', 'loading']) {
      if (phase === 'cached') omp.cached('K2 Horizon 0.9B Q4');
      else omp.enter(phase);
      const before = structuredClone(omp.state);
      sent.length = 0;
      await respond(firstRequest);
      assert.match(reply(sent).content, /no browser K2 model is loaded/i);
      assert.deepEqual(omp.state, before, phase);
    }
    omp.loaded('K2 Horizon 0.9B Q4');
    omp.finishPreparation();
    assert.equal(omp.state.phase, 'ready');
    assert.equal(omp.state.loadedModel, 'K2 Horizon 0.9B Q4');
    assert.equal(omp.state.errorClass, undefined);

    sent.length = 0;
    await respond(firstRequest);
    assert.match(reply(sent).content, /no browser K2 model is loaded/i);
    assert.equal(omp.state.errorClass, 'MissingEngine');
  });

test('preparation does not suppress unrelated terminal failures', async () => {
  const diagnostics = new RuntimeDiagnostics();
  const { omp } = diagnostics;
  omp.startPreparation();
  omp.enter('downloading');
  const { sent, respond } = harness({diagnostics: omp, model: {
    createChatCompletion() { throw new Error('request failed'); },
  }});
  await respond(firstRequest);
  assert.match(reply(sent).content, /request failed or was rejected/i);
  assert.equal(omp.state.phase, 'failed');
  assert.equal(omp.state.errorClass, 'RequestFailed');
  assert.equal(omp.state.failedDuring, 'inference');
});

test('a failed request leaves a fresh bridge for the retry', async () => {
  // The same model object is reused, so only the responder's own reset can
  // give the retry a bridge that is not stuck mid round trip.
  let calls = 0;
  const model = { createChatCompletion: async () => {
    if (calls++ === 0) throw new Error('first attempt dies mid-request');
    return goodReply(callJSON);
  } };
  const diagnostics = new RuntimeDiagnostics();
  const { sent, respond } = harness({ model, diagnostics: diagnostics.omp });
  await respond(firstRequest);
  assert.equal(diagnostics.snapshot().owners.omp.errorClass, 'RequestFailed');
  sent.length = 0;
  await respond(firstRequest);
  assert.equal(sent.length, 2);
  const view = diagnostics.snapshot().owners.omp;
  assert.equal(view.errorClass, undefined);
  assert.equal(view.phase, 'delivery');
  assert.doesNotMatch(decoder.decode(sent[1]), /request failed or was rejected/i);
});

// Same UART writer and bridge as a guest, without starting Linux or inference.
test('OMP frames diagnostics, rejects scope escapes and recovers', async () => {
  const request = {
    model: 'k2', messages: [{role: 'user', content: 'Read note'}],
    tools: [{type: 'function', function: {name: 'read', parameters: {
      properties: {path: {type: 'string'}},
    }}}],
  };
  let model, path, calls = 0;
  const frames = [];
  const respond = terminalResponder(() => model, new Set(['note']),
    {signal: new AbortController().signal}, bytes => frames.push(bytes));
  async function exchange(input = request) {
    await respond(input);
    const [length, bytes] = frames.splice(0);
    const decoder = new TextDecoder();
    assert.equal(decoder.decode(length), `${bytes.byteLength}\n`);
    const [first, last, done, tail] = decoder.decode(bytes).split('\n\n');
    assert.equal(done, 'data: [DONE]');
    assert.equal(tail, '');
    return [first, last].map(line => {
      assert.ok(line.startsWith('data: '));
      return JSON.parse(line.slice(6)).choices[0];
    });
  }
  function diagnostic([first, last]) {
    assert.match(first.delta.content, /^OMP error:/);
    assert.equal(first.delta.tool_calls, undefined);
    assert.equal(last.finish_reason, 'stop');
  }
  diagnostic(await exchange());
  model = {async createChatCompletion() {
    calls++;
    if (!path) throw Error('synthetic completion failure');
    const content = JSON.stringify({id: 'c1', name: 'read',
      arguments: {path}});
    return {choices: [{finish_reason: 'stop', message: {content}}]};
  }};
  diagnostic(await exchange());
  path = '../escape';
  diagnostic(await exchange());
  diagnostic(await exchange({...request, tools: []}));
  path = 'note';
  const [call, end] = await exchange();
  assert.equal(end.finish_reason, 'tool_calls');
  assert.deepEqual(JSON.parse(call.delta.tool_calls[0].function.arguments),
    {path: 'note'});
  assert.equal(calls, 3);
});
