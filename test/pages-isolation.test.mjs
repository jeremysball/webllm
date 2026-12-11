import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { transform } from 'esbuild';

const input = await readFile(new URL(
  '../public/components/pages-isolation-response.ts', import.meta.url), 'utf8');
const { code } = await transform(input, { loader: 'ts', format: 'esm' });
const { respond } = await import(
  'data:text/javascript;base64,' + Buffer.from(code).toString('base64'));

function responseFor(path, request, input) {
  let pending;
  respond({ request, respondWith: result => { pending = result; } },
    path, Promise.resolve(input));
  assert.ok(pending instanceof Promise);
  return pending;
}

test('only the mapped shell and workers gain isolation headers', async () => {
  const navigation = { mode: 'navigate', destination: 'document' };
  const worker = { mode: 'same-origin', destination: 'worker' };
  const source = new Response('app', { headers: {
    'Content-Type': 'text/html', 'Content-Encoding': 'gzip',
    'Content-Length': '3',
  } });
  assert.equal(await responseFor('other/', navigation, source), source);
  const shell = await responseFor('', navigation, source);
  assert.equal(shell.headers.get('Cross-Origin-Opener-Policy'), 'same-origin');
  assert.equal(shell.headers.get('Cross-Origin-Embedder-Policy'),
    'require-corp');
  assert.equal(shell.headers.get('Content-Type'), 'text/html');
  assert.equal(shell.headers.get('Content-Encoding'), null);
  assert.equal(shell.headers.get('Content-Length'), null);
  assert.equal(await shell.text(), 'app');
  const latest = await responseFor('latest/', navigation,
    new Response('network build'));
  assert.equal(latest.headers.get('Cross-Origin-Opener-Policy'),
    'same-origin');
  assert.equal(latest.headers.get('Cross-Origin-Embedder-Policy'),
    'require-corp');
  assert.equal(await latest.text(), 'network build');
  const module = await responseFor('assets/worker.js', worker,
    new Response('code'));
  assert.equal(module.headers.get('Cross-Origin-Opener-Policy'), null);
  assert.equal(module.headers.get('Cross-Origin-Embedder-Policy'),
    'require-corp');
  assert.equal(await module.text(), 'code');
});

test('failed, redirected and already-isolated responses are unchanged',
  async () => {
    const navigation = { mode: 'navigate', destination: 'document' };
    for (const source of [
      new Response('missing', { status: 404 }),
      Response.redirect('https://example.test/'),
      new Response('isolated', { headers: {
        'Cross-Origin-Opener-Policy': 'same-origin',
        'Cross-Origin-Embedder-Policy': 'require-corp',
      } }),
    ]) {
      assert.equal(await responseFor('', navigation, source), source);
    }
  });
