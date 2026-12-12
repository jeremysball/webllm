import { browserCapabilityModule } from '../../../omp-cli/module-map.mjs';
import { nativePinnedCallers } from './native-isolation-callers.mjs';

const native = '@oh-my-pi/pi-natives';
const guard = [browserCapabilityModule, ['requireNativeCapability']];
const ca = file => `coding-agent/src/${file}.ts`;
const guarded = (...bindings) => ({ [native]: bindings, [guard[0]]: guard[1] });
const selected = [
  ['utils/src/type-guards.ts', { functions: ['toError'] }],
  [ca('live/output-activity'), { classes: ['OutputActivity'] }],
  [ca('live/controller'), { classes: ['LiveSessionController'], imports: guarded('AudioCapture') }],
  [ca('live/transport'), { classes: ['LiveTransport'], imports: guarded('LiveWebRtcPeer') }],
  [ca('live/attestation'), { functions: ['generateCodexAttestation'], imports: { [native]: ['deviceCheckGenerateToken'] } }],
  [ca('tts/streaming-player'), {
    classes: ['StreamingAudioPlayer'], variables: ['DEFAULT_SAMPLE_RATE'], imports: guarded('AudioPlayback'),
  }],
  [ca('tts/tts-worker'), { functions: ['loadModel'], exports: ['loadModel'], imports: guarded('PhononTts') }],
  [ca('web/read'), { functions: ['readUrl'], imports: guarded('Reader') }],
  [ca('session/power-assertion-backend'), {
    functions: ['startPowerAssertion'], variables: ['powerBackendUnavailable'], imports: { [native]: ['PowerAssertion'] },
  }],
  [ca('daemon/touch-client'), { functions: ['openDaemonTouch'], imports: { [native]: ['TouchOwner'] } }],
  [ca('eval/touch-log'), { functions: ['openCellTouchLog'], imports: guarded('TouchSession') }],
  [ca('modes/view-model/prompt/macos-spelling'), {
    variables: ['NATIVE_BACKEND'], exports: ['NATIVE_BACKEND'], namespaces: { [native]: 'native' },
  }],
  [ca('tools/browser/relay/chromium-profiles'), {
    functions: ['browserRunsWith', 'stopBrowser'], imports: guarded('chromiumProcesses', 'chromiumExit'),
  }],
  ['ai/src/providers/apple-foundation-models.ts', {
    functions: ['generate', 'getAppleFoundationModelsAvailability'], exports: ['generate'],
    imports: guarded('appleFmAvailability', 'appleFmGenerate', 'appleFmCancel'),
  }],
];

export function nativeDesktopCallers(sourceRoot) {
  const clipboardEntry = 'parity:native-clipboard-entry';
  const entry = nativePinnedCallers(sourceRoot, { alias: clipboardEntry, selections: [
    [ca('utils/clipboard'), {
      functions: ['copyToClipboard'], imports: { [guard[0]]: ['unavailableNativeCapability'] },
    }],
  ] });
  const callers = nativePinnedCallers(sourceRoot, { alias: 'parity:native-desktop-callers', selections: [
    ...selected,
    [ca('modes/controllers/command-controller'), {
      classes: ['CommandController'],
      imports: { '../../utils/clipboard': [['copyToClipboard', 'copyToClipboard', clipboardEntry]] },
    }],
  ] });
  return {
    name: callers.name,
    setup(build) {
      entry.setup(build);
      callers.setup(build);
    },
  };
}
