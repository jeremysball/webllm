const providerLinks = {
  you: (query) => 'https://you.com/search?q=' + encodeURIComponent(query),
  duckduckgo: (query) => 'https://duckduckgo.com/?q=' + encodeURIComponent(query),
};

const entities = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ' };

function decodeEntities(value) {
  return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#(?:[0-9]+|x[\da-f]+));/gi, (entity, name) => {
    if (name[0] !== '#') return entities[name.toLowerCase()];
    const point = Number(name.replace(/^#x/i, '0x').replace(/^#/, ''));
    return point > 0 && point <= 0x10ffff && !(point >= 0xd800 && point <= 0xdfff)
      ? String.fromCodePoint(point) : '\uFFFD';
  });
}

function text(value) {
  return decodeEntities(value.replace(/<[^>]*>/g, '')).replace(/\s+/g, ' ').trim().slice(0, 500);
}

async function youSearch(query, signal) {
  const response = await fetch('https://api.you.com/mcp/free', {
    method: 'POST', signal,
    headers: { 'Content-Type': 'application/json', Accept: 'application/json, text/event-stream' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
      params: { name: 'you-search', arguments: { query, count: 4, extraction: 'none', knowledge: { mode: 'off' } } } }),
  });
  if (!response.ok) throw new Error('You.com returned HTTP ' + response.status);
  const raw = await response.text();
  const messages = raw.startsWith('{') ? [raw] : raw.split('\n').filter((line) => line.startsWith('data: ')).map((line) => line.slice(6));
  const item = messages.map(JSON.parse).find((message) => message.id === 1);
  const content = item?.result?.content?.map((entry) => entry.text).filter(Boolean).join('\n');
  if (!item || item.error || item.result?.isError || /^Error:/i.test(content ?? '')) {
    throw new Error(content?.slice(0, 300) || 'You.com did not return results.');
  }
  return { content: (content || JSON.stringify(item.result?.structuredContent ?? {})).slice(0, 6000) };
}

function resultURL(href, base) {
  if (!href) return;
  const link = URL.parse(decodeEntities(href), base);
  if (!link) return;
  const redirect = ['duckduckgo.com', 'html.duckduckgo.com'].includes(link.hostname) && link.pathname === '/l/';
  const url = redirect ? URL.parse(link.searchParams.get('uddg') ?? '') : link;
  if (!url || (!redirect && !/^(?:https?:)?\/\//i.test(href.trim()))) return;
  if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return;
  return url.href;
}

function htmlResults(html, base) {
  const results = [];
  let result;
  let noResults = false;
  // Scan only the tags DuckDuckGo uses for results and page-state markers.
  for (const match of html.matchAll(/<!--[\s\S]*?-->|<(a|div|form)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    if (!match[1]) continue;
    const attrs = Object.create(null);
    for (const [, name, double, single, bare] of match[2].matchAll(/([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      attrs[name.toLowerCase()] ??= double ?? single ?? bare ?? '';
    }
    const tag = match[1].toLowerCase();
    const classes = (attrs.class ?? '').split(/\s+/);
    if ((tag === 'form' && (attrs.id === 'challenge-form' || /\/anomaly\.js(?:[?#]|$)/.test(attrs.action ?? ''))) ||
        classes.includes('anomaly-modal__modal')) {
      return { challenge: true };
    }
    if (classes.includes('no-results') || classes.includes('result--no-result')) noResults = true;
    if (tag !== 'a') continue;
    const title = classes.includes('result__a');
    if (title) result = undefined;
    if (!(title ? results.length < 4 : result && !result.snippet && classes.includes('result__snippet'))) continue;
    const end = match.index + match[0].length;
    const close = /<\/a\s*>/gi;
    close.lastIndex = end;
    const closing = close.exec(html);
    if (!closing) continue;
    const label = text(html.slice(end, closing.index));
    if (!label) continue;
    if (!title) {
      result.snippet = label;
      continue;
    }
    const url = resultURL(attrs.href, base);
    if (url) {
      result = { title: label, url };
      results.push(result);
    }
  }
  return { results, noResults };
}

async function duckSearch(query, signal) {
  const key = process.env.K2_DDG_SERPAPI_KEY?.trim();
  if (key) return duckSearchViaSerpApi(query, signal, key);
  const htmlURL = new URL('https://html.duckduckgo.com/html/');
  htmlURL.searchParams.set('q', query);
  const response = await fetch(htmlURL, { signal });
  const { results, noResults, challenge } = htmlResults(await response.text(), htmlURL);
  if (challenge) throw new Error('DuckDuckGo requires human verification. Open DuckDuckGo to search directly.');
  if (!response.ok) throw new Error('DuckDuckGo returned HTTP ' + response.status + '.');
  if (response.status === 200 && (results.length || noResults)) return { results };
  // Instant Answers are not web search results; the API can return empty data on success.
  throw new Error('DuckDuckGo did not return a recognizable search results page.');
}

async function duckSearchViaSerpApi(query, signal, key) {
  const endpoint = new URL('https://serpapi.com/search');
  endpoint.search = new URLSearchParams({ engine: 'duckduckgo', q: query, api_key: key });
  const handoff = ' Open DuckDuckGo to search directly.';
  let response;
  try {
    response = await fetch(endpoint, { signal, redirect: 'error' });
  } catch {
    throw new Error('Could not reach SerpApi for DuckDuckGo results.' + handoff);
  }
  if (!response.ok) {
    throw new Error('SerpApi returned HTTP ' + response.status + ' for DuckDuckGo results.' + handoff);
  }
  let data;
  try {
    data = await response.json();
  } catch {
    throw new Error('SerpApi did not return readable DuckDuckGo results.' + handoff);
  }
  const status = data?.search_metadata?.status;
  if (data?.error || (status && status !== 'Success') || !Array.isArray(data?.organic_results)) {
    throw new Error('SerpApi did not return DuckDuckGo results.' + handoff);
  }
  const results = [];
  const encodedKey = encodeURIComponent(key);
  for (const item of data.organic_results) {
    if (typeof item?.title !== 'string' || typeof item.link !== 'string') continue;
    const title = text(item.title);
    const url = resultURL(item.link);
    const snippet = typeof item.snippet === 'string' ? text(item.snippet) : '';
    // Return only organic fields, never metadata or a link that echoes the request key.
    if (!title || !url || title.includes(key) || snippet.includes(key) ||
        url.includes(key) || url.includes(encodedKey)) continue;
    results.push(snippet ? { title, url, snippet } : { title, url });
    if (results.length === 4) break;
  }
  if (!results.length && data.organic_results.length) {
    throw new Error('SerpApi did not return usable DuckDuckGo results.' + handoff);
  }
  return { results };
}

export async function searchWeb(provider, query) {
  if (!Object.hasOwn(providerLinks, provider) || !query || query.length > 400) {
    throw new Error('Choose a provider and enter a query of up to 400 characters.');
  }
  const link = providerLinks[provider](query);
  try {
    const result = await (provider === 'you' ? youSearch : duckSearch)(query, AbortSignal.timeout(10000));
    return { ...result, link };
  } catch (error) {
    return { error: error.message, link };
  }
}
