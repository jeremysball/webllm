import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createTerminalOutput} from '../public/components/terminal-output.ts';

const encoder = new TextEncoder();

function captureOutput() {
  const received = [];
  const output = createTerminalOutput(text => received.push(text));
  return {
    received,
    send(text) { for (const byte of encoder.encode(text)) output.push(byte); },
    ...output,
  };
}

test('delivers a serial burst in one write before the next task', async () => {
  const output = captureOutput();
  output.send('\x1b[32m$ printf "hello"\r\n');
  await Promise.resolve();
  assert.deepEqual(output.received, ['\x1b[32m$ printf "hello"\r\n']);
});

test('preserves Unicode split across microtasks and large serial bursts', async () => {
  const output = captureOutput();
  // Put a four-byte character at many offsets, including streaming buffer boundaries.
  const burst = 'a😀'.repeat(10_000);
  const codepoint = encoder.encode('界');
  output.send(burst);
  output.push(codepoint[0]);
  await Promise.resolve();
  assert.equal(output.received.join(''), burst);
  output.push(codepoint[1]);
  output.push(codepoint[2]);
  output.send('> ');
  await Promise.resolve();
  assert.equal(output.received.at(-1), '界> ');
});

test('close flushes pending output once and ignores later bytes', async () => {
  const output = captureOutput();
  output.send('bye');
  output.push(0xf0);
  output.close();
  assert.deepEqual(output.received, ['bye\ufffd']);
  output.send('not delivered');
  output.close();
  await Promise.resolve();
  assert.deepEqual(output.received, ['bye\ufffd']);
});
