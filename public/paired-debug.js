import {validDebugEvent, validRelease} from './debug-events.js';

// One opt-in session. The only inbound value is a release digest.
// The collector can request a check, never a navigation or script.
export function pairedDebug(baseUrl, token, status, send, panel) {
  const release = document.querySelector('meta[name="offline-release"]')?.content;
  const reload = document.querySelector('#reload-app');
  const check = document.querySelector('#check-app-update');
  const controller = new AbortController();
  const {signal} = controller;
  let connected = false;
  let lastContact = 0;
  let requested;
  let retryAt = 0;
  let pending = 0, dropped = 0, scheduled;
  const queue = [];
  function schedule() {
    if (scheduled === undefined && !signal.aborted &&
        (dropped || (pending < 4 && queue.length))) {
      scheduled = setTimeout(flush, 0);
    }
  }
  function flush() {
    scheduled = undefined;
    if (dropped) {
      panel?.dropped(dropped);
      dropped = 0;
    }
    while (!signal.aborted && pending < 4 && queue.length) {
      pending++;
      void deliver(queue.shift()).finally(() => { pending--; schedule(); });
    }
  }
  async function deliver(data) {
    const {code, ms} = data;
    try {
      const response = send ? await send(data) : await fetch(baseUrl.replace(/\/+$/, '') + '/debug', {
        method: 'POST', redirect: 'error', credentials: 'omit',
        signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
        headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
        body: JSON.stringify(data),
      });
      void response.body?.cancel().catch(() => {});
      if (!response.ok) throw new Error();
      if (signal.aborted) return;
      panel?.record(code, ms, 'Received', data);
      if (code === 'connected') {
        status.textContent = 'Paired. Debug receiver acknowledged this build.';
      }
    } catch {
      if (signal.aborted) return;
      panel?.record(code, ms, 'Failed', data);
      status.textContent = 'Debug delivery failed.';
    }
  }
  function log(code, start, detail) {
    if (signal.aborted || !validRelease(release)) return;
    const ms = start === undefined ? 0 : Math.round(performance.now() - start);
    const data = {...detail, release, code, ms};
    if (!validDebugEvent(data)) return;
    if (!connected || pending + queue.length >= 32) {
      dropped++;
      schedule();
      return;
    }
    queue.push(data);
    schedule();
  }
  const observer = new MutationObserver(() => {
    if (!reload.hidden) log('update-ready');
  });
  return {
    log,
    contact(id) {
      if (signal.aborted || !release) return;
      if (connected && Date.now() - lastContact > 5500) log('connected');
      lastContact = Date.now();
      panel?.contact(id);
      if (!connected) {
        connected = true;
        log('connected');
        if (!send) {
          window.addEventListener('error', () => log('page-error'), {signal});
          window.addEventListener('unhandledrejection', () => log('rejection'), {signal});
        }
        observer.observe(reload, {attributes:true, attributeFilter:['hidden']});
      }
      if (!id || !/^[a-f0-9]{64}$/.test(id) || id === release ||
          !reload.hidden || (id === requested && Date.now() < retryAt)) return;
      requested = id;
      retryAt = Date.now() + 30000;
      log('update-check');
      check.click();
    },
    stop() {
      controller.abort();
      clearTimeout(scheduled);
      queue.length = 0;
      observer.disconnect();
    },
  };
}
