import {privateIPv4, lanKey, open, seal} from './lan-wire.js';
import {pairedDebug} from './paired-debug.js';
import {deviceFacts, validRelease} from './debug-events.js';
import {appConsoleEvent} from './components/app-console.ts';

async function readReply(response) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let size = 0, text = '';
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) return text;
      size += value.byteLength;
      if (size > 1024) throw new Error('Oversized LAN reply');
      text += decoder.decode(value, {stream: true});
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

// No benchmark jobs, raw logs, release URLs or executable payloads.
export async function lanDebug(address, secret, status, panel, shareRuntime) {
  const url = new URL(address);
  if (!privateIPv4(url.hostname) || address !== url.origin ||
      url.protocol !== 'http:' || url.port !== '8798' || !window.isSecureContext) {
    throw new Error('Use the LAN receiver address on port 8798 from a secure app.');
  }
  const key = await lanKey(secret);
  const controller = new AbortController();
  const {signal} = controller;
  async function exchange(event) {
    const body = await seal(key,'tabrun-request',{time:Date.now(),event});
    const response = await fetch(address + '/v1/link', {
      method:'POST', body, credentials:'omit', redirect:'error',
      referrerPolicy:'no-referrer', cache:'no-store',
      signal:AbortSignal.any([signal, AbortSignal.timeout(5000)]),
    });
    if (!response.ok) throw new Error('LAN receiver refused pairing.');
    const reply = await open(key,'tabrun-reply:' + body.slice(0,24),await readReply(response));
    if (!reply || Object.keys(reply).length !== 1 ||
        (reply.release !== null && !validRelease(reply.release))) {
      throw new Error('Invalid LAN reply');
    }
    return reply;
  }
  const link = pairedDebug(null,null,status,async event=>{
    await exchange(event);
    return {ok:true};
  },panel);
  let timer, sharing = false;
  async function poll() {
    if (signal.aborted) return;
    if (!document.hidden) {
      try {
        const {release} = await exchange(null);
        if (signal.aborted) return;
        link.contact(release);
        if (shareRuntime && !sharing) {
          sharing = true;
          link.log('device', undefined, deviceFacts(navigator));
          window.addEventListener('error', () => link.log('page-error'), {signal});
          window.addEventListener('unhandledrejection', () => link.log('rejection'), {signal});
          document.addEventListener(appConsoleEvent, event => {
            link.log('app-console', undefined, {warning: event.detail});
          }, {signal});
        }
      } catch {
        if (signal.aborted) return;
        panel?.unavailable();
        status.textContent =
          'LAN pairing failed. Check network permission, key and receiver.';
      }
    }
    if (!signal.aborted) timer = setTimeout(poll,3000);
  }
  return {
    log:link.log, report:shareRuntime ? link.log : undefined, start:poll,
    stop() { clearTimeout(timer); controller.abort(); link.stop(); },
  };
}
