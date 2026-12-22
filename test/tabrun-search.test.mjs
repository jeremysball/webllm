import assert from 'node:assert/strict';
import { test } from 'node:test';
import { build } from 'esbuild';

const ALLOWED_ORIGIN = 'https://jeremysball.github.io';
const VALIDATION_ERROR =
  'Choose a provider and enter a query of up to 400 characters.';

async function loadWorker() {
  const { outputFiles } = await build({
    entryPoints: [
      new URL('../worker/tabrun-search/index.ts', import.meta.url).pathname,
    ],
    bundle: true, format: 'esm', platform: 'node', write: false,
  });
  const code = Buffer.from(outputFiles[0].text).toString('base64');
  return import(`data:text/javascript;base64,${code}`);
}

const worker = await loadWorker();

function makeEnv({ success = true, throws = false } = {}) {
  const keys = [];
  const env = {
    RATE_LIMITER: {
      async limit({ key }) {
        keys.push(key);
        if (throws) throw new Error('limiter unavailable');
        return { success };
      },
    },
  };
  return { env, keys };
}

function mockYou(t, reply) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init });
    return reply();
  });
  return calls;
}

function youJson(text) {
  return () => Response.json({
    jsonrpc: '2.0', id: 1,
    result: { content: [{ type: 'text', text }] },
  });
}

function request(path, headers = {}, init = {}) {
  return new Request('https://tabrun-search.example' + path, {
    ...init,
    headers: { 'cf-connecting-ip': '203.0.113.7', ...headers },
  });
}

const SEARCH = '/api/search?provider=you&query=WebAssembly%20MDN';

test('you JSON upstream returns content, link, CORS, no-store', async (t) => {
  const calls = mockYou(t, youJson('WebAssembly MDN result'));
  const { env, keys } = makeEnv();
  const response = await worker.default.fetch(
    request(SEARCH, { Origin: ALLOWED_ORIGIN }), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    content: 'WebAssembly MDN result',
    link: 'https://you.com/search?q=WebAssembly%20MDN',
  });
  assert.equal(
    response.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual(keys, ['203.0.113.7']);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.you.com/mcp/free');
  assert.equal(calls[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(calls[0].init.body), {
    jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: {
      name: 'you-search',
      arguments: {
        query: 'WebAssembly MDN', count: 4,
        extraction: 'none', knowledge: { mode: 'off' },
      },
    },
  });
  assert.ok(calls[0].init.signal instanceof AbortSignal);
});

test('structuredContent fallback emits bounded text triples', async (t) => {
  const calls = mockYou(t, () => Response.json({
    jsonrpc: '2.0', id: 1,
    result: {
      content: [],
      structuredContent: {
        results: {
          web: [
            {
              url: 'https://developer.mozilla.org/en-US/docs/WebAssembly',
              title: 'WebAssembly | MDN',
              snippets: ['Wasm brings speed.'],
            },
            {
              url: 'https://example.com/guide',
              title: '',
              snippets: ['A guide.'],
            },
            {
              url: 'https://example.com/huge',
              title: 'Huge',
              snippets: ['x'.repeat(7000)],
            },
          ],
        },
      },
    },
  }));
  const { env } = makeEnv();
  const response = await worker.default.fetch(
    request(SEARCH, { Origin: ALLOWED_ORIGIN }), env);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.content, [
    'WebAssembly | MDN',
    'https://developer.mozilla.org/en-US/docs/WebAssembly',
    'Wasm brings speed.',
    '',
    'https://example.com/guide',
    'https://example.com/guide',
    'A guide.',
  ].join('\n'));
  assert.equal(body.content.length < 6000, true);
  assert.equal(body.link,
    'https://you.com/search?q=WebAssembly%20MDN');
  assert.equal(calls.length, 1);
});

test('you SSE upstream content is extracted', async (t) => {
  const calls = mockYou(t, () => new Response(
    'event: message\ndata: {"jsonrpc":"2.0","id":1,'
      + '"result":{"content":[{"type":"text","text":"sse hit"}]}}\n',
    { headers: { 'content-type': 'text/event-stream' } }));
  const { env } = makeEnv();
  const response = await worker.default.fetch(request(SEARCH), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    content: 'sse hit',
    link: 'https://you.com/search?q=WebAssembly%20MDN',
  });
  assert.equal(calls.length, 1);
});

test('upstream HTTP failure stays a 200 error body with link', async (t) => {
  const calls = mockYou(t, () => new Response('down', { status: 503 }));
  const { env } = makeEnv();
  const response = await worker.default.fetch(request(SEARCH), env);
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {
    error: 'You.com returned HTTP 503',
    link: 'https://you.com/search?q=WebAssembly%20MDN',
  });
  assert.equal(calls.length, 1);
});

test('validation rejects bad provider, empty and long queries', async (t) => {
  const calls = mockYou(t, youJson('ok'));
  const { env } = makeEnv();
  const valid = await worker.default.fetch(request(SEARCH), env);
  assert.equal(valid.status, 200);
  assert.equal(calls.length, 1);
  for (const path of [
    '/api/search?provider=duckduckgo&query=MDN',
    '/api/search?provider=you',
    '/api/search?provider=you&query=' + 'x'.repeat(401),
  ]) {
    const response = await worker.default.fetch(request(path), env);
    assert.equal(response.status, 400);
    assert.deepEqual(await response.json(), { error: VALIDATION_ERROR });
  }
  assert.equal(calls.length, 1);
});

test('rate limit blocks before upstream; limiter error fails closed',
  async (t) => {
    const calls = mockYou(t, youJson('ok'));
    const allowed = makeEnv();
    const ok = await worker.default.fetch(request(SEARCH), allowed.env);
    assert.equal(ok.status, 200);
    assert.equal(calls.length, 1);
    const limited = makeEnv({ success: false });
    const blocked = await worker.default.fetch(request(SEARCH), limited.env);
    assert.equal(blocked.status, 429);
    assert.deepEqual(await blocked.json(), {
      error: 'Rate limit exceeded. Try again shortly.',
    });
    assert.equal(blocked.headers.get('retry-after'), '60');
    const broken = makeEnv({ throws: true });
    const unavailable = await worker.default.fetch(
      request(SEARCH), broken.env);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), {
      error: 'Search unavailable.',
    });
    assert.equal(calls.length, 1);
  });

test('CORS allows only the exact Pages origin', async (t) => {
  const calls = mockYou(t, youJson('ok'));
  const { env } = makeEnv();
  const evil = await worker.default.fetch(
    request(SEARCH, { Origin: 'https://evil.example' }), env);
  assert.equal(evil.status, 200);
  assert.equal(evil.headers.get('access-control-allow-origin'), null);
  assert.equal(calls.length, 1);
  const preflight = await worker.default.fetch(request(
    '/api/search', { Origin: ALLOWED_ORIGIN }, { method: 'OPTIONS' }), env);
  assert.equal(preflight.status, 204);
  assert.equal(
    preflight.headers.get('access-control-allow-origin'), ALLOWED_ORIGIN);
  assert.match(
    preflight.headers.get('access-control-allow-methods') ?? '', /GET/);
  const badPreflight = await worker.default.fetch(request(
    '/api/search', { Origin: 'https://evil.example' },
    { method: 'OPTIONS' }), env);
  assert.equal(badPreflight.status, 403);
  assert.equal(badPreflight.headers.get('access-control-allow-origin'), null);
});

test('wrong method and path do not reach upstream', async (t) => {
  const calls = mockYou(t, youJson('ok'));
  const { env } = makeEnv();
  const valid = await worker.default.fetch(request(SEARCH), env);
  assert.equal(valid.status, 200);
  assert.equal(calls.length, 1);
  const posted = await worker.default.fetch(
    request(SEARCH, {}, { method: 'POST' }), env);
  assert.equal(posted.status, 405);
  const missing = await worker.default.fetch(request('/nope'), env);
  assert.equal(missing.status, 404);
  assert.equal(calls.length, 1);
});
