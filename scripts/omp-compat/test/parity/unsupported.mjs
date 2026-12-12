const clipboard = 'OMP clipboard requires the browser clipboard bridge';
const processRegistry = ' requires an OS process registry; use Linux mode';

function failure(kind, error) {
  if (!(error instanceof Error)) throw error;
  const { name, message, code } = error;
  return { kind, name, message, code };
}

async function outcome(run) {
  let result;
  try {
    result = run();
  } catch (error) {
    return failure('throw', error);
  }
  try {
    return { kind: 'return', value: await result };
  } catch (error) {
    return failure('reject', error);
  }
}

const rejected = message => ({ kind: 'reject', name: 'Error', message });
const thrown = message => ({ kind: 'throw', name: 'Error', message });
const desktop = operation => ({
  kind: 'throw',
  name: 'BrowserNativeUnavailableError',
  code: 'ERR_BROWSER_NATIVE_UNAVAILABLE',
  message: `${operation} is unavailable in browser OMP. Run OMP on a compatible desktop host with desktop-control permission.`,
});
const returned = value => ({ kind: 'return', value });

export async function unsupported(n) {
  const self = n.Process.fromPid(process.pid);
  if (self?.pid !== process.pid) {
    throw new Error('Unsupported process checks require a live self reference');
  }

  const key = 'omp-parity-browser-only';
  const cases = {
    clipboardWrite: [rejected(clipboard), () => n.copyToClipboard(key)],
    clipboardText: [rejected(clipboard), () => n.readTextFromClipboard()],
    clipboardImage: [rejected(clipboard), () => n.readImageFromClipboard()],
    desktopControl: [desktop('Desktop control'), () => n.createDesktopSession({ escapeStopKey: key })],
    desktopEscape: [desktop('Physical Escape monitoring'), () => n.desktopEscapeStops(key)],
    desktopForgetEscape: [desktop('Physical Escape monitoring'), () => n.forgetDesktopEscapeStops(key)],
    desktopCloseTaps: [desktop('Desktop event taps'), () => n.closeDesktopEventTaps()],
    desktopSessionClass: [returned('undefined'), () => typeof n.DesktopSession],
    desktopRoster: [desktop('Desktop window enumeration'), () => n.desktopWindowRoster()],
    processExecutableLookup: [
      thrown(`Looking up processes by executable path${processRegistry}`),
      () => n.Process.fromPath(process.execPath),
    ],
    processChildren: [thrown(`Listing process children${processRegistry}`),
      () => self.children()],
    // Signal 0 probes a process without sending a signal to it.
    processTreeSignal: [thrown(`Signaling a process tree${processRegistry}`),
      () => self.killTree(0)],
    processTreeTermination: [
      rejected(`Terminating a process tree${processRegistry}`),
      () => self.terminate(),
    ],
    processGroupId: [returned(null), () => self.groupId()],
    processGroupSignal: [returned(false), () => n.Process.killGroup(self.pid, 0)],
  };
  const observed = {};
  for (const [id, [contract, run]] of Object.entries(cases)) {
    const result = await outcome(run);
    if (result.kind !== contract.kind || result.name !== contract.name ||
        result.message !== contract.message || result.code !== contract.code ||
        !Object.is(result.value, contract.value)) {
      throw new Error(`${id}: expected ${JSON.stringify(contract)}, ` +
        `observed ${JSON.stringify(result)} (${typeof result.value})`);
    }
    observed[id] = result;
  }
  return observed;
}
