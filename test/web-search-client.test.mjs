import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildSearchUrl, parseSearchContent, safeHttpUrl, searchWeb,
} from '../public/components/web-search-client.ts';

const VALIDATION =
  'Choose a provider and enter a query of up to 400 characters.';

function mockFetch(t, reply) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init });
    return reply(url, init);
  });
  return calls;
}

function jsonReply(body, status = 200) {
  return () => new Response(JSON.stringify(body), {
    status, headers: { 'content-type': 'application/json' },
  });
}

const NESTED = JSON.stringify({
  results: {
    web: [
      {
        url: 'https://developer.mozilla.org/en-US/docs/WebAssembly',
        title: 'WebAssembly | MDN',
        snippets: ['# WebAssembly', 'Wasm brings near-native speed.'],
        favicon_url: 'https://you.com/favicon?domain=developer.mozilla.org',
      },
      {
        url: 'https://example.com/guide',
        title: '',
        snippets: ['A plain guide.'],
      },
    ],
  },
  metadata: { query: 'WebAssembly MDN' },
});

test('no fetch until searchWeb is called; valid query sends one request',
  async (t) => {
    const calls = mockFetch(t, jsonReply({ content: NESTED, link: 'x' }));
    assert.equal(calls.length, 0);
    const url = buildSearchUrl('  WebAssembly MDN  ');
    assert.equal(
      url,
      'https://tabrun-search.lordxarus.workers.dev/api/search'
        + '?provider=you&query=WebAssembly+MDN');
    assert.equal(calls.length, 0);
    const outcome = await searchWeb('  WebAssembly MDN  ');
    assert.equal(outcome.ok, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.credentials, 'omit');
    assert.ok(calls[0].init.signal instanceof AbortSignal);
  });

test('validation rejects empty and over-400 queries without fetching',
  async (t) => {
    const calls = mockFetch(t, jsonReply({ content: NESTED }));
    assert.equal(buildSearchUrl('   '), undefined);
    assert.equal(buildSearchUrl('x'.repeat(401)), undefined);
    assert.ok(buildSearchUrl('x'.repeat(400)) !== undefined);
    for (const bad of ['', '   ', 'x'.repeat(401)]) {
      const outcome = await searchWeb(bad);
      assert.deepEqual(outcome, {
        ok: false, kind: 'validation', message: VALIDATION,
      });
    }
    assert.equal(calls.length, 0);
    const good = await searchWeb('MDN');
    assert.equal(good.ok, true);
    assert.equal(calls.length, 1);
  });

test('nested JSON content becomes titled results with snippets', () => {
  assert.deepEqual(parseSearchContent(NESTED), [
    {
      title: 'WebAssembly | MDN',
      url: 'https://developer.mozilla.org/en-US/docs/WebAssembly',
      snippet: '# WebAssembly Wasm brings near-native speed.',
    },
    {
      title: 'example.com',
      url: 'https://example.com/guide',
      snippet: 'A plain guide.',
    },
  ]);
});

test('truncated nested JSON keeps complete entries only', () => {
  const full = JSON.stringify({
    results: {
      web: [
        { url: 'https://a.example/one', title: 'One', snippets: ['first'] },
        { url: 'https://b.example/two', title: 'Two', snippets: ['second'] },
        { url: 'https://c.example/three', title: 'Three', snippets: ['cut'] },
      ],
    },
  });
  const cut = full.slice(0, full.indexOf('https://c.example') + 8);
  assert.deepEqual(parseSearchContent(cut), [
    { title: 'One', url: 'https://a.example/one', snippet: 'first' },
    { title: 'Two', url: 'https://b.example/two', snippet: 'second' },
  ]);
});

test('plain text triples become results', () => {
  const text = [
    'WebAssembly | MDN',
    'https://developer.mozilla.org/en-US/docs/WebAssembly',
    'Wasm brings near-native speed to the web.',
    '',
    'Example guide',
    'https://example.com/guide',
    'A plain guide.',
    '',
  ].join('\n');
  assert.deepEqual(parseSearchContent(text), [
    {
      title: 'WebAssembly | MDN',
      url: 'https://developer.mozilla.org/en-US/docs/WebAssembly',
      snippet: 'Wasm brings near-native speed to the web.',
    },
    {
      title: 'Example guide',
      url: 'https://example.com/guide',
      snippet: 'A plain guide.',
    },
  ]);
});

test('unsafe links are filtered, safe link kept', () => {
  assert.equal(safeHttpUrl('javascript:alert(1)'), undefined);
  assert.equal(safeHttpUrl('data:text/html,hi'), undefined);
  assert.equal(safeHttpUrl('//evil.example/x'), undefined);
  assert.equal(safeHttpUrl('ftp://example.com/f'), undefined);
  assert.equal(safeHttpUrl('https://user:pass@example.com/'), undefined);
  assert.equal(
    safeHttpUrl('https://example.com/a b'), 'https://example.com/a%20b');
  const mixed = JSON.stringify({
    results: {
      web: [
        { url: 'javascript:alert(1)', title: 'Bad', snippets: ['x'] },
        { url: 'https://good.example/page', title: 'Good', snippets: ['y'] },
      ],
    },
  });
  assert.deepEqual(parseSearchContent(mixed), [
    { title: 'Good', url: 'https://good.example/page', snippet: 'y' },
  ]);
});

test('429, 400 and upstream error bodies map to error outcomes',
  async (t) => {
    mockFetch(t, jsonReply(
      { error: 'Rate limit exceeded. Try again shortly.' }, 429));
    assert.deepEqual(await searchWeb('MDN'), {
      ok: false,
      kind: 'rate-limit',
      message: 'Search rate limit reached. Wait about a minute, '
        + 'then try again.',
    });
    t.mock.restoreAll();
    mockFetch(t, jsonReply({ error: VALIDATION }, 400));
    assert.deepEqual(await searchWeb('MDN'), {
      ok: false, kind: 'validation', message: VALIDATION,
    });
    t.mock.restoreAll();
    mockFetch(t, jsonReply({
      error: 'You.com returned HTTP 503', link: 'https://you.com/x',
    }));
    const upstream = await searchWeb('MDN');
    assert.deepEqual(upstream, {
      ok: false, kind: 'error', message: 'You.com returned HTTP 503',
    });
  });

test('offline rejection maps to offline outcome', async (t) => {
  mockFetch(t, async () => {
    throw new TypeError('Failed to fetch');
  });
  const outcome = await searchWeb('MDN');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.kind, 'offline');
  assert.match(outcome.message, /offline/i);
});

test('timeout and caller cancel are distinct outcomes', async (t) => {
  const hanging = async (_url, init) => new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () => {
      reject(new DOMException('Aborted', 'AbortError'));
    }, { once: true });
  });
  mockFetch(t, hanging);
  const timed = await searchWeb('MDN', { timeoutMs: 20 });
  assert.deepEqual(timed, {
    ok: false, kind: 'timeout', message: 'Search timed out. Try again.',
  });
  const controller = new AbortController();
  const pending = searchWeb('MDN', { signal: controller.signal });
  controller.abort();
  const cancelled = await pending;
  assert.deepEqual(cancelled, {
    ok: false, kind: 'cancelled', message: 'Search cancelled.',
  });
});

test('ok response validates link and falls back to search home', async (t) => {
  mockFetch(t, jsonReply({
    content: NESTED, link: 'javascript:alert(1)',
  }));
  const outcome = await searchWeb('MDN');
  assert.equal(outcome.ok, true);
  assert.equal(outcome.link, 'https://you.com');
  assert.equal(outcome.results.length, 2);
});
