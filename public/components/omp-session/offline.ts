// The parent service worker saves the CLI. Run Bun needs its own already
// activated worker to serve the frame and intercept its VFS requests offline.
function whileActive<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    const abort = (): void => {
      reject(new Error('OMP preparation was interrupted.'));
    };
    signal.addEventListener('abort', abort, {once: true});
    void work.then(resolve, reject)
      .finally(() => { signal.removeEventListener('abort', abort); });
    if (signal.aborted) abort();
  });
}

export async function prepareBrowserOmpRuntime(
  version: string, release: string, signal: AbortSignal,
): Promise<void> {
  const workers = navigator.serviceWorker;
  const frame = new URL('runbun/', document.baseURI);
  const script = new URL(`sw.js?version=${version}`, frame).href;
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(180_000)]);
  const {active} = await whileActive(workers.ready, deadline);
  if (!active) throw new Error('The app’s offline worker is not ready.');
  const {port1, port2} = new MessageChannel();
  try {
    const prepared = await whileActive(new Promise<boolean>(resolve => {
      port1.onmessage = ({data}: MessageEvent<unknown>) => {
        resolve(data === true);
      };
      active.postMessage({type: 'browser-omp-ready', release}, [port2]);
    }), AbortSignal.any([deadline, AbortSignal.timeout(5000)]));
    if (!prepared) {
      throw new Error('Save this app release before preparing OMP.');
    }
  } finally {
    port1.close();
  }
  deadline.throwIfAborted();

  let registration = await whileActive(workers.getRegistration(frame.href),
    deadline);
  if (registration?.active?.scriptURL === script &&
      registration.active.state === 'activated') return;
  registration = await whileActive(
    workers.register(script, {scope: frame.href}), deadline);
  const worker = [registration.installing, registration.waiting,
    registration.active].find(candidate => candidate?.scriptURL === script);
  if (!worker) throw new Error('The OMP worker could not be installed.');
  await new Promise<void>((resolve, reject) => {
    const abort = (): void => {
      finish(new Error('OMP preparation was interrupted.'));
    };
    const check = () => {
      if (worker.state === 'activated') finish();
      else if (worker.state === 'redundant') {
        finish(new Error('The OMP worker could not save its runtime.'));
      }
    };
    const finish = (error?: Error): void => {
      worker.removeEventListener('statechange', check);
      deadline.removeEventListener('abort', abort);
      if (error) reject(error);
      else resolve();
    };
    worker.addEventListener('statechange', check);
    deadline.addEventListener('abort', abort, {once: true});
    if (deadline.aborted) abort();
    else check();
  });
}
