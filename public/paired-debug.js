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
  let pending = 0;
  function log(code, start) {
    if (!connected || signal.aborted || pending >= 8) return;
    const ms = start === undefined ? 0 : Math.round(performance.now() - start);
    pending++;
    const data = {release, code, ms};
    const delivery = send ? send(data) : fetch(baseUrl.replace(/\/+$/, '') + '/debug', {
      method: 'POST', redirect: 'error', credentials: 'omit',
      signal: AbortSignal.any([signal, AbortSignal.timeout(5000)]),
      headers: {authorization: 'Bearer ' + token, 'content-type': 'application/json'},
      body: JSON.stringify(data),
    });
    void delivery.then(response => {
      if (!response.ok) throw new Error();
      if (signal.aborted) return;
      panel?.record(code,ms,'Received');
      if (code === 'connected' && !signal.aborted) {
        status.textContent = 'Paired. Debug receiver acknowledged this build.';
      }
    }).catch(() => {
      if (signal.aborted) return;
      panel?.record(code,ms,'Failed');
      status.textContent = 'Debug delivery failed.';
    }).finally(() => { pending--; });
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
        window.addEventListener('error', () => log('page-error'), {signal});
        window.addEventListener('unhandledrejection', () => log('rejection'), {signal});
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
      observer.disconnect();
    },
  };
}
