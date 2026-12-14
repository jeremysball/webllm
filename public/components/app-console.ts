export const appConsoleEvent = 'tabrun:app-console';

// App-owned console sites submit a fixed category, never the logged arguments.
export function noteAppConsole(
  warning: 'install-prompt' | 'thread-benchmark',
): void {
  const event = new CustomEvent(appConsoleEvent, {detail: warning});
  document.dispatchEvent(event);
}
