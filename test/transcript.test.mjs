import assert from 'node:assert/strict';
import { test } from 'node:test';
import { assistantBlocks } from '../public/components/transcript.ts';

test('assistant fences preserve hyphens, code bytes, and surrounding prose', () => {
  const before = 'Keep --flag and the list:\r\n- item\r\n\r\n';
  const inside = '  --flag\r\n```\r\n~~~~\r\n```` not a close\r\n';
  const after = 'After - keep\r\n';
  const content = before + '   ```` command-line\r\n' + inside +
    '````` \t\r\n' + after + '~~~\r\nsecond\r\n~~~';
  assert.deepEqual([...assistantBlocks(content)], [
    { kind: 'prose', text: before },
    { kind: 'code', language: 'command-line', text: inside },
    { kind: 'prose', text: after },
    { kind: 'code', language: '', text: 'second\r\n' },
  ]);
});

test('assistant parses closed fences but keeps unfinished fences literal', () => {
  const before = '    ```not a fence\n```invalid`info\n';
  const after = '```sh\n--still plain\n';
  assert.deepEqual([...assistantBlocks(before + '~~~\rfirst\r~~~\r' + after)], [
    { kind: 'prose', text: before },
    { kind: 'code', language: '', text: 'first\r' },
    { kind: 'prose', text: after },
  ]);
});
