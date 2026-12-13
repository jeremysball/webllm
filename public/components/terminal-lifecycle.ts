import type {
  TerminalPackageState,
} from './terminal-availability.js';

export type TerminalMode = 'linux' | 'omp';

// The boot panel keeps only the newest chunk of guest output.
export const terminalBootLogLimit = 65536;

export function appendTerminalBootLog(
  current: string, text: string,
): string {
  return (current + text).slice(-terminalBootLogLimit);
}

export interface TerminalViewInput {
  readonly mode: TerminalMode;
  readonly published: boolean;
  readonly packageState: TerminalPackageState;
  readonly browserOmpSupported: boolean;
  readonly idle: boolean;
  readonly openingFolder: boolean;
  readonly hasRequest: boolean;
  readonly hasProjectDirectory: boolean;
  readonly hasOmpModel: boolean;
  readonly hasModelController: boolean;
  readonly hasOmpController: boolean;
  readonly hasOmpScreen: boolean;
}

export interface TerminalView {
  readonly browser: boolean;
  readonly linuxReady: boolean;
  readonly canUse: boolean;
  readonly trustHidden: boolean;
  readonly ompStopHidden: boolean;
  readonly ompHostHidden: boolean;
  readonly linuxHidden: boolean;
  readonly startHidden: boolean;
  readonly installHidden: boolean;
  readonly inferenceHidden: boolean;
  readonly modesDisabled: boolean;
  readonly projectDisabled: boolean;
  readonly startDisabled: boolean;
  readonly prepareDisabled: boolean;
}

export function terminalView(input: TerminalViewInput): TerminalView {
  const browser = input.mode === 'omp';
  const linuxReady = input.published &&
    input.packageState === 'ready';
  const canUse = browser ? input.browserOmpSupported : linuxReady;
  const busy = input.hasRequest || input.openingFolder;
  return {
    browser,
    linuxReady,
    canUse,
    trustHidden: !browser || !canUse || busy ||
      !input.hasProjectDirectory || !input.hasOmpModel,
    ompStopHidden: !browser || !input.hasOmpController,
    ompHostHidden: !browser || !input.hasOmpScreen,
    linuxHidden: browser,
    startHidden: !input.idle || !linuxReady,
    installHidden: !input.idle || !input.published ||
      input.packageState !== 'missing',
    inferenceHidden: !canUse,
    modesDisabled: busy || input.hasModelController,
    projectDisabled: busy,
    startDisabled: busy || input.hasModelController,
    prepareDisabled: input.hasOmpModel ||
      input.hasModelController || (browser && input.hasRequest),
  };
}

export interface LinuxStartInput {
  readonly mode: TerminalMode;
  readonly visible: boolean;
  readonly published: boolean;
  readonly packageState: TerminalPackageState;
  readonly openingFolder: boolean;
  readonly hasRequest: boolean;
  readonly hasModelController: boolean;
}

export function canStartLinuxTerminal(
  input: LinuxStartInput,
): boolean {
  return !input.hasRequest && !input.openingFolder &&
    !input.hasModelController && input.visible &&
    input.mode === 'linux' && input.published &&
    input.packageState === 'ready';
}

export function canStartBrowserTerminal(input: {
  readonly mode: TerminalMode;
  readonly visible: boolean;
  readonly trustHidden: boolean;
}): boolean {
  return input.visible && input.mode === 'omp' &&
    !input.trustHidden;
}

export function canCheckTerminalPackage(input: {
  readonly mode: TerminalMode;
  readonly visible: boolean;
  readonly published: boolean;
}): boolean {
  return input.visible && input.mode === 'linux' &&
    input.published;
}

// A check started before a newer check (or before leaving the
// Terminal) must not overwrite the current package state.
export function isCurrentTerminalPackageCheck(
  check: number, currentCheck: number,
): boolean {
  return check === currentCheck;
}

export interface TerminalModeSwitch {
  readonly changed: boolean;
  readonly clearBrowserTerminal: boolean;
  readonly releaseTerminalModel: boolean;
  readonly checkPackage: boolean;
}

export function terminalModeSwitch(
  previous: TerminalMode, next: TerminalMode,
): TerminalModeSwitch {
  const changed = previous !== next;
  return {
    changed,
    clearBrowserTerminal: changed,
    releaseTerminalModel: changed,
    checkPackage: next === 'linux',
  };
}

// Closing is idempotent: no controller, or an already aborted one,
// means there is nothing left to tear down.
export function canCloseLinuxTerminal(input: {
  readonly hasController: boolean;
  readonly aborted: boolean;
}): boolean {
  return input.hasController && !input.aborted;
}
