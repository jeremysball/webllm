import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  buildSearchUrl, externalSearchUrl, parseHtmlResults, parseWikipediaResults,
  safeHttpUrl, searchWeb,
} from '../public/components/web-search-client.ts';

const VALIDATION =
  'Choose a provider and enter a query of up to 400 characters.';
const BASE = 'https://html.duckduckgo.com/html/?q=MDN';

function mockFetch(t, reply) {
  const calls = [];
  t.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url: String(url), init });
    return reply(url, init);
  });
  return calls;
}

function htmlReply(body, status = 200) {
  return () => new Response(body, {
    status, headers: { 'content-type': 'text/html; charset=utf-8' },
  });
}

const RESULTS_HTML = `
<a rel="nofollow" class="result__a"
  href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fdeveloper.mozilla.org%2Fen-US%2Fdocs%2FWebAssembly&amp;rut=x">WebAssembly | MDN</a>
<a class="result__snippet" href="//duckduckgo.com/l/?uddg=x">Wasm brings <b>near-native</b> speed &amp; more.</a>
<a rel="nofollow" class="result__a" href="https://example.com/guide">Example guide</a>
<a class="result__snippet" href="https://example.com/guide">A plain guide.</a>`;

test('no fetch until searchWeb is called; valid query sends one direct request',
  async (t) => {
    const calls = mockFetch(t, htmlReply(RESULTS_HTML));
    assert.equal(calls.length, 0);
    assert.equal(
      buildSearchUrl('  WebAssembly MDN  '),
      'https://html.duckduckgo.com/html/?q=WebAssembly%20MDN');
    assert.equal(externalSearchUrl('WebAssembly MDN'),
      'https://duckduckgo.com/?q=WebAssembly%20MDN');
    assert.equal(calls.length, 0);
    const outcome = await searchWeb('  WebAssembly MDN  ');
    assert.equal(outcome.ok, true);
    assert.equal(calls.length, 1);
    assert.match(calls[0].url, /^https:\/\/html\.duckduckgo\.com\/html\/\?q=/);
    assert.equal(calls[0].init.credentials, 'omit');
    assert.ok(calls[0].init.signal instanceof AbortSignal);
  });

test('validation rejects empty and over-400 queries without fetching',
  async (t) => {
    const calls = mockFetch(t, htmlReply(RESULTS_HTML));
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

test('DDG HTML becomes titled results with snippets and citation links', () => {
  assert.deepEqual(parseHtmlResults(RESULTS_HTML, BASE), {
    kind: 'results',
    results: [
      {
        title: 'WebAssembly | MDN',
        url: 'https://developer.mozilla.org/en-US/docs/WebAssembly',
        snippet: 'Wasm brings near-native speed & more.',
      },
      {
        title: 'Example guide',
        url: 'https://example.com/guide',
        snippet: 'A plain guide.',
      },
    ],
  });
});

test('unsafe links are filtered, safe link kept', () => {
  assert.equal(safeHttpUrl('javascript:alert(1)'), undefined);
  assert.equal(safeHttpUrl('data:text/html,hi'), undefined);
  assert.equal(safeHttpUrl('//evil.example/x'), undefined);
  assert.equal(safeHttpUrl('ftp://example.com/f'), undefined);
  assert.equal(safeHttpUrl('https://user:pass@example.com/'), undefined);
  assert.equal(
    safeHttpUrl('https://example.com/a b'), 'https://example.com/a%20b');
  const mixed = `
    <a class="result__a" href="javascript:alert(1)">Bad</a>
    <a class="result__snippet" href="javascript:alert(1)">x</a>
    <a class="result__a" href="https://good.example/page">Good</a>
    <a class="result__snippet" href="https://good.example/page">y</a>`;
  assert.deepEqual(parseHtmlResults(mixed, BASE), {
    kind: 'results',
    results: [
      { title: 'Good', url: 'https://good.example/page', snippet: 'y' },
    ],
  });
});

test('challenge and unrecognized pages become external-link outcomes', async (t) => {
  mockFetch(t, htmlReply(
    '<form id="challenge-form" action="/anomaly.js"></form>'));
  const challenge = await searchWeb('MDN');
  assert.equal(challenge.ok, false);
  assert.equal(challenge.kind, 'external');
  assert.equal(challenge.link, 'https://duckduckgo.com/?q=MDN');
  assert.match(challenge.message, /external site/);
  t.mock.restoreAll();
  mockFetch(t, htmlReply('<html><body>surprise</body></html>'));
  const unrecognized = await searchWeb('MDN');
  assert.equal(unrecognized.ok, false);
  assert.equal(unrecognized.kind, 'external');
  assert.equal(unrecognized.link, 'https://duckduckgo.com/?q=MDN');
});

test('blocked in-page fetch (TypeError) becomes external, never proxied', async (t) => {
  mockFetch(t, async () => {
    throw new TypeError('Failed to fetch');
  });
  const outcome = await searchWeb('MDN');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.kind, 'external');
  assert.equal(outcome.link, 'https://duckduckgo.com/?q=MDN');
  assert.match(outcome.message, /external site/);
});

test('429 maps to rate-limit, 403 to external, other HTTP to error', async (t) => {
  mockFetch(t, htmlReply('slow down', 429));
  assert.deepEqual(await searchWeb('MDN'), {
    ok: false,
    kind: 'rate-limit',
    message: 'Search rate limit reached. Wait about a minute, '
      + 'then try again.',
  });
  t.mock.restoreAll();
  mockFetch(t, htmlReply('forbidden', 403));
  const forbidden = await searchWeb('MDN');
  assert.equal(forbidden.kind, 'external');
  assert.equal(forbidden.link, 'https://duckduckgo.com/?q=MDN');
  t.mock.restoreAll();
  mockFetch(t, htmlReply('boom', 503));
  assert.deepEqual(await searchWeb('MDN'), {
    ok: false, kind: 'error',
    message: 'Search failed (HTTP 503). Try again.',
  });
});

test('no-results page is an ok empty outcome with the provider link', async (t) => {
  mockFetch(t, htmlReply('<div class="no-results">No results.</div>'));
  const outcome = await searchWeb('MDN');
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.results, []);
  assert.equal(outcome.link, 'https://duckduckgo.com/?q=MDN');
});

test('Wikipedia API is CORS-integrated with article citations', async (t) => {
  const body = JSON.stringify({
    query: {
      search: [
        {
          title: 'WebAssembly',
          snippet: 'WebAssembly (<b>Wasm</b>) is a binary instruction format.',
        },
        {title: '', snippet: 'skipped'},
        {title: 'MDN Web Docs', snippet: 'Documentation.'},
      ],
    },
  });
  const calls = mockFetch(t, () => new Response(body, {
    status: 200, headers: {'content-type': 'application/json'},
  }));
  assert.equal(
    buildSearchUrl(' WebAssembly ', 'wikipedia'),
    'https://en.wikipedia.org/w/api.php?action=query&list=search' +
    '&format=json&origin=*&srlimit=8&srsearch=WebAssembly');
  assert.equal(externalSearchUrl('WebAssembly', 'wikipedia'),
    'https://en.wikipedia.org/w/index.php?search=WebAssembly');
  assert.equal(parseWikipediaResults({nope: 1}).kind, 'unrecognized');
  const outcome = await searchWeb('WebAssembly', {provider: 'wikipedia'});
  assert.equal(outcome.ok, true);
  assert.equal(calls.length, 1);
  assert.match(calls[0].url, /origin=\*/);
  assert.deepEqual(outcome.results, [
    {
      title: 'WebAssembly',
      url: 'https://en.wikipedia.org/wiki/WebAssembly',
      snippet: 'WebAssembly (Wasm) is a binary instruction format.',
    },
    {
      title: 'MDN Web Docs',
      url: 'https://en.wikipedia.org/wiki/MDN_Web_Docs',
      snippet: 'Documentation.',
    },
  ]);
  assert.equal(outcome.link,
    'https://en.wikipedia.org/w/index.php?search=WebAssembly');
  t.mock.restoreAll();
  mockFetch(t, async () => { throw new TypeError('Failed to fetch'); });
  const offline = await searchWeb('WebAssembly', {provider: 'wikipedia'});
  assert.equal(offline.ok, false);
  assert.equal(offline.kind, 'external');
  assert.equal(offline.link,
    'https://en.wikipedia.org/w/index.php?search=WebAssembly');
  assert.match(offline.message, /offline/);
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
