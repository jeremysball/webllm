import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
const bundle = await build({
  entryPoints: ['public/components/terminal-packages.ts'],
  bundle: true, write: false, format: 'esm',
});
const {downloadTerminalArchive, terminalArchiveUrl, terminalRelease} =
  await import('data:text/javascript;base64,' +
    Buffer.from(bundle.outputFiles[0].contents).toString('base64'));
const signal = new AbortController().signal;
const commit = 'ab'.repeat(20);
const index = new URL(terminalArchiveUrl);
const part = terminalArchiveUrl.replace('/refs/heads/main/', '/' + commit + '/')
  .replace('distribution.json', 'part-00');
const run = (fetcher, url = terminalArchiveUrl, bytes = terminalRelease.archiveBytes) =>
  downloadTerminalArchive(url, bytes, signal, () => {}, fetcher);

test('only the built-in raw GitHub index URL and pinned size are accepted', async () => {
  const never = () => assert.fail('rejected input made a request');
  await assert.rejects(run(never, 'https://untrusted.example/index'), /allowed/);
  await assert.rejects(run(never, terminalArchiveUrl, 8), /allowed/);
  assert.equal(index.host, 'raw.githubusercontent.com');
});

test('bad, oversized, and missing distribution cannot cause part requests', async () => {
  for (const [body, status, error] of [
    [JSON.stringify({commit: 'https://elsewhere.test/a'}), 200, /valid pinned/],
    ['x'.repeat(8193), 200, /pinned size/],
    [null, 404, /HTTP 404/],
  ]) {
    const requests = [];
    await assert.rejects(run(async url => {
      requests.push(url);
      return new Response(body, {status});
    }), error);
    assert.deepEqual(requests, [terminalArchiveUrl]);
  }
});

test('the locator cannot change paths or bypass the part digest', async () => {
  const requests = [];
  await assert.rejects(run(async (url, opts) => {
    requests.push([url, opts.headers?.Range]);
    assert.deepEqual(
      [opts.mode, opts.credentials, opts.redirect, opts.referrerPolicy],
      ['cors', 'omit', 'error', 'no-referrer']);
    if (requests.length === 1) {
      return Response.json({commit, url:'https://evil.example/', size:8});
    }
    if (requests.length === 2) throw new TypeError('connection reset');
    return new Response(new Uint8Array(4194304), {status:206});
  }), /failed its SHA-256/);
  assert.deepEqual(requests, [
    [terminalArchiveUrl, undefined], [part, 'bytes=0-4194303'],
    [part, 'bytes=0-4194303'], [part, 'bytes=4194304-8388607'],
  ]);
});

test('short ranges retry twice, whole responses and wrong ranges fail closed',
  async () => {
    for (const [body, status, header, attempts, error] of [
      [new Uint8Array(8), 206, {}, 3, /ended/],
      [new Uint8Array(8), 200, {}, 1, /HTTP 200/],
      [new Uint8Array(8), 206, {'Content-Range':'bytes 1-9/8388608'},
        1, /unexpected byte range/],
    ]) {
      let number = 0;
      await assert.rejects(run(async url => {
        number++;
        if (url === terminalArchiveUrl) return Response.json({commit});
        assert.equal(url, part);
        return new Response(body, {status, headers:header});
      }), error);
      assert.equal(number, 1 + attempts);
    }
  });

test('pre-abort makes no request', async () => {
  const abort = new AbortController();
  abort.abort();
  await assert.rejects(downloadTerminalArchive(terminalArchiveUrl,
    terminalRelease.archiveBytes, abort.signal, () => {},
    () => assert.fail('aborted fetch')), {name:'AbortError'});
});
