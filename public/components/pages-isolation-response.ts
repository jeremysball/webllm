interface ShellFetchEvent {
  request: Request;
  respondWith(response: Promise<Response>): void;
}

export function respond(
  event: ShellFetchEvent, path: string, pending: Promise<Response>,
): void {
  const document = (path === '' || path === 'latest/') &&
    event.request.mode === 'navigate';
  if (!document && event.request.destination !== 'worker') {
    event.respondWith(pending);
    return;
  }
  event.respondWith(pending.then(response => {
    if (response.status !== 200 || response.redirected ||
        (response.type !== 'basic' && response.type !== 'default')) {
      return response;
    }
    const opener = 'Cross-Origin-Opener-Policy';
    const embedder = 'Cross-Origin-Embedder-Policy';
    const needsOpener = document && !response.headers.has(opener);
    const needsEmbedder = !response.headers.has(embedder);
    if (!needsOpener && !needsEmbedder) return response;
    const headers = new Headers(response.headers);
    headers.delete('Content-Encoding');
    headers.delete('Content-Length');
    if (needsOpener) headers.set(opener, 'same-origin');
    if (needsEmbedder) headers.set(embedder, 'require-corp');
    return new Response(response.body, {
      status: response.status, statusText: response.statusText, headers,
    });
  }));
}
