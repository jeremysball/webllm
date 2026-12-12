import assert from 'node:assert/strict';
import { test } from 'node:test';
import { runtimeEdits } from '../edits.mjs';
import { transformRuntimeSource } from '../transforms.mjs';

const timeout = runtimeEdits.find(edit => edit.id === 'runner.start-timeout');
const transform = source => transformRuntimeSource(timeout.file, source, [timeout]);

test('runner deadline edit survives upstream whitespace, numbers and comments', async () => {
  const result = transform(`const START_TIMEOUT /* ms */ = 15_000 ;
export const deadline = start => start + START_TIMEOUT;`);
  const module = await import('data:text/javascript,' + encodeURIComponent(result));
  assert.equal(module.deadline(10), 240_010);
});

test('missing runner deadline fails even when the old declaration is quoted', () => {
  assert.throws(() => transform(`const BEFORE = 'const START_TIMEOUT = 15000;';`),
    /runner\.start-timeout .*expected exactly 1 AST match; found 0/);
});

test('two real declarations fail even when the second is formatted differently', () => {
  assert.throws(() => transform(`const START_TIMEOUT = 15000;
function createWorker() { const START_TIMEOUT /* nested */ = 15_000; }`),
    /runner\.start-timeout .*expected exactly 1 AST match; found 2 at lines 1, 2/);
});

test('literal anchor uniqueness rejects overlapping occurrences', () => {
  const literal = { id: 'literal', file: 'source.ts', literal: 'aaa', code: 'b' };
  assert.throws(() => transformRuntimeSource(literal.file, 'const s = "aaaa";', [literal]),
    /literal .*expected exactly 1 literal match; found 2/);
});

test('individually unique anchors cannot target overlapping source ranges', () => {
  const literal = { ...timeout, id: 'overlap', selector: undefined, literal: 'START_TIMEOUT = 15000' };
  assert.throws(() => transformRuntimeSource(timeout.file, 'const START_TIMEOUT = 15000;', [timeout, literal]),
    /overlap .*overlapping Run Bun edits/);
});

test('URL edit matches the real regexp expression and preserves literal POSIX filename characters', async () => {
  const edit = runtimeEdits.find(edit => edit.id === 'url.posix-file-path-encoding');
  const source = String.raw`export function fileURL(resolved) {
  const url = new URL("file:///");
  url.pathname = resolved
    .replace(/%/g, "%25") /* protect escapes */
    .replace(/\?/g, "%3F").replace(/#/g, "%23");
  return url;
}`;
  const output = transformRuntimeSource(edit.file, source, [edit]);
  const { fileURL } = await import('data:text/javascript,' + encodeURIComponent(output));
  assert.equal(fileURL('/workspace/café #%5C\\\t\n').href,
    'file:///workspace/caf%C3%A9%20%23%255C%5C%09%0A');
});
