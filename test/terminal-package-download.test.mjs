import assert from 'node:assert/strict';
import { test } from 'node:test';
import { loadTs } from './helpers/load-ts.mjs';

const {
  downloadTerminalArchive, terminalArchiveUrl, terminalRelease,
} = await loadTs('terminal-packages.ts');
const { describeFailure } = await loadTs('terminal-install-failure.ts');

const commit = 'a'.repeat(40);
const partBytes = 8_388_608;
const never = () => assert.fail('no further request expected');

function plain() {
  return new AbortController().signal;
}

async function failure(request, signal = plain(), url = terminalArchiveUrl) {
  try {
    await downloadTerminalArchive(url, terminalRelease.archiveBytes, signal,
      () => {}, request);
  } catch (error) {
    return error;
  }
  return assert.fail('expected the download to fail');
}

// Serves the distribution index, then zero-filled ranges for part files.
function server(log) {
  return async (input, init) => {
    log.push(String(input));
    if (String(input) === terminalArchiveUrl) {
      return new Response(JSON.stringify({ commit }), { status: 200 });
    }
    const [start, end] = /bytes=(\d+)-(\d+)/u.exec(init.headers.Range)
      .slice(1).map(Number);
    return new Response(new Uint8Array(end - start + 1), {
      status: 206,
      headers: { 'Content-Range': `bytes ${start}-${end}/${partBytes}` },
    });
  };
}

test('an HTTP error on the index fails at fetch as a network error',
  async () => {
    const error = await failure(async () =>
      new Response('no', { status: 503 }));
    assert.equal(error.stage, 'fetch');
    assert.equal(error.errorClass, 'NetworkError');
  });

test('a rejected request fails at fetch, whatever was thrown', async () => {
  const thrown = [new TypeError('Failed to fetch'), undefined, null, 'boom',
    new DOMException('', 'NetworkError'), new Error('')];
  for (const value of thrown) {
    const error = await failure(async () => { throw value; });
    assert.equal(error.stage, 'fetch', String(value));
    assert.match(describeFailure('Download or install failed', error).text,
      /^Download or install failed: \S/u);
  }
  const network = await failure(async () => {
    throw new TypeError('Failed to fetch');
  });
  assert.equal(network.errorClass, 'NetworkError');
});

test('a URL that is not the pinned one fails at fetch', async () => {
  const error = await failure(never, plain(), 'https://example.test/x');
  assert.equal(error.stage, 'fetch');
});

test('a canceled download is a fetch-stage AbortError', async () => {
  const controller = new AbortController();
  controller.abort();
  const error = await failure(never, controller.signal);
  assert.equal(error.stage, 'fetch');
  assert.equal(error.errorClass, 'AbortError');
});

test('bytes that miss the pinned part hash fail at hash, not fetch',
  async () => {
    const log = [];
    const error = await failure(server(log));
    // Positive trigger: the index and both ranges of part-00 were fetched,
    // so the failure is the hash and not an earlier stage.
    assert.equal(log.length, 3);
    assert.match(log.at(-1), /part-00$/u);
    assert.equal(error.stage, 'hash');
    assert.equal(error.errorClass, 'IntegrityError');
  });
