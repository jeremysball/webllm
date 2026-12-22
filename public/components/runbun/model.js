const host = 'webllm-model.invalid';
export const modelOrigin = `https://${host}`;

/** @param {Request} request @param {(message: object, transfer: Transferable[]) => void} post */
export async function fetchLocalModel(request, post) {
  if (new URL(request.url).origin !== modelOrigin) {
    throw new TypeError('Invalid local model origin');
  }
  request.signal.throwIfAborted();
  const body = request.body ? await request.arrayBuffer() : null;
  request.signal.throwIfAborted();
  const { port1, port2 } = new MessageChannel();
  const { promise, resolve, reject } = Promise.withResolvers();
  const cancel = () => {
    port1.postMessage('cancel');
    port1.close();
    reject(request.signal.reason);
  };
  request.signal.addEventListener('abort', cancel, { once: true });
  port1.onmessage = ({ data }) => {
    const { error, status, statusText, headers, body: stream } = data;
    port1.close();
    // After headers, abort is relayed by the wrapper around the body reader.
    request.signal.removeEventListener('abort', cancel);
    if (error) {
      reject(new TypeError(error));
      return;
    }
    try {
      resolve(new Response(stream ? cancellable(stream, request.signal) : null,
        { status, statusText, headers }));
    } catch (error) {
      reject(error);
    }
  };
  post({ type: 'omp-fetch', request: {
    url: request.url, method: request.method, headers: [...request.headers], body,
  }, reply: port2 }, body ? [port2, body] : [port2]);
  return promise;
}

/** @param {ReadableStream<Uint8Array>} stream @param {AbortSignal} signal */
function cancellable(stream, signal) {
  const reader = stream.getReader();
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  return new ReadableStream({
    async pull(controller) {
      try {
        signal.throwIfAborted();
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) {
          signal.removeEventListener('abort', cancel);
          controller.close();
        } else controller.enqueue(value);
      } catch (error) {
        signal.removeEventListener('abort', cancel);
        controller.error(error);
      }
    },
    cancel(reason) {
      signal.removeEventListener('abort', cancel);
      return reader.cancel(reason);
    },
  });
}

/**
 * @param {{url:string,method:string,headers:HeadersInit,body:ArrayBuffer|null}} input
 * @param {MessagePort} port
 * @param {((request: Request) => Promise<Response>) | undefined} handle
 * @param {AbortSignal} signal
 */
export async function serveLocalModel(input, port, handle, signal) {
  const controller = new AbortController();
  port.onmessage = () => controller.abort();
  const requestSignal = AbortSignal.any([signal, controller.signal]);
  try {
    if (!handle) throw Error('No local Run Bun model provider is connected');
    if (new URL(input.url).origin !== modelOrigin) throw Error('Invalid local model origin');
    const response = await handle(new Request(input.url, {
      method: input.method, headers: input.headers, body: input.body,
      signal: requestSignal,
    }));
    const body = response.body;
    port.postMessage({ status: response.status, statusText: response.statusText,
      headers: [...response.headers], body }, body ? [body] : []);
  } catch (error) {
    port.postMessage({ error: String(error) });
  } finally {
    port.close();
  }
}
