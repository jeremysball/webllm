import {privateIPv4, lanKey, open, seal} from './lan-wire.js';
import {pairedDebug} from './paired-debug.js';

// No benchmark jobs, raw logs, release URLs or executable payloads.
export async function lanDebug(address, secret, status, panel) {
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
    return open(key,'tabrun-reply:' + body.slice(0,24),await response.text());
  }
  const link = pairedDebug(null,null,status,async event=>{
    await exchange(event);
    return {ok:true};
  },panel);
  let timer;
  async function poll() {
    if (signal.aborted) return;
    if (!document.hidden) {
      try {
        const {release} = await exchange(null);
        if (!signal.aborted) link.contact(release);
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
    log:link.log, start:poll,
    stop() { clearTimeout(timer); controller.abort(); link.stop(); },
  };
}
