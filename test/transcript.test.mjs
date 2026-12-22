import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  assistantBlocks, markdownBlocks, parseInlineMarkdown,
} from '../public/components/transcript.ts';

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

test('markdown subset renders headings, lists, and inline spans', () => {
  const blocks = markdownBlocks(
    '# Title\n\nIntro with **bold**, `code`, and *em*.\n\n' +
    '- one\n- two\n\n1. first\n2. second\n');
  assert.deepEqual(blocks.map(block => block.kind),
    ['heading', 'paragraph', 'list', 'list']);
  assert.equal(blocks[0].level, 2);
  assert.deepEqual(blocks[1].children.map(node => node.kind),
    ['text', 'strong', 'text', 'code', 'text', 'em', 'text']);
  assert.equal(blocks[2].ordered, false);
  assert.equal(blocks[2].items.length, 2);
  assert.equal(blocks[3].ordered, true);
});

test('markdown links keep safe protocols and leave unsafe ones literal', () => {
  const nodes = parseInlineMarkdown(
    '[docs](https://example.com/a) [x](javascript:alert(1)) <script>');
  const link = nodes.find(node => node.kind === 'link');
  assert.equal(link?.href, 'https://example.com/a');
  const text = nodes.map(node => node.text ??
    node.children?.map(child => child.text ?? '').join('') ?? '').join(' ');
  assert.match(text, /javascript:alert\(1\)/);
  assert.match(text, /<script>/);
});

test('markdown outside the subset stays literal text', () => {
  const blocks = markdownBlocks(
    '~~gone~~ and 2 \\* 3\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n---\n');
  assert.ok(blocks.length >= 3);
  assert.ok(blocks.every(block => block.kind === 'paragraph'));
  const text = blocks.map(block =>
    block.children.map(node => node.text ?? '').join('')).join('\n');
  assert.match(text, /~~gone~~/);
  assert.match(text, /2 \\\* 3/);
  assert.match(text, /\| a \| b \|/);
  assert.match(text, /---/);
});
