import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  chatEntries, savedChatFromValue,
} from '../public/components/chat-history.ts';

test('saved chat reads the array shape as messages only', () => {
  const saved = savedChatFromValue([{ role: 'user', content: 'hi' }]);
  assert.deepEqual(saved.messages, [{ role: 'user', content: 'hi' }]);
  assert.equal(saved.entries, undefined);
});

test('saved chat reads the object shape with stored entries', () => {
  const saved = savedChatFromValue({
    messages: [{ role: 'user' }],
    entries: [{ role: 'assistant' }],
  });
  assert.deepEqual(saved.messages, [{ role: 'user' }]);
  assert.deepEqual(saved.entries, [{ role: 'assistant' }]);
});

test('saved chat falls back to empty on wrong shapes', () => {
  for (const value of [null, undefined, 'text', 42, { a: 1 },
    { messages: [], entries: {} }, { messages: [] }]) {
    assert.deepEqual(savedChatFromValue(value),
      { messages: [], entries: undefined }, String(value));
  }
});

test('chat entries prefer stored entries verbatim', () => {
  const stored = [{ role: 'system' }];
  assert.equal(
    chatEntries({ messages: [{ role: 'user' }], entries: stored }), stored);
});

test('chat entries filter array-shaped history by role', () => {
  const messages = [
    { role: 'user', content: 'a' },
    { role: 'assistant', content: 'b' },
    { role: 'tool', content: 'c' },
    { role: 'edit', content: 'd' },
    { role: 'system', content: 'e' },
    null,
    'text',
    {},
  ];
  assert.deepEqual(
    chatEntries({ messages, entries: undefined }),
    messages.slice(0, 4));
});

test('chat entries reject prototype keys as roles', () => {
  const messages = [
    { role: 'toString', content: 'a' },
    { role: 'constructor', content: 'b' },
    { role: 'user', content: 'c' },
  ];
  assert.deepEqual(
    chatEntries({ messages, entries: undefined }),
    [{ role: 'user', content: 'c' }]);
});
