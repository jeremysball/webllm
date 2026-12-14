import {noteAppConsole} from './components/app-console.ts';
import {
  MAX_SILENT_RETRIES, silentRetryDelayMs,
} from './offline-retry.js';

interface InstallPromptEvent extends Event {
  prompt(): Promise<void>;
}

type TimerHandle = ReturnType<typeof setTimeout>;

// Injected by build.mjs from WEBLLM_PAGES_BASE (default /wllama/). The
// typeof guard keeps builds without the define (test helpers) on the
// local default, matching __OMP_CAPABILITIES__ in app.js.
declare const __APP_BASE__: string | undefined;
const appBase = typeof __APP_BASE__ === 'undefined' ? '/wllama/' : __APP_BASE__;
const appBaseNoSlash = appBase === '/' ? '' : appBase.slice(0, -1);

function query(selector: string): HTMLElement {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`Missing element: ${selector}`);
  return element;
}

function isInstallPrompt(event: Event): event is InstallPromptEvent {
  const candidate: unknown = event;
  return typeof candidate === 'object' && candidate !== null &&
    'prompt' in candidate && typeof candidate.prompt === 'function';
}

const installButton = query('#install-app');
const help = query('#install-help');
const shortcut = query('#save-shortcut');
let installPrompt: InstallPromptEvent | undefined;

if (location.pathname === appBaseNoSlash) {
  location.replace(appBase + location.search + location.hash);
}

installButton.hidden = window.matchMedia(
  '(display-mode: standalone)').matches;

window.addEventListener('beforeinstallprompt', (event: Event) => {
  if (isInstallPrompt(event)) installPrompt = event;
});

installButton.addEventListener('click', () => {
  void (async (): Promise<void> => {
  help.hidden = !help.hidden;
  installButton.setAttribute('aria-expanded', String(!help.hidden));
  if (help.hidden) return;
  const prompt = installPrompt;
  installPrompt = undefined;
  if (prompt) {
    try {
      await prompt.prompt();
    } catch (error) {
      console.warn('Browser install prompt failed:', error);
      noteAppConsole('install-prompt');
    }
  }
  })();
});

shortcut.addEventListener('click', () => {
  const url = new URL('./', document.baseURI);
  const file = new Blob(
    ['[InternetShortcut]\r\nURL=' + url.href + '\r\n'],
    { type: 'text/plain' });
  const download = document.createElement('a');
  download.href = URL.createObjectURL(file);
  download.download = 'K2 Horizon.url';
  download.click();
  setTimeout(() => {
    URL.revokeObjectURL(download.href);
  }, 1000);
});

window.addEventListener('appinstalled', () => {
  installPrompt = undefined;
  installButton.hidden = true;
  help.hidden = true;
});

const offlineStatus = document.querySelector<HTMLElement>(
  '#offline-status');
const offlineReady = query('#offline-ready');
const offlineDetail = query('#offline-detail');
const offlineDetailToggle = query('#offline-detail-toggle');
const updateStatus = document.querySelector<HTMLElement>(
  '#update-status');
const pageRelease = document.querySelector<HTMLMetaElement>(
  'meta[name="offline-release"]')?.content;
const appNotices = query('#app-notices');
const statusPanel = query('#app-status .app-controls');

type ProgressData = { loaded: number; total: number };
type ShellProgress = ProgressData & { type: 'shell-progress' };
type ShellError = { type: 'shell-error'; error: string };

function isProgressData(data: unknown): data is ProgressData {
  return typeof data === 'object' && data !== null &&
    'loaded' in data && typeof data.loaded === 'number' &&
    'total' in data && typeof data.total === 'number';
}

function isShellProgress(data: unknown): data is ShellProgress {
  return isProgressData(data) && 'type' in data &&
    data.type === 'shell-progress';
}

function isShellError(data: unknown): data is ShellError {
  return typeof data === 'object' && data !== null &&
    'type' in data && data.type === 'shell-error' &&
    'error' in data && typeof data.error === 'string';
}

function isErrorData(data: unknown): data is { error: string } {
  return typeof data === 'object' && data !== null &&
    'error' in data && typeof data.error === 'string';
}

function hasRelease(
  data: unknown, release: string | undefined,
): boolean {
  return typeof data === 'object' && data !== null &&
    'release' in data && data.release === release;
}

function deadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: TimerHandle | undefined;
  return Promise.race([
    work,
    new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => {
        reject(new Error('Offline preparation timed out.'));
      }, ms);
    }),
  ]).finally(() => {
    clearTimeout(timer);
  });
}

function askWorker(
  worker: ServiceWorker, type: string,
  onProgress?: (data: ProgressData) => void,
): Promise<unknown> {
  const channel = new MessageChannel();
  let timer: TimerHandle | undefined;
  return new Promise<unknown>((resolve, reject) => {
    function arm(): void {
      clearTimeout(timer);
      timer = setTimeout(() => {
        reject(new Error('the offline worker stopped responding'));
      }, 45_000);
    }
    channel.port1.onmessage = (message: MessageEvent<unknown>) => {
      const data: unknown = message.data;
      if (isProgressData(data)) {
        arm();
        onProgress?.(data);
      } else if (isErrorData(data)) {
        reject(new Error(data.error));
      } else {
        resolve(data);
      }
    };
    arm();
    worker.postMessage(type, [channel.port2]);
  }).finally(() => {
    clearTimeout(timer);
    channel.port1.close();
  });
}

const retryLink = query('#offline-retry');
if (location.pathname !== appBaseNoSlash && offlineStatus) {
  const status = offlineStatus;
  status.dataset.started = 'true';
  if (!pageRelease || !('serviceWorker' in navigator)) {
    status.dataset.state = 'error';
    status.textContent =
      'Offline use is unavailable in this browser.';
  } else {
    const workers = navigator.serviceWorker;
    const scope = new URL('./', document.baseURI).href;
    const workerURL = new URL('sw.js', scope).href;
    let checking = false;
    let settled = false;
    let failed = false;
    let silentAttempts = 0;
    let reportProgress = true;
    let retry: TimerHandle | undefined;
    let lastUpdate = -Infinity;
    let updating = false;
    let updateReady = false;
    const updateActions = query('#update-actions');
    const updateNoticeActions = query(
      '#update-notice-actions');
    const updateButton = document.querySelector<HTMLButtonElement>(
      '#check-app-update');
    const reloadButton = query('#reload-app');
    const latestLink = document.querySelector<HTMLAnchorElement>(
      '#open-latest');
    updateActions.hidden = false;
    // Zero movement (brief §7): status DOM is written only when the
    // value actually changes, and the offline status element is never
    // moved between parents. Unchanged status = zero mutations.
    function setStatusText(text: string): void {
      if (status.textContent !== text) status.textContent = text;
    }
    function show(element: HTMLElement): void {
      if (element.hidden) element.hidden = false;
    }
    function hide(element: HTMLElement): void {
      if (!element.hidden) element.hidden = true;
    }
    function updateMessage(text: string, escape = false): void {
      if (!updateStatus) return;
      const destination = escape || updateReady ? appNotices : statusPanel;
      const linkHidden = !escape && !updateReady;
      if (updateStatus.parentElement === destination &&
        updateStatus.textContent === text && !updateStatus.hidden &&
        (!latestLink || latestLink.hidden === linkHidden) &&
        updateNoticeActions.hidden === linkHidden) {
        return;
      }
      if (updateStatus.parentElement !== destination) {
        destination.insertBefore(updateStatus, destination === appNotices ?
          updateNoticeActions : destination.firstChild);
      }
      if (updateStatus.textContent !== text) updateStatus.textContent = text;
      updateStatus.hidden = false;
      if (latestLink) latestLink.hidden = linkHidden;
      updateNoticeActions.hidden = linkHidden;
    }
    async function controllerVersion(): Promise<string | undefined> {
      const current = workers.controller;
      if (current?.scriptURL !== workerURL) return undefined;
      const version = await askWorker(current, 'offline-release');
      const text = typeof version === 'string' ? version : undefined;
      if (text !== pageRelease &&
        location.pathname.endsWith('/latest')) {
        updateMessage('Latest app is open here. The installed app ' +
          'will use it once its update finishes.');
      } else if (text !== pageRelease) {
        updateReady = true;
        reloadButton.hidden = false;
        updateMessage('Update ready. Reload when you are done ' +
          'with this tab.', true);
      }
      return text;
    }
    updateButton?.addEventListener('click', () => {
      if (updateReady) {
        updateMessage('Update ready. Reload when you are done ' +
          'with this tab.', true);
      } else {
        void checkForUpdate(true);
      }
    });
    reloadButton.addEventListener('click', () => {
      if (document.querySelector<HTMLButtonElement>(
        '#chat-form button[type=submit]')?.disabled) {
        updateMessage('Finish or stop this run before reloading.', true);
        return;
      }
      const draft = document.querySelector<HTMLTextAreaElement>(
        '#prompt')?.value;
      if (draft) {
        try {
          sessionStorage.setItem('webllm-update-draft', draft);
        } catch {
          updateMessage('Copy your draft before reloading.', true);
          return;
        }
      }
      location.reload();
    });
    const mib = (bytes: number): string => (bytes / 1024 ** 2).toFixed(1);
    function progress(label: string, data: ProgressData): void {
      if (!reportProgress) return;
      setStatusText(label + ' \u00b7 ' + mib(data.loaded) +
        ' / ' + mib(data.total) + ' MiB');
    }
    // A first navigation or a hard refresh can be in scope without a
    // controller. Confirm the activated registration directly then.
    function waitForActivation(
      registration: ServiceWorkerRegistration | undefined,
    ): Promise<ServiceWorker> {
      const worker = registration?.active ?? registration?.installing ??
        registration?.waiting;
      if (!worker) {
        throw new Error('the browser could not install the offline worker');
      }
      let timer: TimerHandle | undefined;
      let stateChange: (() => void) | undefined;
      let onMessage: ((event: MessageEvent<unknown>) => void) | undefined;
      return new Promise<ServiceWorker>((resolve, reject) => {
        function arm(): void {
          clearTimeout(timer);
          timer = setTimeout(() => {
            reject(new Error('the offline installer stopped responding'));
          }, 45_000);
        }
        stateChange = (): void => {
          if (worker.state === 'activated') resolve(worker);
          else if (worker.state === 'redundant') {
            reject(new Error('the offline installation was interrupted'));
          }
        };
        onMessage = (event: MessageEvent<unknown>): void => {
          const data: unknown = event.data;
          if (event.source !== worker ||
            !hasRelease(data, pageRelease)) {
            return;
          }
          if (isShellError(data)) {
            reject(new Error(data.error));
          } else if (isShellProgress(data)) {
            arm();
            progress('Saving app', data);
          }
        };
        workers.addEventListener('message', onMessage);
        worker.addEventListener('statechange', stateChange);
        arm();
        stateChange();
      }).finally(() => {
        clearTimeout(timer);
        if (onMessage) workers.removeEventListener('message', onMessage);
        if (stateChange) {
          worker.removeEventListener('statechange', stateChange);
        }
      });
    }
    // One stable failure notice: established once, in place, with
    // Retry + Details controls. Automatic recovery after that is
    // silent (no DOM writes at all while an attempt runs, none on a
    // repeated failure) and bounded; only a real transition to ready
    // changes the notice, exactly once. Details stay hidden until the
    // user asks for them, and are never auto-hidden again.
    function scheduleSilentRetry(): void {
      clearTimeout(retry);
      if (silentAttempts >= MAX_SILENT_RETRIES) return;
      const delay = silentRetryDelayMs(silentAttempts);
      if (delay === null) return;
      retry = setTimeout(() => {
        void check();
      }, delay);
    }
    function enterFailedState(detail: string, shellSaved: boolean): void {
      if (status.dataset.state !== 'error') status.dataset.state = 'error';
      setStatusText(shellSaved ?
        'App saved. Offline files incomplete.' : 'Offline setup paused.');
      const text = 'Offline setup details: ' + detail;
      if (offlineDetail.textContent !== text) offlineDetail.textContent = text;
      show(retryLink);
      show(offlineDetailToggle);
      if (!failed) {
        failed = true;
        silentAttempts = 0;
      }
      scheduleSilentRetry();
    }
    function enterReadyState(): void {
      settled = true;
      failed = false;
      clearTimeout(retry);
      offlineReady.hidden = false;
      setStatusText(offlineReady.textContent);
      if (status.dataset.state !== 'ready') status.dataset.state = 'ready';
      hide(retryLink);
      hide(offlineDetailToggle);
      hide(offlineDetail);
    }
    async function check(manual = false): Promise<void> {
      if (checking || settled) return;
      checking = true;
      clearTimeout(retry);
      // Automatic attempts after a failure are silent; a manual Retry
      // click is foreground work and may report progress.
      const silent = failed && !manual;
      reportProgress = !silent;
      if (!silent && status.dataset.state !== 'working') {
        status.dataset.state = 'working';
      }
      if (manual) silentAttempts = 0;
      let shellSaved = false;
      try {
        let worker = workers.controller?.scriptURL === workerURL ?
          workers.controller : undefined;
        if (!worker) {
          if (!silent) setStatusText('Checking offline installation\u2026');
          let registration = await deadline(
            workers.getRegistration(scope), 15_000);
          if (registration?.scope !== scope ||
            !(registration.active || registration.installing ||
              registration.waiting)) {
            registration = await deadline(
              workers.register(workerURL,
                { scope, updateViaCache: 'none' }), 20_000);
          }
          worker = await waitForActivation(registration);
        }
        const release = await askWorker(worker, 'offline-release');
        if (release !== pageRelease) {
          if (status.dataset.state !== 'error') status.dataset.state = 'error';
          setStatusText('A different app version is saved. Reload to open it.');
          retryLink.textContent = 'Reload';
          show(retryLink);
          settled = true;
          return;
        }
        shellSaved = true;
        if (!silent) setStatusText('Checking saved app files\u2026');
        const result = await askWorker(worker, 'save-runtime-progress',
          silent ? undefined : data => {
            progress('Saving offline files', data);
          });
        const saved = typeof result === 'object' && result !== null &&
          'ready' in result && result.ready === true;
        if (!saved) throw new Error('some app files are missing');
        enterReadyState();
      } catch (error) {
        const detail = error instanceof Error ? error.message : String(error);
        if (failed) {
          // Repeated silent failure: update hidden detail text only if
          // it changed; the visible notice does not cycle or move.
          // (A shellSaved transition is a real change and updates once.)
          setStatusText(shellSaved ?
            'App saved. Offline files incomplete.' : 'Offline setup paused.');
          const text = 'Offline setup details: ' + detail;
          if (offlineDetail.textContent !== text) {
            offlineDetail.textContent = text;
          }
          silentAttempts++;
          scheduleSilentRetry();
        } else {
          enterFailedState(detail, shellSaved);
        }
      } finally {
        checking = false;
        reportProgress = true;
      }
    }
    retryLink.addEventListener('click', event => {
      if (settled) return;
      event.preventDefault();
      void check(true);
    });
    offlineDetailToggle.addEventListener('click', event => {
      event.preventDefault();
      offlineDetail.hidden = !offlineDetail.hidden;
      offlineDetailToggle.setAttribute('aria-expanded',
        String(!offlineDetail.hidden));
    });
    async function checkForUpdate(force = false): Promise<void> {
      if (!navigator.onLine) {
        if (force) {
          updateMessage('Reconnect to check for an update.');
        }
        return;
      }
      if (workers.controller?.scriptURL !== workerURL || updating ||
        (!force && Date.now() - lastUpdate < 300_000)) {
        return;
      }
      updating = true;
      lastUpdate = Date.now();
      if (force) updateMessage('Checking for an update\u2026');
      try {
        const found = await workers.getRegistration(scope);
        if (!found || found.scope !== scope) return;
        const current: ServiceWorkerRegistration = found;
        function announce(): void {
          if (updateReady) return;
          if (current.waiting) {
            updateMessage('Update saved. Close the other app windows ' +
              'to activate it, or open the latest in a new tab.', true);
          } else if (current.installing) {
            updateMessage('Saving the new app version\u2026');
          }
        }
        function followInstaller(): void {
          const installer = current.installing;
          if (!installer) return;
          announce();
          installer.addEventListener('statechange', () => {
            if (installer.state === 'redundant' && !updateReady) {
              updateMessage('Could not finish the update. The ' +
                'current app is still saved.', true);
            } else {
              announce();
            }
          });
        }
        current.addEventListener('updatefound', followInstaller,
          { once: true });
        if (!current.installing) {
          await deadline(current.update(), 12_000);
        } else {
          followInstaller();
        }
        announce();
        const version = await controllerVersion();
        if (force && !updateReady && !current.waiting &&
          !current.installing && version === pageRelease) {
          updateMessage('This app is up to date.');
        }
      } catch {
        if (force) {
          updateMessage('Could not check. The current app is ' +
            'still saved.', true);
        }
      } finally {
        updating = false;
      }
    }
    workers.addEventListener('controllerchange', () => {
      void controllerVersion().catch(() => {
        return undefined;
      });
      void check();
    });
    window.addEventListener('online', () => {
      lastUpdate = -Infinity;
      void check();
      void checkForUpdate();
    });
    // Focus never re-runs offline setup: regaining focus must not
    // flash, move, or reset anything. The 300s update poll stays
    // separately gated inside checkForUpdate.
    window.addEventListener('focus', () => {
      void checkForUpdate();
    });
    setInterval(() => void checkForUpdate(), 300_000);
    void check();
    void checkForUpdate(location.pathname.endsWith('/latest'));
  }
}
