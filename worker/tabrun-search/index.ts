const ALLOWED_ORIGIN = 'https://jeremysball.github.io';
const SEARCH_PATH = '/api/search';
const MAX_QUERY_LENGTH = 400;
const MAX_CONTENT_LENGTH = 6000;
const ERROR_TEXT_LENGTH = 300;
const UPSTREAM_TIMEOUT_MS = 10_000;
const VALIDATION_ERROR =
  'Choose a provider and enter a query of up to 400 characters.';

export interface RateLimiter {
  limit(options: { readonly key: string }):
    Promise<{ readonly success: boolean }>;
}

export interface SearchEnv {
  readonly RATE_LIMITER: RateLimiter;
}

type JsonBody = Readonly<Record<string, string>>;
type Message = Readonly<Record<string, unknown>>;

const parseJson: (text: string) => unknown = JSON.parse;

function isRecord(value: unknown): value is Message {
  return typeof value === 'object' && value !== null;
}

function isUnknownArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function recordField(
  value: Message,
  field: string,
): Message | undefined {
  const nested: unknown = value[field];
  return isRecord(nested) ? nested : undefined;
}

function textEntries(value: unknown): string[] {
  if (!isUnknownArray(value)) return [];
  const texts: string[] = [];
  for (const entry of value) {
    if (isRecord(entry) && typeof entry['text'] === 'string') {
      texts.push(entry['text']);
    }
  }
  return texts;
}

function parseMessage(line: string): Message | undefined {
  const parsed = parseJson(line);
  return isRecord(parsed) ? parsed : undefined;
}

function corsHeaders(origin: string | null): Record<string, string> {
  const headers: Record<string, string> = { vary: 'Origin' };
  if (origin === ALLOWED_ORIGIN) {
    headers['access-control-allow-origin'] = ALLOWED_ORIGIN;
  }
  return headers;
}

function jsonResponse(
  body: JsonBody,
  status: number,
  origin: string | null,
  extra: Readonly<Record<string, string>> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      'content-type': 'application/json',
      'cache-control': 'no-store',
      ...corsHeaders(origin),
      ...extra,
    },
  });
}

function structuredText(value: unknown): string {
  if (!isRecord(value)) return '';
  const results = recordField(value, 'results');
  const web: unknown = results?.['web'];
  if (!isUnknownArray(web)) return '';
  const blocks: string[] = [];
  let total = 0;
  for (const entry of web) {
    if (!isRecord(entry)) continue;
    const url: unknown = entry['url'];
    if (typeof url !== 'string' || url === '') continue;
    const rawTitle: unknown = entry['title'];
    const title = typeof rawTitle === 'string' && rawTitle.trim() !== ''
      ? rawTitle.trim()
      : url;
    const rawSnippets: unknown = entry['snippets'];
    const snippet = isUnknownArray(rawSnippets)
      ? rawSnippets
        .flatMap((part) => (typeof part === 'string' ? [part] : []))
        .join(' ')
      : '';
    const lines = [title, url];
    if (snippet.trim() !== '') lines.push(snippet.trim());
    const block = lines.join('\n');
    const nextTotal = blocks.length === 0
      ? block.length
      : total + 2 + block.length;
    if (nextTotal > MAX_CONTENT_LENGTH) {
      if (blocks.length === 0) {
        blocks.push(block.slice(0, MAX_CONTENT_LENGTH));
      }
      break;
    }
    blocks.push(block);
    total = nextTotal;
  }
  return blocks.join('\n\n');
}

async function youSearch(
  query: string,
  signal: AbortSignal,
): Promise<{ readonly content: string }> {
  const response = await fetch('https://api.you.com/mcp/free', {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
    },
    body: JSON.stringify({
      jsonrpc: '2.0',
      id: 1,
      method: 'tools/call',
      params: {
        name: 'you-search',
        arguments: {
          query,
          count: 4,
          extraction: 'none',
          knowledge: { mode: 'off' },
        },
      },
    }),
  });
  if (!response.ok) {
    throw new Error('You.com returned HTTP ' + String(response.status));
  }
  const raw = await response.text();
  const lines = raw.startsWith('{')
    ? [raw]
    : raw
      .split('\n')
      .filter((line) => line.startsWith('data: '))
      .map((line) => line.slice(6));
  const item = lines
    .map(parseMessage)
    .find((message) => message?.['id'] === 1);
  const result = item === undefined ? undefined : recordField(item, 'result');
  const content = textEntries(result?.['content']).join('\n');
  const failed = item === undefined
    || item['error'] !== undefined
    || result?.['isError'] === true
    || /^Error:/i.test(content);
  if (failed) {
    throw new Error(
      content.slice(0, ERROR_TEXT_LENGTH) || 'You.com did not return results.',
    );
  }
  const fallback = result === undefined
    ? ''
    : structuredText(result['structuredContent']);
  return { content: (content || fallback).slice(0, MAX_CONTENT_LENGTH) };
}

async function searchYou(query: string): Promise<JsonBody> {
  const link = 'https://you.com/search?q=' + encodeURIComponent(query);
  try {
    const result = await youSearch(
      query,
      AbortSignal.timeout(UPSTREAM_TIMEOUT_MS),
    );
    return { content: result.content, link };
  } catch (error) {
    const message = error instanceof Error
      ? error.message
      : 'You.com did not return results.';
    return { error: message, link };
  }
}

function preflight(origin: string | null): Response {
  if (origin !== ALLOWED_ORIGIN) {
    return jsonResponse({ error: 'Origin not allowed.' }, 403, origin);
  }
  return new Response(null, {
    status: 204,
    headers: {
      'cache-control': 'no-store',
      ...corsHeaders(origin),
      'access-control-allow-methods': 'GET, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-max-age': '86400',
    },
  });
}

async function handleRequest(
  request: Request,
  env: SearchEnv,
): Promise<Response> {
  const origin = request.headers.get('Origin');
  const url = new URL(request.url);
  if (url.pathname !== SEARCH_PATH) {
    return jsonResponse({ error: 'Not found.' }, 404, origin);
  }
  if (request.method === 'OPTIONS') return preflight(origin);
  if (request.method !== 'GET') {
    return jsonResponse(
      { error: 'Method not allowed.' },
      405,
      origin,
      { allow: 'GET, OPTIONS' },
    );
  }
  let allowed: boolean;
  try {
    const key = request.headers.get('cf-connecting-ip') ?? 'unknown';
    allowed = (await env.RATE_LIMITER.limit({ key })).success;
  } catch {
    return jsonResponse({ error: 'Search unavailable.' }, 503, origin);
  }
  if (!allowed) {
    return jsonResponse(
      { error: 'Rate limit exceeded. Try again shortly.' },
      429,
      origin,
      { 'retry-after': '60' },
    );
  }
  const provider = url.searchParams.get('provider');
  const query = url.searchParams.get('query')?.trim() ?? '';
  if (provider !== 'you' || query.length === 0
    || query.length > MAX_QUERY_LENGTH) {
    return jsonResponse({ error: VALIDATION_ERROR }, 400, origin);
  }
  return jsonResponse(await searchYou(query), 200, origin);
}

export default { fetch: handleRequest };
