import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

// app.js is a browser entry point that cannot run in node, so this reads its
// source. Behavior of readableFailure itself is tested in
// runtime-diagnostics.test.mjs; this guards that the screens use it.
const source = await readFile(new URL('../public/app.js', import.meta.url),
  'utf8');

test('no screen prints a raw error.message that can be undefined', () => {
  assert.doesNotMatch(source, /error\.message \|\| String\(error\)/);
  assert.doesNotMatch(source, /OMP unavailable: \$\{error\.message\}/);
});

test('failures reach the person through readableFailure', () => {
  assert.match(source, /import \{[^}]*readableFailure[^}]*\} from '\.\/components\/runtime-diagnostics\.ts'/u);
  assert.match(source,
    /OMP unavailable: \$\{readableFailure\(error\)\}/);
  assert.match(source, /signal\.aborted \? 'Stopped\.' : readableFailure\(error\)/);
  assert.match(source, /closeTerminal\(readableFailure\(error\), true\)/);
  assert.match(source,
    /tracking\.record\('error', undefined, readableFailure\(error\)\)/);
});
