import * as native from '@oh-my-pi/pi-natives';
import * as clipboard from '@oh-my-pi/pi-natives/clipboard';
import * as desktop from '@oh-my-pi/pi-natives/desktop';

async function unavailable(run, message, name = 'Error', code) {
  try {
    await run();
  } catch (error) {
    if (!(error instanceof Error) || error.name !== name || error.message !== message || error.code !== code) {
      throw new Error(`Unexpected capability error: ${error?.name}: ${error?.message}`, { cause: error });
    }
    return { name: error.name, message: error.message, ...(code && { code: error.code }) };
  }
  throw new Error(`Expected capability error: ${message}`);
}

function absent(name) {
  if (!Object.hasOwn(native, name) || native[name] !== undefined) {
    throw new Error(`Expected the native wrapper to expose an unregistered ${name}`);
  }
  return 'unregistered';
}

const desktopHost = 'Run OMP on a compatible desktop host with desktop-control permission.';
const clipboardHost = 'OMP clipboard requires the browser clipboard bridge';
const clipboardAction = 'Select and copy text from the page, or use Linux mode.';
const macAction = 'Run OMP on a compatible macOS host or select another provider.';
const capability = (run, feature, action = 'Use Linux mode.') => unavailable(run,
  `${feature} is unavailable in browser OMP. ${action}`,
  'BrowserNativeUnavailableError', 'ERR_BROWSER_NATIVE_UNAVAILABLE');

function equal(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, observed ${JSON.stringify(actual)}`);
  }
  return actual ?? null;
}

async function desktopCallers() {
  const callers = await import('parity:native-desktop-callers');
  const phases = [];
  const terminal = [];
  const session = new callers.LiveSessionController({
    session: { activeVoiceCall: undefined },
    voice: 'alloy',
    instructions: '',
    callbacks: {
      onPhase: phase => phases.push(phase), onTranscript: () => {},
      onTerminal: error => terminal.push(error?.message),
    },
  });
  const microphone = await capability(() => session.start(), 'Live microphone capture');
  equal(phases, []);
  equal(terminal, []);
  const transport = new callers.LiveTransport({});
  const player = new callers.StreamingAudioPlayer();
  player.start();
  const chromium = { executable: '/cannot-access-host/chromium', linuxExe: 'chromium' };
  return {
    AudioCapture: { error: microphone, phases },
    AudioPlayback: await capability(() => player.end(), 'Native speaker playback'),
    LiveWebRtcPeer: await capability(() => transport.connect(), 'Native live WebRTC transport'),
    PhononTts: await capability(() => callers.loadModel('unused'), 'Local Phonon speech synthesis'),
    Reader: await capability(() => callers.readUrl('https://invalid.invalid', {}), 'The native web reader'),
    PowerAssertion: equal(callers.startPowerAssertion({ reason: 'omp parity' }), undefined),
    TouchOwner: equal(await callers.openDaemonTouch('omp-parity-touch'), undefined),
    TouchSession: equal(await callers.openCellTouchLog(undefined, () => {}, 'omp-parity-touch'), undefined),
    deviceCheckGenerateToken: equal(await callers.generateCodexAttestation(), undefined),
    macOSSpellCheckerAvailable: equal(callers.NATIVE_BACKEND.isAvailable(), false),
    chromiumProcesses: await capability(() => callers.browserRunsWith(chromium, '--unused'), 'Chromium host process inspection'),
    chromiumExit: await capability(() => callers.stopBrowser(chromium), 'Chromium host process inspection'),
    appleFmAvailability: equal(await callers.getAppleFoundationModelsAvailability(),
      { available: false, reason: 'unsupported_platform' }),
    appleFmGenerate: await capability(() => callers.generate({}, undefined).next(), 'Apple Foundation Models generation', macAction),
    appleFmCancel: await capability(() => callers.generate({}, AbortSignal.abort()).next(), 'Apple Foundation Models generation', macAction),
  };
}

async function clipboardCaller() {
  const { copyToClipboard } = await import('parity:native-clipboard-entry');
  const { CommandController } = await import('parity:native-desktop-callers');
  const copyError = await capability(() => copyToClipboard('only the selected text',
    { terminalOnly: true, html: '<p>selected</p>' }), 'Clipboard copy', clipboardAction);
  const errors = [];
  const statuses = [];
  const controller = { ctx: {
    session: { formatAdvisorHistoryAsText: () => 'advisor clipboard content' },
    showError: text => errors.push(text),
    showStatus: text => statuses.push(text),
  } };
  await CommandController.prototype.handleAdvisorDumpCommand.call(controller);
  equal(errors, [`Failed to copy advisor history: ${copyError.message}`]);
  equal(statuses, []);
  return { error: copyError, callerErrors: errors, callerStatuses: statuses };
}

export async function nativeUnavailable() {
  const text = 'omp-parity-no-desktop';
  const key = 'omp-parity-desktop-escape';
  const { createNativeSchemeCallbackReceiver } = await import('../../packages/ai/src/registry/oauth/native-scheme-callback.ts');
  const cancellation = new AbortController();
  cancellation.abort(new Error('cancelled before callback registration'));
  const oauthCancelled = await unavailable(
    () => createNativeSchemeCallbackReceiver('omp-parity-unused', { signal: cancellation.signal }),
    'cancelled before callback registration',
  );
  const oauthCallback = await unavailable(
    () => createNativeSchemeCallbackReceiver('omp-parity-unused'),
    'Desktop OAuth callback registration is unavailable in browser OMP. Paste the authorization code instead.',
    'BrowserNativeUnavailableError', 'ERR_BROWSER_NATIVE_UNAVAILABLE',
  );
  const width = native.visibleWidth('界', 8);
  if (width !== 2) throw new Error('Desktop capability fixture did not start a working terminal binding');
  return {
    terminalWidth: width,
    ...await desktopCallers(),
    NativeOAuthCallback: { unavailable: oauthCallback, cancelled: oauthCancelled },
    // Root raw desktop functions and the public /desktop wrapper take distinct
    // loader paths. Exercise both rather than letting a spread merge hide one.
    DesktopSession: absent('DesktopSession'),
    rootDesktopEscapeStops: await capability(() => native.desktopEscapeStops(key),
      'Physical Escape monitoring', desktopHost),
    rootForgetDesktopEscapeStops: await capability(() => native.forgetDesktopEscapeStops(key),
      'Physical Escape monitoring', desktopHost),
    rootCloseDesktopEventTaps: await capability(() => native.closeDesktopEventTaps(),
      'Desktop event taps', desktopHost),
    rootDesktopWindowRoster: await capability(() => native.desktopWindowRoster(),
      'Desktop window enumeration', desktopHost),
    createDesktopSession: await capability(() => desktop.createDesktopSession({ escapeStopKey: key }),
      'Desktop control', desktopHost),
    desktopEscapeStops: await capability(() => desktop.desktopEscapeStops(key),
      'Physical Escape monitoring', desktopHost),
    forgetDesktopEscapeStops: await capability(() => desktop.forgetDesktopEscapeStops(key),
      'Physical Escape monitoring', desktopHost),
    closeDesktopEventTaps: await capability(() => desktop.closeDesktopEventTaps(),
      'Desktop event taps', desktopHost),
    desktopWindowRoster: await capability(() => desktop.desktopWindowRoster(),
      'Desktop window enumeration', desktopHost),
    MacAppearanceObserver: absent('MacAppearanceObserver'),
    MacOSFrontApp: absent('MacOSFrontApp'),
    detectMacOSAppearance: absent('detectMacOSAppearance'),
    rootCopyToClipboard: await unavailable(() => native.copyToClipboard(text), clipboardHost),
    rootReadTextFromClipboard: await unavailable(() => native.readTextFromClipboard(), clipboardHost),
    rootReadImageFromClipboard: await unavailable(() => native.readImageFromClipboard(), clipboardHost),
    clipboardCopyCaller: await clipboardCaller(),
    copyToClipboard: await unavailable(() => clipboard.copyToClipboard(text), clipboardHost),
    readTextFromClipboard: await unavailable(() => clipboard.readTextFromClipboard(), clipboardHost),
    readImageFromClipboard: await unavailable(() => clipboard.readImageFromClipboard(), clipboardHost),
  };
}
