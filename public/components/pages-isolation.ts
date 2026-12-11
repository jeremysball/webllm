const reloadKey = 'webllm-pages-isolation-reload';
const draftKey = 'webllm-update-draft';

function waitForController(
  workers: ServiceWorkerContainer, scope: URL,
): Promise<boolean> {
  const scriptURL = new URL('sw.js', scope).href;
  return new Promise(resolve => {
    const listener = new AbortController();
    const timer = setTimeout(() => { finish(false); }, 15_000);
    function finish(ready: boolean) {
      listener.abort();
      clearTimeout(timer);
      resolve(ready);
    }
    function check() {
      const controller = workers.controller;
      if (controller?.scriptURL !== scriptURL) return;
      void workers.getRegistration(scope.href).then(registration => {
        if (registration?.scope === scope.href &&
            registration.active === controller &&
            workers.controller === controller) finish(true);
      }, () => { finish(false); });
    }
    workers.addEventListener('controllerchange', check, {
      signal: listener.signal,
    });
    check();
  });
}

async function start(status: HTMLElement) {
  function show(
    state: 'isolated' | 'unsupported' | 'blocked' | 'pending', text: string,
  ) {
    status.dataset.state = state;
    status.textContent = text;
  }
  if (globalThis.crossOriginIsolated &&
      typeof SharedArrayBuffer === 'function') {
    show('isolated', 'Browser isolation is active.');
    return;
  }
  if (!globalThis.isSecureContext || !('serviceWorker' in navigator) ||
      typeof globalThis.crossOriginIsolated !== 'boolean') {
    show('unsupported', 'Browser isolation is unavailable in this context.');
    return;
  }
  const scope = new URL('./', document.baseURI);
  const path = location.pathname;
  const latest = new URL('latest/', scope).pathname;
  const attempt = reloadKey + ':' + path;
  const blocked = 'Browser isolation was not established. ' +
    'See offline setup details or reload manually.';
  try {
    const workers = navigator.serviceWorker;
    if (scope.origin !== location.origin ||
        (path !== scope.pathname && path !== latest) ||
        sessionStorage.getItem(attempt) !== null ||
        !await waitForController(workers, scope) ||
        document.querySelector('#chat-form button[type=submit]:disabled')) {
      show('blocked', blocked);
      return;
    }
    sessionStorage.setItem(attempt, '1');
    const prompt = document.querySelector('#prompt');
    if (prompt instanceof HTMLTextAreaElement && prompt.value) {
      // The app restores this as text only, using its existing update path.
      sessionStorage.setItem(draftKey, prompt.value);
    }
    show('pending', 'Reloading once to check browser isolation…');
    location.reload();
  } catch {
    show('blocked', blocked);
  }
}

const status = document.querySelector('#pages-isolation');
if (status instanceof HTMLElement) void start(status);
export {};
