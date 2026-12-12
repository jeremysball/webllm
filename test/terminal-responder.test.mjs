import assert from 'node:assert/strict';
import test from 'node:test';
import {terminalResponder} from '../public/guest-terminal-transport.js';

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
