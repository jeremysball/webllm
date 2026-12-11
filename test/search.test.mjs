import assert from 'node:assert/strict';
import { test } from 'node:test';
import { searchWeb } from '../search.mjs';

const query = 'javascript array map MDN';
const link = 'https://duckduckgo.com/?q=javascript%20array%20map%20MDN';

function setSerpApiKey(t, key) {
  const name = 'K2_DDG_SERPAPI_KEY';
  const previous = process.env[name];
  t.after(() => {
    if (previous === undefined) delete process.env[name];
    else process.env[name] = previous;
  });
  if (key === undefined) delete process.env[name];
  else process.env[name] = key;
}

async function searchFixture(t, body, status = 200) {
  setSerpApiKey(t);
  t.mock.method(globalThis, 'fetch', async (url) => {
    if (url.hostname === 'api.duckduckgo.com') return Response.json({ RelatedTopics: [], AbstractText: '' });
    assert.equal(url.href, 'https://html.duckduckgo.com/html/?q=javascript+array+map+MDN');
    return new Response(body, { status });
  });
  return searchWeb('duckduckgo', query);
}

test('DuckDuckGo extracts ordered results and snippets across HTML variants', async (t) => {
  const response = await searchFixture(t, `
    <a href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.org%2Fmap%3Fa%3D1%26b%3D2&amp;rut=hash" class='result__a extra'>Array.<b>map</b> &amp; &#x1F680;</a>
    <a href="/not-used" class="result__snippet">Return a <b>new</b> array.</a>
    <a class="result__a" href="/l/?uddg=not-a-url">Invalid redirect</a>
    <a class="result__a" href="javascript:alert(1)">Unsafe</a>
    <a class="result__a" href="https://example.net/?uddg=https://example.com/">Direct result</a>
    <a class=result__a href=//example.edu/map>Protocol relative</a>
    <a class="result__a" href="/l/?uddg=https%3A%2F%2Fexample.com%2Fmap">Relative redirect</a>
    <a class="result__a" href="https://example.edu/fifth">Outside limit</a>
  `);
  assert.deepEqual(response, { link, results: [
    { title: 'Array.map & 🚀', url: 'https://example.org/map?a=1&b=2', snippet: 'Return a new array.' },
    { title: 'Direct result', url: 'https://example.net/?uddg=https://example.com/' },
    { title: 'Protocol relative', url: 'https://example.edu/map' },
    { title: 'Relative redirect', url: 'https://example.com/map' },
  ] });
});

test('DuckDuckGo reports zero results when the results page explicitly says so', async (t) => {
  assert.deepEqual(await searchFixture(t, '<div class="result result--no-result"><div class="no-results">No results found</div></div>'), { results: [], link });
});

test('DuckDuckGo reports a challenge instead of using empty Instant Answers', async (t) => {
  assert.deepEqual(await searchFixture(t, '<form id="challenge-form" action="//duckduckgo.com/anomaly.js"></form>', 202), {
    error: 'DuckDuckGo requires human verification. Open DuckDuckGo to search directly.', link,
  });
});

test('DuckDuckGo reports unrecognized pages as errors, not no results', async (t) => {
  assert.deepEqual(await searchFixture(t, '<html><title>Service unavailable</title></html>'), {
    error: 'DuckDuckGo did not return a recognizable search results page.', link,
  });
});

test('DuckDuckGo preserves an upstream HTTP error', async (t) => {
  assert.deepEqual(await searchFixture(t, 'Service unavailable', 503), { error: 'DuckDuckGo returned HTTP 503.', link });
});

const fixtureKey = 'serpapi-test-key';
function mockSerpApi(t, reply) {
  setSerpApiKey(t, fixtureKey);
  const expected = 'https://serpapi.com/search?engine=duckduckgo&q=javascript+array+map+MDN&api_key=' + fixtureKey;
  return t.mock.method(globalThis, 'fetch', async (url, options) => {
    assert.equal(url.href, expected);
    assert.equal(options.redirect, 'error');
    return reply(url);
  });
}

test('configured SerpApi transport returns only usable DuckDuckGo organic results', async (t) => {
  const fetch = mockSerpApi(t, (requestURL) => Response.json({
    search_metadata: { status: 'Success', json_endpoint: requestURL.href },
    ads: [{ title: 'Ad', link: 'https://example.org/ad' }],
    organic_results: [
      { title: 'Leaked URL', link: requestURL.href },
      { title: 'Unsafe link', link: 'javascript:alert(1)' },
      { title: 'Array.<b>map</b>', link: 'https://example.org/map', snippet: 'Map &amp; return.' },
      { title: 'Array docs', link: 'https://example.net/arrays' },
    ],
  }));
  assert.deepEqual(await searchWeb('duckduckgo', query), { link, results: [
    { title: 'Array.map', url: 'https://example.org/map', snippet: 'Map & return.' },
    { title: 'Array docs', url: 'https://example.net/arrays' },
  ] });
  assert.equal(fetch.mock.callCount(), 1);
});

test('SerpApi sanitizes failed requests and responses without a fallback request', async (t) => {
  const cases = [
    [(url) => { throw new Error('Cannot fetch ' + url.href); }, 'Could not reach SerpApi for DuckDuckGo results.'],
    [(url) => Response.json({ error: url.href }, { status: 401 }), 'SerpApi returned HTTP 401 for DuckDuckGo results.'],
    [(url) => Response.json({ error: url.href, organic_results: [] }), 'SerpApi did not return DuckDuckGo results.'],
    [(url) => new Response('Malformed JSON: ' + url.href), 'SerpApi did not return readable DuckDuckGo results.'],
  ];
  let reply;
  const fetch = mockSerpApi(t, (url) => reply(url));
  for (const [fixture, error] of cases) {
    reply = fixture;
    assert.deepEqual(await searchWeb('duckduckgo', query), { error: error + ' Open DuckDuckGo to search directly.', link });
  }
  assert.equal(fetch.mock.callCount(), cases.length);
});
