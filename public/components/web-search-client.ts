export const SEARCH_ENDPOINT =
  'https://tabrun-search.lordxarus.workers.dev/api/search';
export const SEARCH_HOME_URL = 'https://you.com';

const MAX_QUERY_LENGTH = 400;
const MAX_RESULTS = 8;
const SNIPPET_LENGTH = 280;
const ERROR_MESSAGE_LENGTH = 200;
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
      | 'validation' | 'rate-limit' | 'offline'
      | 'timeout' | 'cancelled' | 'error';
    readonly message: string;
  };

type FailureKind = Extract<SearchOutcome, { ok: false }>['kind'];

export interface SearchOptions {
  readonly signal?: AbortSignal;
  readonly timeoutMs?: number;
}

type Message = Readonly<Record<string, unknown>>;

const parseJson: (text: string) => unknown = JSON.parse;

function isRecord(value: unknown): value is Message {
  return typeof value === 'object' && value !== null;
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function parseJsonSafe(text: string): unknown {
  try {
    return parseJson(text);
  } catch {
    return undefined;
  }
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

export function buildSearchUrl(query: string): string | undefined {
  const trimmed = query.trim();
  if (trimmed.length === 0 || trimmed.length > MAX_QUERY_LENGTH) {
    return undefined;
  }
  const params = new URLSearchParams({ provider: 'you', query: trimmed });
  return SEARCH_ENDPOINT + '?' + params.toString();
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

function nestedResults(parsed: unknown): SearchResultItem[] | undefined {
  if (!isRecord(parsed)) return undefined;
  const resultsField: unknown = parsed['results'];
  if (!isRecord(resultsField)) return undefined;
  const web: unknown = resultsField['web'];
  if (!isUnknownArray(web)) return undefined;
  const items: SearchResultItem[] = [];
  for (const entry of web) {
    if (!isRecord(entry)) continue;
    const rawUrl: unknown = entry['url'];
    if (typeof rawUrl !== 'string') continue;
    const rawTitle: unknown = entry['title'];
    const rawSnippets: unknown = entry['snippets'];
    const snippet = isUnknownArray(rawSnippets)
      ? rawSnippets.flatMap((part) =>
        typeof part === 'string' ? [part] : []).join(' ')
      : '';
    const item = makeItem(
      rawUrl,
      typeof rawTitle === 'string' ? rawTitle : undefined,
      snippet,
    );
    if (item !== undefined) items.push(item);
  }
  return items;
}

interface JsonStringToken {
  readonly value: string;
  readonly end: number;
}

function readJsonString(
  text: string,
  quoteStart: number,
): JsonStringToken | undefined {
  let index = quoteStart + 1;
  while (index < text.length) {
    const char = text[index];
    if (char === '\\') {
      index += 2;
      continue;
    }
    if (char === '"') {
      const parsed = parseJsonSafe(text.slice(quoteStart, index + 1));
      return typeof parsed === 'string'
        ? { value: parsed, end: index + 1 }
        : undefined;
    }
    index += 1;
  }
  return undefined;
}

interface KeyMatch {
  readonly keyAt: number;
  readonly valueAt: number;
}

function findKeyMatch(
  text: string,
  key: string,
  from: number,
  requireString: boolean,
): KeyMatch | undefined {
  const needle = '"' + key + '"';
  let index = text.indexOf(needle, from);
  while (index !== -1) {
    let cursor = index + needle.length;
    while (text[cursor] === ' ' || text[cursor] === '\t') cursor += 1;
    if (text[cursor] !== ':') {
      index = text.indexOf(needle, cursor);
      continue;
    }
    cursor += 1;
    while (text[cursor] === ' ' || text[cursor] === '\t'
      || text[cursor] === '\n') {
      cursor += 1;
    }
    if (!requireString || text[cursor] === '"') {
      return { keyAt: index, valueAt: cursor };
    }
    index = text.indexOf(needle, cursor);
  }
  return undefined;
}

function salvageSnippets(segment: string): string {
  const match = findKeyMatch(segment, 'snippets', 0, false);
  if (match === undefined || segment[match.valueAt] !== '[') return '';
  let cursor = match.valueAt + 1;
  const parts: string[] = [];
  for (;;) {
    while (cursor < segment.length
      && ' \t\n,'.includes(segment[cursor] ?? '')) {
      cursor += 1;
    }
    if (segment[cursor] !== '"') break;
    const token = readJsonString(segment, cursor);
    if (token === undefined) break;
    parts.push(token.value);
    cursor = token.end;
  }
  return parts.join(' ');
}

function salvageJsonResults(text: string): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  let from = 0;
  for (;;) {
    const urlMatch = findKeyMatch(text, 'url', from, true);
    if (urlMatch === undefined) break;
    const urlToken = readJsonString(text, urlMatch.valueAt);
    if (urlToken === undefined) break;
    const nextMatch = findKeyMatch(text, 'url', urlToken.end, true);
    const segment = text.slice(
      urlToken.end,
      nextMatch?.keyAt ?? text.length,
    );
    const titleMatch = findKeyMatch(segment, 'title', 0, true);
    const titleToken = titleMatch === undefined
      ? undefined
      : readJsonString(segment, titleMatch.valueAt);
    const item = makeItem(
      urlToken.value,
      titleToken?.value,
      salvageSnippets(segment),
    );
    if (item !== undefined) items.push(item);
    if (nextMatch === undefined || items.length >= MAX_RESULTS) break;
    from = nextMatch.keyAt;
  }
  return items;
}

function textResults(content: string): SearchResultItem[] {
  const items: SearchResultItem[] = [];
  let pendingTitle: string | undefined;
  let currentUrl: string | undefined;
  let currentTitle: string | undefined;
  const snippetParts: string[] = [];
  const flush = (): void => {
    if (currentUrl !== undefined) {
      const item = makeItem(currentUrl, currentTitle, snippetParts.join(' '));
      if (item !== undefined) items.push(item);
    }
    currentUrl = undefined;
    currentTitle = undefined;
    snippetParts.length = 0;
  };
  const lines = content.split('\n')
    .map((rawLine) => rawLine.trim())
    .filter((line) => line !== '');
  const urlLines = lines.map((line) =>
    !/\s/.test(line) ? safeHttpUrl(line) : undefined);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const urlOnly = urlLines[index];
    if (urlOnly !== undefined) {
      flush();
      currentUrl = urlOnly;
      currentTitle = pendingTitle;
      pendingTitle = undefined;
      continue;
    }
    if (urlLines[index + 1] !== undefined) {
      flush();
      pendingTitle = line;
      continue;
    }
    if (currentUrl !== undefined) {
      snippetParts.push(line);
      continue;
    }
    const token = line.split(/\s+/).find((part) =>
      safeHttpUrl(part) !== undefined);
    if (token !== undefined) {
      const item = makeItem(token, pendingTitle, line.replace(token, ''));
      if (item !== undefined) items.push(item);
      pendingTitle = undefined;
      continue;
    }
    pendingTitle = line;
  }
  flush();
  return items;
}

export function parseSearchContent(
  content: string,
): readonly SearchResultItem[] {
  const trimmed = content.trim();
  if (trimmed === '') return [];
  if (trimmed.startsWith('{')) {
    const parsed = parseJsonSafe(trimmed);
    const complete = parsed === undefined
      ? undefined
      : nestedResults(parsed);
    return finalize(complete ?? salvageJsonResults(trimmed));
  }
  return finalize(textResults(content));
}

function failure(kind: FailureKind, message: string): SearchOutcome {
  return { ok: false, kind, message };
}

async function serverErrorMessage(response: Response): Promise<string> {
  try {
    const parsed = parseJsonSafe(await response.text());
    if (isRecord(parsed)) {
      const message: unknown = parsed['error'];
      if (typeof message === 'string' && message.trim() !== '') {
        return message.trim().slice(0, ERROR_MESSAGE_LENGTH);
      }
    }
  } catch {
    // Fall through to the status based message.
  }
  return '';
}

export async function searchWeb(
  query: string,
  options: SearchOptions = {},
): Promise<SearchOutcome> {
  const url = buildSearchUrl(query);
  if (url === undefined) return failure('validation', VALIDATION_MESSAGE);
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const controller = new AbortController();
  const callerSignal: AbortSignal | undefined = options.signal;
  const timeoutState: { timedOut: boolean } = { timedOut: false };
  const onCallerAbort = (): void => {
    controller.abort();
  };
  if (callerSignal !== undefined) {
    if (callerSignal.aborted) controller.abort();
    else callerSignal.addEventListener('abort', onCallerAbort, { once: true });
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
      return failure('timeout', 'Search timed out. Try again.');
    }
    if (callerSignal?.aborted === true) {
      return failure('cancelled', 'Search cancelled.');
    }
    if (error instanceof TypeError) {
      return failure(
        'offline',
        'You are offline. Web search needs a connection; '
          + 'local chat still works offline.',
      );
    }
    return failure('error', 'Search failed. Try again.');
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', onCallerAbort);
  }
  if (!response.ok) {
    if (response.status === 429) {
      return failure(
        'rate-limit',
        'Search rate limit reached. Wait about a minute, then try again.',
      );
    }
    const serverMessage = await serverErrorMessage(response);
    if (response.status === 400) {
      return failure('validation', serverMessage || VALIDATION_MESSAGE);
    }
    return failure(
      'error',
      serverMessage || 'Search failed (HTTP ' + String(response.status)
        + '). Try again.',
    );
  }
  const parsed = parseJsonSafe(await response.text());
  if (!isRecord(parsed)) return failure('error', 'Search failed. Try again.');
  const rawError: unknown = parsed['error'];
  if (typeof rawError === 'string' && rawError.trim() !== '') {
    return failure(
      'error',
      rawError.trim().slice(0, ERROR_MESSAGE_LENGTH),
    );
  }
  const content: unknown = parsed['content'];
  if (typeof content !== 'string') {
    return failure('error', 'Search failed. Try again.');
  }
  const rawLink: unknown = parsed['link'];
  const link = typeof rawLink === 'string'
    ? safeHttpUrl(rawLink) ?? SEARCH_HOME_URL
    : SEARCH_HOME_URL;
  return { ok: true, results: parseSearchContent(content), link };
}
