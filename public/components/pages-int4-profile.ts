declare const __PAGES_INT4__: boolean;

export const pagesInt4 = typeof __PAGES_INT4__ !== 'undefined' &&
  __PAGES_INT4__;

const checkpointRevision = '6b4f28e81b8a77c8b44465a93a452eea198d4ceb';
export const k2CheckpointDirectory =
  'https://huggingface.co/IFM/K2-Horizon-0.9B/resolve/' +
  checkpointRevision + '/';
export const pagesInt4SourceId = `pages-k2-${checkpointRevision}-convert-v1`;

const verificationHeader = 'X-WebLLM-Verified-INT4';
// Only trusted preparation writes this metadata, after or while verifying the
// complete body. It is not a defense against same-origin cache tampering.

export function pagesInt4Headers(sha256: string, bytes: number): HeadersInit {
  return {[verificationHeader]: `${sha256}:${String(bytes)}`};
}

export async function matchPagesInt4(cache: Cache, key: URL,
  sha256: string, bytes: number): Promise<Response | undefined> {
  const response = await cache.match(key);
  const expected = `${sha256}:${String(bytes)}`;
  if (response?.headers.get(verificationHeader) === expected)
    return response;
}
