const installButton = document.querySelector('#install-app');
const help = document.querySelector('#install-help');
const shortcut = document.querySelector('#save-shortcut');
let installPrompt;

if (location.pathname === '/wllama') {
  location.replace('/wllama/' + location.search + location.hash);
}

installButton.hidden = window.matchMedia('(display-mode: standalone)').matches;

window.addEventListener('beforeinstallprompt', (event) => {
  installPrompt = event;
});

installButton.addEventListener('click', async () => {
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
    }
  }
});

shortcut.addEventListener('click', () => {
  const url = new URL('./', document.baseURI);
  const file = new Blob(['[InternetShortcut]\r\nURL=' + url.href + '\r\n'], { type: 'text/plain' });
  const download = document.createElement('a');
  download.href = URL.createObjectURL(file);
  download.download = 'K2 Horizon.url';
  download.click();
  setTimeout(() => URL.revokeObjectURL(download.href), 1000);
});

window.addEventListener('appinstalled', () => {
  installPrompt = undefined;
  installButton.hidden = true;
  help.hidden = true;
});

const offlineStatus = document.querySelector('#offline-status');
const offlineReady = document.querySelector('#offline-ready');
const offlineDetail = document.querySelector('#offline-detail');
const updateStatus = document.querySelector('#update-status');
const pageRelease = document.querySelector('meta[name="offline-release"]')?.content;
const appNotices = document.querySelector('#app-notices');
const statusPanel = document.querySelector('#app-status .app-controls');

function deadline(work, ms) {
  let timer;
  return Promise.race([
    work,
    new Promise((_, reject) => {
      timer = setTimeout(() => reject(new Error('Offline preparation timed out.')), ms);
    }),
  ]).finally(() => clearTimeout(timer));
}

function askWorker(worker, type, onProgress) {
  const channel = new MessageChannel();
  let timer;
  return new Promise((resolve, reject) => {
    function arm() {
      clearTimeout(timer);
      timer = setTimeout(() => reject(new Error('the offline worker stopped responding')), 45_000);
    }
    channel.port1.onmessage = ({ data }) => {
      if (typeof data?.loaded === 'number') {
        arm();
        onProgress(data);
      } else if (data?.error) reject(new Error(data.error));
      else resolve(data);
    };
    arm();
    worker.postMessage(type, [channel.port2]);
  }).finally(() => { clearTimeout(timer); channel.port1.close(); });
}

const retryLink = document.querySelector('#offline-retry');
if (location.pathname !== '/wllama' && offlineStatus) {
  offlineStatus.dataset.started = 'true';
  if (!pageRelease || !('serviceWorker' in navigator)) {
    offlineStatus.dataset.state = 'error';
    offlineStatus.textContent = 'Offline use is unavailable in this browser.';
  } else {
    const workers = navigator.serviceWorker;
    const scope = new URL('./', document.baseURI).href;
    const workerURL = new URL('sw.js', scope).href;
    let checking = false;
    let settled = false;
    let retry;
    let lastUpdate = -Infinity;
    let updating = false;
    let updateReady = false;
    const updateActions = document.querySelector('#update-actions');
    const updateNoticeActions = document.querySelector('#update-notice-actions');
    const updateButton = document.querySelector('#check-app-update');
    const reloadButton = document.querySelector('#reload-app');
    const latestLink = document.querySelector('#open-latest');
    if (updateActions) updateActions.hidden = false;
    function updateMessage(text, escape = false) {
      if (!updateStatus) return;
      const destination = escape || updateReady ? appNotices : statusPanel;
      if (updateStatus.parentElement !== destination) {
        destination.insertBefore(updateStatus, destination === appNotices
          ? updateNoticeActions : destination.firstChild);
      }
      updateStatus.textContent = text;
      updateStatus.hidden = false;
      if (latestLink) latestLink.hidden = !escape && !updateReady;
      updateNoticeActions.hidden = !escape && !updateReady;
    }
    async function controllerVersion() {
      const current = workers.controller;
      if (current?.scriptURL !== workerURL) return;
      const version = await askWorker(current, 'offline-release');
      if (version !== pageRelease && /\/latest\/?$/.test(location.pathname)) {
        updateMessage('Latest app is open here. The installed app will use it once its update finishes.');
      } else if (version !== pageRelease) {
        updateReady = true;
        reloadButton.hidden = false;
        updateMessage('Update ready. Reload when you are done with this tab.', true);
      }
      return version;
    }
    updateButton?.addEventListener('click', () => {
      if (updateReady) updateMessage('Update ready. Reload when you are done with this tab.', true);
      else void checkForUpdate(true);
    });
    reloadButton.addEventListener('click', () => {
      if (document.querySelector('#chat-form button[type=submit]')?.disabled) {
        updateMessage('Finish or stop this run before reloading.', true);
        return;
      }
      const draft = document.querySelector('#prompt')?.value;
      if (draft) {
        try { sessionStorage.setItem('webllm-update-draft', draft); }
        catch { updateMessage('Copy your draft before reloading.', true); return; }
      }
      location.reload();
    });
    const mib = (bytes) => (bytes / 1024 ** 2).toFixed(1);
    function progress(label, { loaded, total }) {
      offlineStatus.textContent = label + ' · ' + mib(loaded) + ' / ' + mib(total) + ' MiB';
    }
    // A first navigation or a hard refresh can be in scope without a controller.
    // Confirm the activated registration directly in that case.
    function waitForActivation(registration) {
      const worker = registration?.active ?? registration?.installing ?? registration?.waiting;
      if (!worker) throw new Error('the browser could not install the offline worker');
      let timer;
      let stateChange, onMessage;
      return new Promise((resolve, reject) => {
        function arm() {
          clearTimeout(timer);
          timer = setTimeout(() => reject(new Error('the offline installer stopped responding')), 45_000);
        }
        stateChange = () => {
          if (worker.state === 'activated') resolve(worker);
          else if (worker.state === 'redundant') reject(new Error('the offline installation was interrupted'));
        };
        onMessage = ({ data, source }) => {
          if (source !== worker || data?.release !== pageRelease) return;
          if (data.type === 'shell-error') reject(new Error(data.error));
          if (data.type === 'shell-progress') {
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
        workers.removeEventListener('message', onMessage);
        worker.removeEventListener('statechange', stateChange);
      });
    }
    async function check() {
      if (checking || settled) return;
      checking = true;
      clearTimeout(retry);
      if (offlineStatus.parentElement.parentElement !== statusPanel)
        statusPanel.prepend(offlineStatus.parentElement);
      retryLink.hidden = true;
      offlineStatus.dataset.state = 'working';
      offlineDetail.hidden = true;
      let shellSaved = false;
      try {
        let worker = workers.controller?.scriptURL === workerURL ? workers.controller : undefined;
        if (!worker) {
          offlineStatus.textContent = 'Checking offline installation…';
          let registration = await deadline(workers.getRegistration(scope), 15_000);
          if (registration?.scope !== scope || !(registration.active || registration.installing || registration.waiting)) {
            registration = await deadline(workers.register(workerURL, { scope, updateViaCache: 'none' }), 20_000);
          }
          worker = await waitForActivation(registration);
        }
        const release = await askWorker(worker, 'offline-release');
        if (release !== pageRelease) {
          offlineStatus.dataset.state = 'error';
          offlineStatus.textContent = 'A different app version is saved. Reload to open it.';
          retryLink.textContent = 'Reload';
          appNotices.prepend(offlineStatus.parentElement);
          retryLink.hidden = false;
          settled = true;
          return;
        }
        shellSaved = true;
        offlineStatus.textContent = 'Checking saved app files…';
        const result = await askWorker(worker, 'save-runtime-progress', data => progress('Saving offline files', data));
        if (!result?.ready) throw new Error('some app files are missing');
        offlineReady.hidden = false;
        offlineStatus.textContent = offlineReady.textContent;
        offlineStatus.dataset.state = 'ready';
        settled = true;
      } catch (error) {
        offlineStatus.dataset.state = 'error';
        offlineStatus.textContent = shellSaved
          ? 'App saved. Offline files incomplete.' : 'Offline setup paused.';
        appNotices.prepend(offlineStatus.parentElement);
        offlineDetail.textContent = 'Offline setup details: ' + error.message;
        offlineDetail.hidden = false;
        retryLink.hidden = false;
        if (navigator.onLine) retry = setTimeout(check, 20_000);
      } finally {
        checking = false;
      }
    }
    retryLink.addEventListener('click', event => {
      if (settled) return;
      event.preventDefault();
      void check();
    });
    async function checkForUpdate(force = false) {
      if (!navigator.onLine) {
        if (force === true) updateMessage('Reconnect to check for an update.');
        return;
      }
      if (workers.controller?.scriptURL !== workerURL || updating || (force !== true && Date.now() - lastUpdate < 300_000)) return;
      updating = true;
      lastUpdate = Date.now();
      if (force === true) updateMessage('Checking for an update…');
      try {
        const current = await workers.getRegistration(scope);
        if (current?.scope !== scope) return;
        function announce() {
          if (updateReady) return;
          if (current.waiting) updateMessage('Update saved. Close the other app windows to activate it, or open the latest in a new tab.', true);
          else if (current.installing) updateMessage('Saving the new app version…');
        }
        function followInstaller() {
          const installer = current.installing;
          if (!installer) return;
          announce();
          installer.addEventListener('statechange', () => {
            if (installer.state === 'redundant' && !updateReady)
              updateMessage('Could not finish the update. The current app is still saved.', true);
            else announce();
          });
        }
        current.addEventListener('updatefound', followInstaller, { once: true });
        if (!current.installing) await deadline(current.update(), 12_000);
        else followInstaller();
        announce();
        const version = await controllerVersion();
        if (force === true && !updateReady && !current.waiting && !current.installing && version === pageRelease)
          updateMessage('This app is up to date.');
      } catch {
        if (force === true) updateMessage('Could not check. The current app is still saved.', true);
      } finally {
        updating = false;
      }
    }
    workers.addEventListener('controllerchange', () => {
      void controllerVersion().catch(() => {});
      void check();
    });
    window.addEventListener('online', () => {
      lastUpdate = -Infinity;
      void check();
      void checkForUpdate();
    });
    window.addEventListener('focus', () => {
      void check();
      void checkForUpdate();
    });
    setInterval(checkForUpdate, 300_000);
    void check();
    void checkForUpdate(/\/latest\/?$/.test(location.pathname));
  }
}
