const baseURL = new URL('./linux/', document.baseURI).href;
let session;
let project;

function announce(detail) {
  window.dispatchEvent(new CustomEvent('linux-state', { detail }));
}

function retire(vm, message) {
  session = undefined;
  clearTimeout(vm.timer);
  vm.worker?.terminate();
  const error = new Error(message);
  vm.ready.reject(error);
  vm.command?.reject(error);
}

function fail(vm, message) {
  if (vm !== session) return;
  retire(vm, message);
  announce({ phase: 'error', message });
}

// Watch from outside the emulator so even a wedged worker can be reset.
function watchdog(vm, milliseconds, message) {
  clearTimeout(vm.timer);
  vm.timer = setTimeout(() => fail(vm, message), milliseconds);
}

function getSession() {
  if (session) return session;
  const vm = session = { ready: Promise.withResolvers() };
  const downloading = () => watchdog(vm, 60000, 'Linux asset download stalled.');
  try {
    vm.worker = new Worker(new URL(__LINUX_WORKER_URL__, document.baseURI), { type: 'module' });
    vm.worker.onerror = (event) => fail(vm, event.message || 'Linux worker failed.');
    vm.worker.onmessageerror = () => fail(vm, 'Could not read the Linux worker response.');
    vm.worker.onmessage = ({ data }) => {
      if (vm !== session) return;
      if (data.type === 'result') {
        clearTimeout(vm.timer);
        vm.command.resolve(data.result);
        vm.command = undefined;
        return;
      }
      if (data.phase === 'error') return fail(vm, data.message);
      if (data.phase === 'downloading') downloading();
      if (data.phase === 'booting') watchdog(vm, 45000, 'Linux did not reach its shell.');
      if (data.phase === 'snapshot' || data.phase === 'snapshot-progress') {
        watchdog(vm, 60000, 'Linux project snapshot timed out; no project was mounted.');
        if (data.phase === 'snapshot-progress') return;
      }
      if (data.phase === 'ready') {
        clearTimeout(vm.timer);
        vm.ready.resolve();
      }
      announce(data.phase === 'snapshot' ? { ...data, phase: 'booting' } : data);
    };
    downloading();
    vm.worker.postMessage({ type: 'start', baseURL, project });
  } catch (error) {
    fail(vm, error.message);
  }
  return vm;
}

// A fresh VM also clears open descriptors, background processes and copies of
// the previous project elsewhere in the guest.
export function setLinuxProject(directory, reason) {
  project = directory;
  if (!session) return;
  retire(session, reason);
  // State events report background restart failures; user-initiated calls still
  // receive their rejection normally.
  getSession().ready.promise.catch(() => {});
}

export async function refreshLinuxProject(path, before, after) {
  const vm = session;
  if (!vm) return;
  const refresh = vm.refresh = (async () => {
    try {
      await vm.ready.promise;
      await vm.command?.promise;
      if (vm !== session) throw new Error('Linux was reset.');
      const { exitCode, output } = await dispatch(vm, { type: 'refresh', path, before, after });
      if (exitCode === 0) return;
      if (exitCode === 3) {
        return 'Host edit applied. The Linux file was changed or removed and was left as-is.';
      }
      throw new Error(output || 'Linux exited with status ' + exitCode + '.');
    } catch (error) {
      return 'Host edit applied, but Linux could not confirm the file refresh: ' + error.message;
    }
  })();
  try {
    return await refresh;
  } finally {
    vm.refresh = undefined;
  }
}

export async function runLinux(command) {
  if (typeof command !== 'string' || !command.trim() || command.length > 2500) {
    throw new Error('Enter a Linux command under 2,500 characters.');
  }
  const vm = getSession();
  await vm.ready.promise;
  if (vm.refresh) await vm.refresh;
  if (vm !== session) throw new Error('Linux was reset. Try again.');
  if (vm.command) throw new Error('Linux is busy.');
  return dispatch(vm, { type: 'run', command });
}

function dispatch(vm, message) {
  const pending = vm.command = Promise.withResolvers();
  watchdog(vm, 12000, 'Linux command timed out. The guest was reset.');
  try {
    vm.worker.postMessage(message);
  } catch (error) {
    fail(vm, error.message);
  }
  return pending.promise;
}
