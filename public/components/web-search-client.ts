// Browser-only web search (brief §3): no search Worker, no proxy, no
// account or private key. The browser fetches DuckDuckGo's public HTML
// results page directly and parses it locally. If the provider blocks
// in-page requests (CORS/network), the outcome is an explicit
// 'external' failure carrying a clearly-labelled external search link
// — never a proxy, and never a claim that external results are
// integrated citations.
export const SEARCH_HOME_URL = 'https://duckduckgo.com';
export const WIKIPEDIA_HOME_URL = 'https://en.wikipedia.org';

export type SearchProvider = 'duckduckgo' | 'wikipedia';

export function providerHomeUrl(provider: SearchProvider): string {
  return provider === 'wikipedia' ? WIKIPEDIA_HOME_URL : SEARCH_HOME_URL;
}
export const SEARCH_ENDPOINT = 'https://html.duckduckgo.com/html/';

const MAX_QUERY_LENGTH = 400;
const MAX_RESULTS = 8;
const SNIPPET_LENGTH = 280;
const DEFAULT_TIMEOUT_MS = 10_000;
const VALIDATION_MESSAGE =
  'Choose a provider and enter a query of up to 400 characters.';

export interface SearchResultItem {
  readonly title: string;
  readonly url: string;
  readonly snippet: string;
}

export type SearchOutcome =
  | {
    readonly ok: true;
    readonly results: readonly SearchResultItem[];
    readonly link: string;
  }
  | {
    readonly ok: false;
    readonly kind:
      | 'validation' | 'rate-limit'
      | 'timeout' | 'cancelled' | 'error';
    readonly message: string;
  }
  | {
    // Embedded results could not be loaded in-page; `link` opens the
    // same search on the provider's own site. Labelled external in UI.
    readonly ok: false;
    readonly kind: 'external';
    readonly message: string;
    readonly link: string;
  };

export interface SearchOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
  readonly provider?: SearchProvider;
}

const entities: Readonly<Record<string, string>> = {
  amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ',
};

function decodeEntities(value: string): string {
  return value.replace(/&(amp|lt|gt|quot|apos|nbsp|#(?:[0-9]+|x[\da-f]+));/gi,
    (entity, name: string) => {
      const named = entities[name.toLowerCase()];
      if (named !== undefined) return named;
      const code = Number.parseInt(
        name.startsWith('#x') || name.startsWith('#X')
          ? name.slice(2) : name.slice(1),
        name.startsWith('#x') || name.startsWith('#X') ? 16 : 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : entity;
    });
}

function textOf(value: string): string {
  return decodeEntities(value.replace(/<[^>]*>/g, ''))
    .replace(/\s+/g, ' ').trim();
}

export function safeHttpUrl(raw: string): string | undefined {
  let url: URL;
  try {
    url = new URL(raw.trim());
  } catch {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') {
    return undefined;
  }
  if (url.username !== '' || url.password !== '') return undefined;
  return url.href;
}

function trimmedQuery(query: string): string | undefined {
  const trimmed = query.trim();
  return trimmed.length === 0 || trimmed.length > MAX_QUERY_LENGTH
    ? undefined : trimmed;
}

export function buildSearchUrl(
  query: string, provider: SearchProvider = 'duckduckgo',
): string | undefined {
  const trimmed = trimmedQuery(query);
  if (trimmed === undefined) return undefined;
  if (provider === 'wikipedia') {
    // Wikipedia's API is CORS-enabled (origin=*): integrated results
    // load in-page. Only the query is sent — no chat or prompt text.
    return WIKIPEDIA_HOME_URL + '/w/api.php?action=query&list=search' +
      '&format=json&origin=*&srlimit=8&srsearch=' +
      encodeURIComponent(trimmed);
  }
  return SEARCH_ENDPOINT + '?q=' + encodeURIComponent(trimmed);
}

// User-facing provider search URL (opens on the provider itself).
export function externalSearchUrl(
  query: string, provider: SearchProvider = 'duckduckgo',
): string | undefined {
  const trimmed = trimmedQuery(query);
  if (trimmed === undefined) return undefined;
  if (provider === 'wikipedia') {
    return WIKIPEDIA_HOME_URL + '/w/index.php?search=' +
      encodeURIComponent(trimmed);
  }
  return SEARCH_HOME_URL + '/?q=' + encodeURIComponent(trimmed);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isUnknownArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

export function parseWikipediaResults(
  data: unknown,
): {kind: 'results'; results: SearchResultItem[]} |
  {kind: 'unrecognized'} {
  const root = isRecord(data) ? data['query'] : undefined;
  const list = isRecord(root) ? root['search'] : undefined;
  if (!isUnknownArray(list)) return {kind: 'unrecognized'};
  const results: SearchResultItem[] = [];
  for (const entry of list) {
    if (!isRecord(entry)) continue;
    const title: unknown = entry['title'];
    const snippet: unknown = entry['snippet'];
    if (typeof title !== 'string' || !title) continue;
    const url = safeHttpUrl(WIKIPEDIA_HOME_URL + '/wiki/' +
      encodeURIComponent(title.replace(/ /g, '_')));
    if (!url) continue;
    results.push({
      title,
      url,
      snippet: typeof snippet === 'string'
        ? textOf(snippet).slice(0, SNIPPET_LENGTH) : '',
    });
    if (results.length >= MAX_RESULTS) break;
  }
  return {kind: 'results', results};
}

function hostnameLabel(url: string): string {
  try {
    const host = new URL(url).hostname;
    return host === '' ? url : host;
  } catch {
    return url;
  }
}

function capSnippet(text: string): string {
  const flat = text.replace(/\s+/g, ' ').trim();
  if (flat.length <= SNIPPET_LENGTH) return flat;
  const cut = flat.slice(0, SNIPPET_LENGTH);
  const lastSpace = cut.lastIndexOf(' ');
  const head = lastSpace > 80 ? cut.slice(0, lastSpace) : cut;
  return head + '…';
}

function makeItem(
  rawUrl: string,
  rawTitle: string | undefined,
  rawSnippet: string,
): SearchResultItem | undefined {
  const url = safeHttpUrl(rawUrl);
  if (url === undefined) return undefined;
  const title = rawTitle?.trim() ?? '';
  return {
    title: title === '' ? hostnameLabel(url) : title,
    url,
    snippet: capSnippet(rawSnippet),
  };
}

function finalize(items: SearchResultItem[]): SearchResultItem[] {
  const seen = new Set<string>();
  const results: SearchResultItem[] = [];
  for (const item of items) {
    if (seen.has(item.url)) continue;
    seen.add(item.url);
    results.push(item);
    if (results.length >= MAX_RESULTS) break;
  }
  return results;
}

function resultURL(href: string | undefined, base: string): string | undefined {
  if (!href) return undefined;
  let link: URL;
  try {
    link = new URL(decodeEntities(href), base);
  } catch {
    return undefined;
  }
  const redirect = (link.hostname === 'duckduckgo.com' ||
    link.hostname === 'html.duckduckgo.com') && link.pathname === '/l/';
  let url = link;
  if (redirect) {
    const target = link.searchParams.get('uddg');
    if (!target) return undefined;
    try {
      url = new URL(target);
    } catch {
      return undefined;
    }
  } else if (!/^(?:https?:)?\/\//i.test(href.trim())) {
    return undefined;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return undefined;
  if (url.username !== '' || url.password !== '') return undefined;
  return url.href;
}

export type HtmlParse =
  | { readonly kind: 'results'; readonly results: readonly SearchResultItem[] }
  | { readonly kind: 'none' }
  | { readonly kind: 'challenge' }
  | { readonly kind: 'unrecognized' };

// Parse DuckDuckGo HTML results locally (title anchors + snippets).
// Regex tag scan, mirroring the former server parser's behaviour but
// running entirely in the browser over the already-fetched page.
export function parseHtmlResults(html: string, base: string): HtmlParse {
  const items: SearchResultItem[] = [];
  let pending: { title: string; url: string } | undefined;
  let noResults = false;
  for (const match of html.matchAll(
    /<!--[\s\S]*?-->|<(a|div|form)\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)) {
    if (!match[1]) continue;
    const attrs: Record<string, string> = {};
    for (const [, name, double, single, bare] of
      (match[2] ?? '').matchAll(
        /([^\s=/>]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
      if (!name) continue;
      const key = name.toLowerCase();
      attrs[key] ??= double ?? single ?? bare ?? '';
    }
    const tag = match[1].toLowerCase();
    const classes = (attrs['class'] ?? '').split(/\s+/);
    if ((tag === 'form' && (attrs['id'] === 'challenge-form' ||
        /\/anomaly\.js(?:[?#]|$)/.test(attrs['action'] ?? ''))) ||
        classes.includes('anomaly-modal__modal')) {
      return {kind: 'challenge'};
    }
    if (classes.includes('no-results') ||
        classes.includes('result--no-result')) {
      noResults = true;
    }
    if (tag !== 'a') continue;
    const end = match.index + match[0].length;
    const close = /<\/a\s*>/gi;
    close.lastIndex = end;
    const closing = close.exec(html);
    if (!closing) continue;
    const label = textOf(html.slice(end, closing.index));
    if (!label) continue;
    if (classes.includes('result__snippet')) {
      if (pending) {
        const item = makeItem(pending.url, pending.title, label);
        if (item) items.push(item);
        pending = undefined;
      }
      continue;
    }
    if (classes.includes('result__a')) {
      if (pending) {
        const item = makeItem(pending.url, pending.title, '');
        if (item) items.push(item);
      }
      const url = resultURL(attrs['href'], base);
      pending = url ? {title: label, url} : undefined;
    }
  }
  if (pending) {
    const item = makeItem(pending.url, pending.title, '');
    if (item) items.push(item);
  }
  if (items.length) return {kind: 'results', results: finalize(items)};
  return noResults ? {kind: 'none'} : {kind: 'unrecognized'};
}

function externalFailure(
  query: string, message: string, provider: SearchProvider,
): SearchOutcome {
  const link = externalSearchUrl(query, provider) ??
    providerHomeUrl(provider);
  return {ok: false, kind: 'external', message, link};
}

function providerName(provider: SearchProvider): string {
  return provider === 'wikipedia' ? 'Wikipedia' : 'DuckDuckGo';
}

export async function searchWeb(
  query: string,
  options: SearchOptions = {},
): Promise<SearchOutcome> {
  const provider: SearchProvider = options.provider ?? 'duckduckgo';
  const url = buildSearchUrl(query, provider);
  if (url === undefined) {
    return {ok: false, kind: 'validation', message: VALIDATION_MESSAGE};
  }
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const callerSignal: AbortSignal | undefined = options.signal;
  const timeoutState: { timedOut: boolean } = {timedOut: false};
  const onCallerAbort = (): void => {
    controller.abort();
  };
  if (callerSignal !== undefined) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, {once: true});
  }
  const timer = setTimeout(() => {
    timeoutState.timedOut = true;
    controller.abort();
  }, timeoutMs);
  let response: Response;
  try {
    response = await fetch(url, {
      credentials: 'omit',
      signal: controller.signal,
    });
  } catch (error) {
    if (timeoutState.timedOut) {
      return {
        ok: false, kind: 'timeout', message: 'Search timed out. Try again.',
      };
    }
    if (callerSignal?.aborted === true) {
      return {ok: false, kind: 'cancelled', message: 'Search cancelled.'};
    }
    if (error instanceof TypeError) {
      // Offline and CORS-blocked fetches both surface as TypeError;
      // do not guess which — say both, and offer the external link.
      // Local chat still works offline.
      return externalFailure(query,
        'This browser could not load embedded search results ' +
        '(you may be offline, or the provider blocks in-page ' +
        'requests). Open the search on ' + providerName(provider) +
        ' instead; that is an external site, not embedded results. ' +
        'Local chat still works offline.', provider);
    }
    return {ok: false, kind: 'error', message: 'Search failed. Try again.'};
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
  if (!response.ok) {
    if (response.status === 429) {
      return {
        ok: false, kind: 'rate-limit',
        message: 'Search rate limit reached. Wait about a minute, ' +
          'then try again.',
      };
    }
    if (response.status === 403 && provider === 'duckduckgo') {
      return externalFailure(query,
        'DuckDuckGo wants human verification before showing results ' +
        'in-page. Open the search on DuckDuckGo instead; that is an ' +
        'external site, not embedded results.', provider);
    }
    return {
      ok: false, kind: 'error',
      message: 'Search failed (HTTP ' + String(response.status) +
        '). Try again.',
    };
  }
  const link = externalSearchUrl(query, provider) ??
    providerHomeUrl(provider);
  if (provider === 'wikipedia') {
    let data: unknown;
    try {
      const payload: {json(): Promise<unknown>} = response;
      data = await payload.json();
    } catch {
      return {ok: false, kind: 'error',
        message: 'Wikipedia returned unreadable results. Try again.'};
    }
    const parsed = parseWikipediaResults(data);
    if (parsed.kind === 'unrecognized') {
      return externalFailure(query,
        'Wikipedia returned a response this browser could not read ' +
        'as results. Open the search on Wikipedia instead; that is ' +
        'an external site, not embedded results.', provider);
    }
    return {ok: true, results: parsed.results, link};
  }
  const parsed = parseHtmlResults(await response.text(), url);
  if (parsed.kind === 'challenge') {
    return externalFailure(query,
      'DuckDuckGo requires human verification before showing results ' +
      'in-page. Open the search on DuckDuckGo instead; that is an ' +
      'external site, not embedded results.', provider);
  }
  if (parsed.kind === 'unrecognized') {
    return externalFailure(query,
      'The search provider returned a page this browser could not ' +
      'read as results. Open the search on DuckDuckGo instead; that ' +
      'is an external site, not embedded results.', provider);
  }
  return {
    ok: true,
    results: parsed.kind === 'results' ? parsed.results : [],
    link,
  };
}
