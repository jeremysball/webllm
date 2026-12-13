export type TerminalPackageState =
  'checking' | 'error' | 'missing' | 'ready';

export function linuxAvailabilityText(input: {
  supported: boolean;
  published: boolean;
  packageState: TerminalPackageState;
}): string {
  if (!input.supported) {
    return 'Linux needs a secure desktop browser with local folder access ' +
      'and compression. Chat is still available.';
  }
  if (!input.published) {
    return 'This saved app build does not list Terminal support. ' +
      'Chat is still available.';
  }
  return {
    checking: 'Checking the local Linux package…',
    error: 'Could not check local storage. Switch back to Linux to retry.',
    missing: 'Install the Linux package to use a local shell.',
    ready: 'Your local Linux shell runs without a model.',
  }[input.packageState];
}

export function browserAvailabilityText(input: {
  canUse: boolean;
  hasWorkerVersion: boolean;
}): string {
  if (input.canUse) {
    return 'Run OMP with K2 in a temporary copy of a project folder.';
  }
  if (!input.hasWorkerVersion) {
    return 'Browser OMP is not included in this release.';
  }
  return 'Browser OMP needs a secure, cross-origin isolated browser with ' +
    'WebAssembly Memory64, service workers, and local folder access.';
}
