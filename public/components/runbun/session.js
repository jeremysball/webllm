import { serveLocalModel } from './model.js';

/**
 * @typedef {{
 *  entry:string, files?:Map<string, Uint8Array|string>, dirs?:string[],
 *  args?:string[], cwd?:string, env?:Record<string,string>, cols?:number,
 *  rows?:number, allowProjectScripts?:boolean
 * }} StartOptions
 * @typedef {{
 *  frameUrl?:string|URL, onOutput?:(fd:1|2, bytes:Uint8Array)=>void,
 *  onRawMode?:(on:boolean)=>void, onInputReady?:(on:boolean)=>void,
 *  onExit?:(code:number)=>void, fetchModel?:(request:Request)=>Promise<Response>,
 *  onFileChange?:(path:string, data:Uint8Array|string|null)=>void
 * }} ConnectOptions
 */

/** @param {ConnectOptions} options */
export async function connectRunBun(options = {}) {
  const url = new URL(options.frameUrl ?? new URL('../../runbun/', import.meta.url),
    document.baseURI);
  if (url.origin !== location.origin) {
    throw Error('Run Bun frame must be hosted on this app origin');
  }
  const frame = document.createElement('iframe');
  frame.title = 'Run Bun runtime';
  frame.hidden = true;
  const { port1, port2 } = new MessageChannel();
  const ready = Promise.withResolvers();
  const pending = new Map();
  let id = 0;
  let closed = false;
  let active = false;
  let model = new AbortController();
  port1.onmessage = ({ data }) => {
    const { type, value } = data;
    if (type === 'ready') ready.resolve();
    else if (type === 'failure') ready.reject(Error(value));
    else if (type === 'output') options.onOutput?.(value.fd, value.bytes);
    else if (type === 'raw') options.onRawMode?.(value);
    else if (type === 'input') options.onInputReady?.(value);
    else if (type === 'file') options.onFileChange?.(value.path, value.data);
    else if (type === 'exit') {
      model.abort();
      active = false;
      options.onExit?.(value);
    } else if (type === 'model') {
      void serveLocalModel(data.request, data.reply, options.fetchModel,
        model.signal);
    } else if (type === 'reply') {
      const promise = pending.get(value.id);
      pending.delete(value.id);
      if (value.error) promise?.reject(Error(value.error));
      else promise?.resolve(value.result);
    }
  };
  const timeout = setTimeout(() => {
    ready.reject(Error(`Run Bun frame did not start: ${url.pathname}`));
  }, 15_000);
  frame.onload = () => {
    frame.onload = null;
    frame.contentWindow?.postMessage({ type: 'web-llm-runbun' }, url.origin,
      [port2]);
  };
  frame.src = url.href;
  document.body.append(frame);
  try {
    await ready.promise;
  } catch (error) {
    port1.close();
    frame.remove();
    throw error;
  } finally {
    clearTimeout(timeout);
  }

  /** @param {string} type @param {unknown} [value] */
  function call(type, value) {
    if (closed) return Promise.reject(Error('Run Bun session is closed'));
    const callId = ++id;
    const promise = Promise.withResolvers();
    pending.set(callId, promise);
    try {
      port1.postMessage({ type, id: callId, value });
    } catch (error) {
      pending.delete(callId);
      promise.reject(error);
    }
    return promise.promise;
  }
  async function stop() {
    model.abort();
    await call('stop');
    active = false;
  }
  return {
    /** @param {StartOptions} options @returns {Promise<{exitCode:number|null}>} */
    async start(options) {
      if (active) throw Error('Run Bun session is already running');
      active = true;
      model = new AbortController();
      try {
        return await call('start', options);
      } catch (error) {
        active = false;
        model.abort();
        throw error;
      }
    },
    /** @param {{files:Map<string,Uint8Array|string>, dirs?:string[], allowRegistryConfig?:boolean}} options */
    install(options) { return call('install', options); },
    /** @param {Uint8Array|null} bytes */
    stdin(bytes) { port1.postMessage({ type: 'stdin', value: bytes }); },
    /** @param {number} cols @param {number} rows */
    resize(cols, rows) {
      port1.postMessage({ type: 'resize', value: { cols, rows } });
    },
    stop,
    async close() {
      if (closed) return;
      try {
        await stop();
      } finally {
        closed = true;
        port1.close();
        frame.remove();
      }
    },
  };
}
