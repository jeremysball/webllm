import assert from 'node:assert/strict';
import { test } from 'node:test';
import {
  appendTerminalBootLog, canCheckTerminalPackage,
  canCloseLinuxTerminal, canStartBrowserTerminal,
  canStartLinuxTerminal, isCurrentTerminalPackageCheck,
  terminalBootLogLimit, terminalModeSwitch, terminalView,
} from '../public/components/terminal-lifecycle.ts';

const linuxInput = {
  mode: 'linux', published: true, packageState: 'ready',
  browserOmpSupported: true, idle: true, openingFolder: false,
  hasRequest: false, hasProjectDirectory: true, hasOmpModel: false,
  hasModelController: false, hasOmpController: false,
  hasOmpScreen: false,
};

test('linux view shows start only when idle and package ready', () => {
  const view = terminalView(linuxInput);
  assert.equal(view.browser, false);
  assert.equal(view.linuxReady, true);
  assert.equal(view.canUse, true);
  assert.equal(view.startHidden, false);
  assert.equal(view.installHidden, true);
  assert.equal(view.linuxHidden, false);
  assert.equal(view.inferenceHidden, false);
  assert.equal(view.trustHidden, true);
});

test('linux view hides start while running or not ready', () => {
  assert.equal(terminalView({ ...linuxInput, idle: false })
    .startHidden, true);
  const missing = terminalView({
    ...linuxInput, packageState: 'missing',
  });
  assert.equal(missing.linuxReady, false);
  assert.equal(missing.canUse, false);
  assert.equal(missing.startHidden, true);
  assert.equal(missing.installHidden, false);
  assert.equal(missing.inferenceHidden, true);
  const unpublished = terminalView({
    ...linuxInput, packageState: 'missing', published: false,
  });
  assert.equal(unpublished.installHidden, true);
});

test('browser view gates trust on support, folder, and model', () => {
  const base = {
    ...linuxInput, mode: 'omp', hasOmpModel: true,
  };
  const ready = terminalView(base);
  assert.equal(ready.browser, true);
  assert.equal(ready.canUse, true);
  assert.equal(ready.trustHidden, false);
  assert.equal(ready.linuxHidden, true);
  // Start lives in the Linux container, hidden as a whole in omp mode.
  assert.equal(ready.startHidden, false);
  assert.equal(terminalView({ ...base, hasOmpModel: false })
    .trustHidden, true);
  assert.equal(terminalView({ ...base, hasProjectDirectory: false })
    .trustHidden, true);
  assert.equal(terminalView({ ...base, browserOmpSupported: false })
    .trustHidden, true);
  assert.equal(terminalView({ ...base, hasRequest: true })
    .trustHidden, true);
  assert.equal(terminalView({ ...base, openingFolder: true })
    .trustHidden, true);
});

test('browser view shows stop and host only while OMP runs', () => {
  const base = {
    ...linuxInput, mode: 'omp', hasOmpModel: true,
    hasOmpController: true, hasOmpScreen: true,
  };
  const view = terminalView(base);
  assert.equal(view.ompStopHidden, false);
  assert.equal(view.ompHostHidden, false);
  assert.equal(terminalView({ ...base, hasOmpController: false })
    .ompStopHidden, true);
  assert.equal(terminalView({ ...base, hasOmpScreen: false })
    .ompHostHidden, true);
  assert.equal(terminalView(linuxInput).ompStopHidden, true);
  assert.equal(terminalView(linuxInput).ompHostHidden, true);
});

test('view disables controls while busy or preparing a model', () => {
  const busy = terminalView({ ...linuxInput, hasRequest: true });
  assert.equal(busy.modesDisabled, true);
  assert.equal(busy.projectDisabled, true);
  assert.equal(busy.startDisabled, true);
  const opening = terminalView({ ...linuxInput, openingFolder: true });
  assert.equal(opening.modesDisabled, true);
  assert.equal(opening.projectDisabled, true);
  const preparing = terminalView({
    ...linuxInput, hasModelController: true,
  });
  assert.equal(preparing.modesDisabled, true);
  assert.equal(preparing.startDisabled, true);
  assert.equal(preparing.projectDisabled, false);
  assert.equal(preparing.prepareDisabled, true);
  const browserBusy = terminalView({
    ...linuxInput, mode: 'omp', hasRequest: true,
  });
  assert.equal(browserBusy.prepareDisabled, true);
  const modelReady = terminalView({
    ...linuxInput, mode: 'omp', hasOmpModel: true,
  });
  assert.equal(modelReady.prepareDisabled, true);
  assert.equal(terminalView(linuxInput).prepareDisabled, false);
});

const startInput = {
  mode: 'linux', visible: true, published: true,
  packageState: 'ready', openingFolder: false,
  hasRequest: false, hasModelController: false,
};

test('linux start requires visible linux mode and ready package', () => {
  assert.equal(canStartLinuxTerminal(startInput), true);
  assert.equal(canStartLinuxTerminal({
    ...startInput, mode: 'omp',
  }), false);
  assert.equal(canStartLinuxTerminal({
    ...startInput, visible: false,
  }), false);
  assert.equal(canStartLinuxTerminal({
    ...startInput, published: false,
  }), false);
  assert.equal(canStartLinuxTerminal({
    ...startInput, packageState: 'checking',
  }), false);
  assert.equal(canStartLinuxTerminal({
    ...startInput, hasRequest: true,
  }), false);
  assert.equal(canStartLinuxTerminal({
    ...startInput, openingFolder: true,
  }), false);
  assert.equal(canStartLinuxTerminal({
    ...startInput, hasModelController: true,
  }), false);
});

test('browser start requires visible omp mode and visible trust', () => {
  const base = { mode: 'omp', visible: true, trustHidden: false };
  assert.equal(canStartBrowserTerminal(base), true);
  assert.equal(canStartBrowserTerminal({ ...base, mode: 'linux' }),
    false);
  assert.equal(canStartBrowserTerminal({ ...base, visible: false }),
    false);
  assert.equal(canStartBrowserTerminal({ ...base, trustHidden: true }),
    false);
});

test('package check only runs for visible published linux', () => {
  const base = { mode: 'linux', visible: true, published: true };
  assert.equal(canCheckTerminalPackage(base), true);
  assert.equal(canCheckTerminalPackage({ ...base, mode: 'omp' }),
    false);
  assert.equal(canCheckTerminalPackage({ ...base, visible: false }),
    false);
  assert.equal(canCheckTerminalPackage({ ...base, published: false }),
    false);
});

test('stale package checks are not current', () => {
  assert.equal(isCurrentTerminalPackageCheck(3, 3), true);
  assert.equal(isCurrentTerminalPackageCheck(2, 3), false);
  assert.equal(isCurrentTerminalPackageCheck(4, 3), false);
});

test('mode switch clears browser state only on change', () => {
  assert.deepEqual(terminalModeSwitch('omp', 'linux'), {
    changed: true, clearBrowserTerminal: true,
    releaseTerminalModel: true, checkPackage: true,
  });
  assert.deepEqual(terminalModeSwitch('linux', 'omp'), {
    changed: true, clearBrowserTerminal: true,
    releaseTerminalModel: true, checkPackage: false,
  });
  assert.deepEqual(terminalModeSwitch('omp', 'omp'), {
    changed: false, clearBrowserTerminal: false,
    releaseTerminalModel: false, checkPackage: false,
  });
  assert.deepEqual(terminalModeSwitch('linux', 'linux'), {
    changed: false, clearBrowserTerminal: false,
    releaseTerminalModel: false, checkPackage: true,
  });
});

test('close is idempotent without a live controller', () => {
  assert.equal(canCloseLinuxTerminal({
    hasController: true, aborted: false,
  }), true);
  assert.equal(canCloseLinuxTerminal({
    hasController: false, aborted: false,
  }), false);
  assert.equal(canCloseLinuxTerminal({
    hasController: true, aborted: true,
  }), false);
  assert.equal(canCloseLinuxTerminal({
    hasController: false, aborted: true,
  }), false);
});

test('boot log appends and keeps only the newest limit', () => {
  assert.equal(appendTerminalBootLog('', 'boot'), 'boot');
  assert.equal(appendTerminalBootLog('boot', 'ing'), 'booting');
  const full = 'a'.repeat(terminalBootLogLimit);
  const appended = appendTerminalBootLog(full, 'b');
  assert.equal(appended.length, terminalBootLogLimit);
  assert.equal(appended.at(-1), 'b');
  assert.equal(appended.at(0), 'a');
  const long = appendTerminalBootLog('', 'x'.repeat(70000));
  assert.equal(long.length, terminalBootLogLimit);
  assert.equal(long, 'x'.repeat(terminalBootLogLimit));
});
