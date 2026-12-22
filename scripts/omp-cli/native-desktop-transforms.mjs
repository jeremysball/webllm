import ts from 'typescript';
import { assertNativeImport, guardNativeCalls, guardedNativeBinding, importNativeCallGuard } from './native-call-transforms.mjs';

const ca = file => `coding-agent/src/${file}.ts`;
const ai = file => `ai/src/${file}.ts`;
const macAction = 'Run OMP on a compatible macOS host or select another provider.';
const clipboardAction = 'Select and copy text from the page, or use Linux mode.';

function awaitClipboard(edit, method, owner, name, call) {
  const copy = edit.method(owner, name);
  const attempt = edit.one(copy.body.statements.filter(ts.isTryStatement), 'clipboard recovery block');
  const write = edit.one(attempt.tryBlock.statements.filter(statement => ts.isExpressionStatement(statement) &&
    statement.expression.getText() === call), 'clipboard write before success');
  edit.replace(write.expression, `await ${call}`);
  edit.range(copy.name.getStart(), copy.name.getStart(), 'async ');
  if (copy.type) {
    edit.assert(copy.type.kind === ts.SyntaxKind.VoidKeyword, 'expected void clipboard action');
    edit.replace(copy.type, 'Promise<void>');
  }
  if (method) {
    const dispatch = edit.method(owner, method);
    const request = `this.${name}()`;
    const visit = node => ts.isExpressionStatement(node) && node.expression.getText() === request
      ? [node.expression] : node.getChildren().flatMap(visit);
    edit.replace(edit.one(visit(dispatch.body), 'copy command dispatch'), `await ${request}`);
  }
}

function registerClipboardTransforms(transform, browser, capabilityModule) {
  transform(ca('utils/clipboard'), 'browser-clipboard-copy', 'Reject clipboard copy before OSC or desktop writes; selection and paste in the page are independent.', edit => {
    const native = edit.namedImport('@oh-my-pi/pi-natives/clipboard', [
      'type ClipboardImage', 'copyToClipboard as nativeCopyToClipboard',
      'readImageFromClipboard as nativeReadImageFromClipboard', 'readTextFromClipboard as nativeReadTextFromClipboard',
    ]);
    const copy = edit.function('copyToClipboard');
    edit.assert(copy.body.statements[0].getText().startsWith('const rich = '), 'expected clipboard copy entry before OSC writes');
    edit.before(native, `import { unavailableNativeCapability } from ${JSON.stringify(capabilityModule)};`, '');
    edit.before(copy.body.statements[0],
      `if (${browser}) unavailableNativeCapability("Clipboard copy", ${JSON.stringify(clipboardAction)});`);
  });
  for (const [path, owner, method, caller, call] of [
    ['modes/controllers/command-controller', 'CommandController', 'handleAdvisorDumpCommand', null, 'copyToClipboard(advisorHistory)'],
    ['modes/controllers/todo-command-controller', 'TodoCommandController', '#copyMarkdown', 'handleTodoCommand', 'copyToClipboard(phasesToMarkdown(phases))'],
    ['ui/apps/raw-sse/model', 'RawSseViewerModel', 'copy', null, 'this.#options.copyToClipboard(payload)'],
  ]) {
    transform(ca(path), `browser-clipboard-await-${method.replace('#', '')}`, 'Report copy success only after the clipboard write settles.', edit => {
      awaitClipboard(edit, caller, owner, method, call);
    });
  }
  transform(ca('ui/apps/log-viewer/model'), 'browser-clipboard-await-logs', 'Show clipboard rejection in the log viewer instead of copy success.', edit => {
    const copy = edit.method('LogViewerModel', 'copySelected');
    const branch = edit.condition(copy.body, 'count === 0');
    edit.assert(ts.isBlock(branch.elseStatement), 'expected selected-entry branch');
    const attempt = edit.one(branch.elseStatement.statements.filter(ts.isTryStatement), 'log clipboard recovery block');
    const write = attempt.tryBlock.statements[0];
    edit.assert(write.getText() === 'this.#options.deps.copyToClipboard(payload);', 'expected log clipboard write before success');
    edit.range(copy.name.getStart(), copy.name.getStart(), 'async ');
    edit.replace(copy.type, 'Promise<void>');
    edit.replace(write.expression, `await ${write.expression.getText()}`);
  });
  transform(ca('modes/controllers/selector-controller'), 'browser-clipboard-await-picker', 'Retain copy-picker close behavior and report clipboard failure.', edit => {
    const method = edit.method('SelectorController', 'showCopySelector');
    const visit = node => ts.isPropertyAssignment(node) && node.name.getText() === 'onPick'
      ? [node.initializer] : node.getChildren().flatMap(visit);
    const pick = edit.one(visit(method.body), 'copy picker onPick');
    edit.assert(ts.isArrowFunction(pick) && ts.isBlock(pick.body), 'expected copy picker callback block');
    const [write, success] = pick.body.statements.slice(-2);
    edit.assert(write.getText() === 'void copyToClipboard(content);' &&
      success.getText() === 'this.ctx.showStatus(`Copied ${label} to clipboard`);', 'expected picker copy followed by success');
    edit.range(write.getStart(), success.end,
      `void copyToClipboard(content).then(\n\t\t\t\t\t\t\t\t\t() => ${success.expression.getText()},\n\t\t\t\t\t\t\t\t\terror => this.ctx.showError(error instanceof Error ? error.message : String(error)),\n\t\t\t\t\t\t\t\t);`);
  });
  transform(ca('ui/shell/shell'), 'browser-clipboard-selection-recovery', 'Handle an unavailable selection copy without interrupting terminal input.', edit => {
    const visit = node => ts.isPropertyAssignment(node) && node.name.getText() === 'copySelection'
      ? [node.initializer] : node.getChildren().flatMap(visit);
    const callback = edit.one(visit(edit.root), 'terminal selection callback');
    edit.assert(ts.isArrowFunction(callback) &&
      callback.body.getText() === 'void copyToClipboard(text, { terminalOnly: !isClipboardTerminalLocal(), passthrough: true })',
      'expected terminal selection clipboard write');
    edit.replace(callback.body, `${callback.body.getText()}.catch(error => console.warn(error instanceof Error ? error.message : String(error)))`);
  });
}

export default function registerNativeDesktopTransforms(transform, browser, capabilityModule) {
  registerClipboardTransforms(transform, browser, capabilityModule);
  for (const [file, id, ...calls] of [
    [ca('stt/stt-controller'), 'browser-dictation-capture', { symbol: 'AudioCapture', feature: 'Dictation microphone capture' }],
    [ca('tts/streaming-player'), 'browser-local-playback', { symbol: 'AudioPlayback', feature: 'Native speaker playback' }],
    [ca('live/transport'), 'browser-live-peer', { symbol: 'LiveWebRtcPeer', feature: 'Native live WebRTC transport' }],
    [ca('daemon/server'), 'browser-daemon-touch-ownership', { symbol: 'TouchBroker', member: 'listen', feature: 'Daemon touch event ownership' }],
    [ca('eval/touch-log'), 'browser-touch-capture', { symbol: 'TouchSession', member: 'open', feature: 'Native tool touch logging' }],
    [ca('eval/write-bridge'), 'browser-touch-snapshot', { symbol: 'TouchSession', member: 'snapshot', feature: 'Native tool file snapshotting' }],
    [ca('tools/browser/relay/chrome/secure-store'), 'browser-relay-device-identity', { symbol: 'chromiumDeviceId', feature: 'Chromium host device identity' }],
    [ca('tools/browser/relay/chromium-profiles'), 'browser-relay-host-processes',
      { symbol: 'chromiumProcesses', count: 4, feature: 'Chromium host process inspection' },
      { symbol: 'chromiumExit', feature: 'Chromium host process control' }],
    [ai('registry/oauth/native-scheme-callback'), 'browser-native-oauth-callback',
      { symbol: 'NativeOAuthCallback', feature: 'Desktop OAuth callback registration', action: 'Paste the authorization code instead.' }],
    [ai('providers/apple-foundation-models'), 'browser-apple-model-generation',
      { symbol: 'appleFmGenerate', feature: 'Apple Foundation Models generation', action: macAction },
      { symbol: 'appleFmCancel', feature: 'Apple Foundation Models cancellation', action: macAction }],
  ]) {
    transform(file, id, 'Keep native capability checks truthful and guard only actual unsupported call sites.', edit => {
      guardNativeCalls(edit, capabilityModule, calls);
    });
  }

  transform(ca('cli/browser-relay-cli'), 'browser-no-chromium-host-lifecycle', 'Reject desktop Chromium lifecycle commands without affecting relay synchronization or remote browser tools.', edit => {
    const run = edit.function('runBrowserRelayCommand');
    const dispatch = edit.one(run.body.statements.filter(ts.isSwitchStatement), 'relay subcommand dispatch');
    edit.assert(dispatch.expression.getText() === 'args.action', 'expected browser relay action switch');
    const operations = {
      install: 'Chromium desktop extension installation',
      chill: 'Chromium desktop restart',
      'native-host': 'Chromium native messaging host',
    };
    for (const [action, operation] of Object.entries(operations)) {
      const clause = edit.one(dispatch.caseBlock.clauses.filter(node => ts.isCaseClause(node) &&
        ts.isStringLiteral(node.expression) && node.expression.text === action), `${action} relay dispatch`);
      edit.assert(clause.statements.length === 1 && ts.isReturnStatement(clause.statements[0]), `expected ${action} relay return`);
      edit.before(clause.statements[0],
        `if (${browser}) throw new Error(${JSON.stringify(`${operation} is unavailable in browser OMP. Use Linux mode.`)});`,
        '\t\t\t');
    }
  });

  transform(ca('web/read'), 'browser-web-reader', 'Reject a native web read before opening a transport.', edit => {
    importNativeCallGuard(edit, capabilityModule, ['Reader']);
    const read = edit.function('readUrl');
    const options = edit.one(read.body.statements.filter(ts.isVariableStatement).filter(statement =>
      statement.declarationList.declarations.some(decl => decl.initializer?.getText() === 'options')),
    'web reader options');
    edit.before(options, `const ReaderBackend = ${guardedNativeBinding('Reader', 'The native web reader')};`);
    const impl = edit.declaration(read, 'reader').initializer;
    edit.assert(ts.isNewExpression(impl) && impl.expression.getText() === 'Reader', 'expected native reader constructor');
    edit.replace(impl.expression, 'ReaderBackend');
  });

  transform(ca('live/controller'), 'browser-live-microphone', 'Check microphone capture before connecting when the caller has not supplied a remote SDP offer.', edit => {
    importNativeCallGuard(edit, capabilityModule, ['AudioCapture']);
    const start = edit.method('LiveSessionController', 'start');
    const activate = edit.one(start.body.statements.filter(ts.isExpressionStatement).filter(statement =>
      statement.expression.getText() === 'this.#started = true'), 'live activation assignment');
    edit.before(activate, `if (this.#sdpOffer === undefined) ${guardedNativeBinding('AudioCapture', 'Live microphone capture')};`);
  });

  transform(ca('tts/tts-worker'), 'browser-phonon-model', 'Reject native speech synthesis before downloading its model checkpoint.', edit => {
    importNativeCallGuard(edit, capabilityModule, ['PhononTts']);
    const load = edit.function('loadModel');
    const loaded = edit.declaration(load, 'loaded');
    edit.assert(loaded.initializer.getText().startsWith('ensureTtsCheckpoint('), 'expected native TTS checkpoint initialization');
    edit.before(load.body.statements[0], `${guardedNativeBinding('PhononTts', 'Local Phonon speech synthesis')};`);
  });

  transform(ca('session/power-assertion-backend'), 'browser-no-power-assertion', 'Preserve optional sleep prevention and injected implementations without attempting OS power assertion.', edit => {
    assertNativeImport(edit, ['PowerAssertion']);
    const start = edit.function('startPowerAssertion').parameters[1];
    edit.assert(ts.isFunctionTypeNode(start.type) && ts.isArrowFunction(start.initializer) &&
      start.initializer.body.getText() === 'PowerAssertion.start(options)', 'expected optional power assertion backend');
    edit.replace(start.type.type, 'PowerAssertionHandle | undefined');
    edit.replace(start.initializer.body, 'typeof PowerAssertion === "function" ? PowerAssertion.start(options) : undefined');
  });

  transform(ca('daemon/touch-client'), 'browser-no-touch-owner', 'Keep optional daemon tracking unavailable without starting a daemon or reading token paths.', edit => {
    assertNativeImport(edit, ['TouchOwner']);
    const open = edit.function('openDaemonTouch');
    edit.assert(ts.isTryStatement(open.body.statements[1]), 'expected optional daemon touch route call');
    edit.before(open.body.statements[0], 'if (typeof TouchOwner !== "function") return undefined;');
  });

  transform(ai('providers/apple-foundation-models'), 'browser-apple-model-availability', 'Report the upstream unsupported platform availability result when macOS inference is unavailable.', edit => {
    assertNativeImport(edit, ['appleFmAvailability']);
    edit.before(edit.function('getAppleFoundationModelsAvailability').body.statements[0],
      'if (typeof appleFmAvailability !== "function") return { available: false, reason: "unsupported_platform" };');
  });
}
