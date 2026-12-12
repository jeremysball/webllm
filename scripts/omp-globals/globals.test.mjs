import { expect, test } from 'bun:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { installOmpBunGlobals } from './install.ts';

const guest = {};
installOmpBunGlobals(guest, true, {
  CryptoHasher: Bun.CryptoHasher,
  fileURLToPath,
  pathToFileURL,
});

test('measures and wraps styled Unicode without leaking the foreground', () => {
  const line = '\x1b[31m猫👩‍💻e\u0301\x1b[39m';
  expect(guest.stripANSI(line)).toBe('猫👩‍💻e\u0301');
  expect(guest.stringWidth(line)).toBe(5);
  expect(guest.wrapAnsi(line.normalize('NFC'), 4, { hard: true })).toBe(
    '\x1b[31m猫👩‍💻\x1b[39m\n\x1b[31mé\x1b[39m',
  );
});

test('hashes view bytes into the requested offset and leaves its tail alone', () => {
  const expected = 'ba7816bf8f01cfea414140de5dae2223'
    + 'b00361a396177a9cb410ff61f20015ad';
  const bytes = Uint8Array.of(0, 97, 98, 99, 255);
  const output = new Uint8Array(36).fill(255);
  const target = new DataView(output.buffer, 2, 33);
  const hash = new guest.SHA256().update('a').update(bytes.subarray(2, 4));
  expect(hash.digest(target)).toBe(target);
  expect(Buffer.from(output).toString('hex')).toBe(`ffff${expected}ffff`);
  expect(guest.SHA256.hash(bytes.subarray(1, 4), 'base64url')).toBe(
    'ungWv48Bz-pBQUDeXa4iI7ADYaOWF3qctBD_YfIAFa0',
  );
});

test('produces the SHA-512/256 and RFC 9562 UUIDv5 vectors', () => {
  expect(guest.sha('abc', 'hex')).toBe(
    '53048e2681941ef99b2e29b76b4c7dabe4c2d0c634fc6d46e0e2f13107e7af23',
  );
  expect(guest.randomUUIDv5('www.example.com', 'DNS')).toBe(
    '2ed6657d-e927-568b-95e1-2665a8aea6a2',
  );
});

test('concatenates only the requested bytes across offset views', () => {
  const chunk = Uint8Array.of(10, 20, 30, 40);
  const view = new DataView(chunk.buffer, 1, 2);
  expect(guest.concatArrayBuffers([view, chunk.buffer], 4, true)).toEqual(
    Uint8Array.of(20, 30, 10, 20),
  );
});

test('round-trips escaped characters in a local VFS file URL', () => {
  const path = '/work/literal%5C\\\t\n';
  const url = guest.pathToFileURL(path);
  expect(url.href).toBe('file:///work/literal%255C%5C%09%0A');
  expect(guest.fileURLToPath(url)).toBe(path);
  expect(() => guest.fileURLToPath('file://remote/repo/file')).toThrow(
    'Expected a local file URL',
  );
});

test('decodes a UTF-8 character split across stream chunks', async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(Uint8Array.of(0xf0, 0x9f));
      controller.enqueue(Uint8Array.of(0x98, 0x80));
      controller.close();
    },
  });
  expect(await guest.readableStreamToText(stream)).toBe('😀');
});
