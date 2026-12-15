import {cpuOptions,showThreads,threadBusy,tuneCPU} from './thread-tuning.js';
import {developerPanel} from './developer-panel.js';
import {runtimeTrace} from './runtime-link.js';
import {testingBridge} from './testing-bridge.js';
import {createChatEngine} from './chat-engine.js';
import './cold-press.mjs';
import {attachActivity} from './activity.js';
import { createWebNNReport } from './webnn-benchmark-report.js';
import { completeChat, trackGeneration } from './generation.js';
import { Wllama } from '@wllama/wllama';
import { renderMessage, renderThinking } from './transcript.js';
import { models, modelSize } from './model-catalog.js';
import {bindWorkspace} from './components/workspace.ts';
import {
  GENERATION_OPTION_KEY, readGenerationOptions, savedGenerationOptions,
} from './components/generation-options.ts';
import {
  THINKING_OPTION_KEY, savedThinkingOptions, thinkingChatTemplateKwargs,
  thinkingModeFor, withThinkingMode,
} from './components/thinking-options.ts';
import {
  configurationIdentityFor, verifiedEvidenceFor,
} from './components/verified-options.ts';
import {
  browserAvailabilityText, linuxAvailabilityText,
} from './components/terminal-availability.ts';
import {
  appendTerminalBootLog, canCheckTerminalPackage,
  canCloseLinuxTerminal, canStartBrowserTerminal,
  canStartLinuxTerminal, isCurrentTerminalPackageCheck,
  terminalModeSwitch, terminalView,
} from './components/terminal-lifecycle.ts';
import {
  chatEntries, savedChatFromValue,
} from './components/chat-history.ts';
import {
  downloadProgressLabel,
} from './components/app-download-progress.ts';
import {
  effectivePlacementIdentity, ggufBlockCount, halfGpuLayerCount,
  localModelDecision, localModelLoadOptions, missingChatTemplateError,
  probeGpuPlacement, rememberHalfGpuLayers, rememberedHalfGpuLayers,
  runLocalModelLoad, webgpuAdapterError,
} from './components/local-model-load.ts';
import { isProjectEntry, projectExclusions } from './components/project-entry.ts';
import { paintCheckpoint } from './ui-checkpoint.js';
import { bindONNXSourceControls, onnxCacheKey } from './onnx-source.js';
import { hasSavedInt4Pack } from './components/int4-pack-cache.ts';
import { preparationSource } from './components/model-receipt.ts';
import {formatFP16KVProgress} from './components/webnn-pair-progress.ts';
import {
  classifyDiagnosticFailure, createDiagnosticStore,
  sanitizeDiagnosticReport,
} from './components/webnn-diagnostic-recovery.ts';
import {bindModelPreparation} from './components/model-prepare-controls.ts';
import {
  acquireGGUF, prepareGGUF,
} from './components/prepare-gguf.ts';
import './components/model-prepare-details.ts';
import './components/omp-session/trust-notice.ts';
import {ompK2LoadOptions} from './components/omp-provider/k2.ts';
import {loadTerminalBootAssets, terminalInstalled}
  from './components/terminal-boot-assets.js';
import {createTerminalScreen} from './terminal-screen.js';
import {openGuestTerminal} from './guest-terminal-transport.js';
import {
  restoreRuntime, runtimeBackendName, runtimeCapabilities, supportedRuntime,
} from './components/runtime-picker-options.ts';
import {
  backendUpdate, isOnnxBackend,
} from './components/backend-update.ts';

bindONNXSourceControls();
bindWorkspace(document, navigator.platform);

document.querySelector('#project-exclusions').textContent = projectExclusions;

const form = document.querySelector('#chat-form');
const press = form.querySelector('lw-press');
const runtimePicker = document.querySelector('webllm-runtime-picker');
const prompt = document.querySelector('#prompt');
try {
  const draft = sessionStorage.getItem('webllm-update-draft');
  if (draft !== null) {
    if (!prompt.value) prompt.value = draft;
    press.fit();
    sessionStorage.removeItem('webllm-update-draft');
  }
} catch {}
const status = document.querySelector('#status');
const output = document.querySelector('#output');
const lens = document.querySelector('#model-activity');
const modelGlass = attachActivity(lens);
const rateLabel = document.querySelector('#model-rate');
const progress = document.querySelector('#download-progress');
const button = form.querySelector('button[type="submit"]');
const terminalTab = document.querySelector('#terminal-tab');
const terminalPanel = document.querySelector('#terminal-panel');
const ompTrust = document.querySelector('#terminal-omp-trust');
const ompStop = document.querySelector('#terminal-omp-stop');
const ompHost = document.querySelector('#terminal-omp-screen');
const terminalModes = document.querySelector('#terminal-mode');
const terminalLinux = document.querySelector('#terminal-linux');
const terminalLinuxHelp = document.querySelector('.terminal-help');
const terminalMetrics = document.querySelector('#terminal-metrics');
const terminalActivity = document.querySelector('#terminal-activity');
let terminalMode = 'omp', ompScreen, ompController;
const terminalStart = document.querySelector('#terminal-start');
const terminalInstall = document.querySelector('#terminal-packages-settings');
const terminalInference = document.querySelector('#terminal-inference');
const terminalPrepare = document.querySelector('#terminal-prepare');
const terminalCancel = document.querySelector('#terminal-cancel');
const terminalDevice = document.querySelector('#terminal-device');
const modelStatus = document.querySelector('#terminal-model-status');
const terminalModelTransfer = document.querySelector("#terminal-model-transfer");
let packageState = 'checking', packageCheck = 0;
let ompModel, modelController;
const terminalFeedback = document.querySelector('#terminal-feedback');
const terminalBootPanel = document.querySelector('#terminal-boot');
const terminalBootLog = document.querySelector('#terminal-boot-log');
const generationTemperature =
  document.querySelector('#generation-temperature');
const generationTopP = document.querySelector('#generation-top-p');
const generationMaxTokens =
  document.querySelector('#generation-max-tokens');
function generationOptions() {
  return readGenerationOptions({
    temp: generationTemperature.value,
    topP: generationTopP.value,
    maxTokens: generationMaxTokens.value,
  });
}
function saveGenerationOptions() {
  try {
    localStorage.setItem(GENERATION_OPTION_KEY,
      JSON.stringify(generationOptions()));
  } catch {}
}
function loadGenerationOptions() {
  try {
    const saved = savedGenerationOptions(JSON.parse(
      localStorage.getItem(GENERATION_OPTION_KEY) ?? 'null'));
    if (saved.temp !== undefined) {
      generationTemperature.value = String(saved.temp);
    }
    if (saved.top_p !== undefined) {
      generationTopP.value = String(saved.top_p);
    }
    if (saved.max_tokens !== undefined) {
      generationMaxTokens.value = String(saved.max_tokens);
    }
  } catch {}
  updateGenerationLabels();
}
function updateGenerationLabels() {
  document.querySelector('#temperature-value').textContent =
    Number(generationTemperature.value).toFixed(2);
  document.querySelector('#top-p-value').textContent =
    Number(generationTopP.value).toFixed(2);
}
loadGenerationOptions();
for (const input of [generationTemperature, generationTopP,
    generationMaxTokens]) {
  input.addEventListener('input', () => {
    updateGenerationLabels();
    saveGenerationOptions();
    refreshVerifiedBadge();
  });
}
// Thinking mode is persisted per model+backend configuration. Absent
// means the model default; unsupported configurations never serialize.
let thinkingOptions = (() => {
  try {
    return savedThinkingOptions(JSON.parse(
      localStorage.getItem(THINKING_OPTION_KEY) ?? 'null'));
  } catch { return {}; }
})();
function saveThinkingOptions() {
  try {
    localStorage.setItem(THINKING_OPTION_KEY, JSON.stringify(thinkingOptions));
  } catch {}
}
// The badge matches the exact active configuration (model artifact,
// sampler, thinking mode, observed backend/device) against the
// shipped reviewed evidence registry. The app has no instrumented
// observation of effective placement or loaded artifact/tokenizer/
// template hashes yet, so no identity is synthesized from the
// requested selection or catalog alone: the badge stays absent
// until a producer records actual placement and loaded hashes.
// No match means no badge, in picker and header.
const headerVerifiedBadge = document.querySelector('#model-verified');
function refreshVerifiedBadge() {
  const identity = configurationIdentityFor(runtime.model, {
    thinkingMode: thinkingModeFor(thinkingOptions,
      runtime.model.id, runtime.backend),
    sampler: { ...generationOptions(), seed: 42 },
  });
  const evidence = identity ? verifiedEvidenceFor(identity) : undefined;
  runtimePicker.verifiedEvidence = evidence;
  headerVerifiedBadge.evidence = evidence;
}
const terminalModelId = '0.9B/1B-Q4_K_M';
const terminalStop = document.querySelector('#terminal-stop');
const terminalClear = document.querySelector('#terminal-clear');
const terminalHost = document.querySelector('#terminal-screen');
const terminalProject = document.querySelector('#terminal-project');
let terminalVisible = false, terminalSession, terminalScreen, terminalController, terminalBoot;
const terminalAvailability = document.querySelector('#terminal-availability');
const browserOmpWorkerVersion =
  typeof __BROWSER_OMP_WORKER_VERSION__ === 'undefined' ? null :
    __BROWSER_OMP_WORKER_VERSION__;
const folderPickerSupported = window.isSecureContext &&
  typeof window.showDirectoryPicker === 'function';
const browserOmpSupported = folderPickerSupported && crossOriginIsolated &&
  navigator.serviceWorker && WebAssembly.validate(
    Uint8Array.of(0, 97, 115, 109, 1, 0, 0, 0, 5, 3, 1, 4, 0)) &&
  Boolean(browserOmpWorkerVersion);
const terminalSupported = folderPickerSupported &&
  typeof CompressionStream === 'function';
// A published capability does not imply the guest files are on this device.
const ompCapabilities = typeof __OMP_CAPABILITIES__ === 'undefined' ?
  null : __OMP_CAPABILITIES__;
const terminalPublished = terminalSupported &&
  ompCapabilities?.version === 'omp-read-1' && ompCapabilities.terminal === true;
const stop = document.querySelector('#stop-chat');
const newChat = document.querySelector('#new-chat');
const transcript = document.querySelector('#conversation');
const thinkingMount = document.querySelector('#composer-thinking');
const folderStatus = document.querySelector('#folder-status');
const projectSummary = document.querySelector('#project-summary');
const chatHeading = document.querySelector('#chat-heading');
const emptyChat = document.querySelector('#empty-chat');
const storageKey = 'k2-horizon-chat-v1';
const metrics = document.querySelector('#generation-metrics');
const activity = document.querySelector('#generation-activity');
let tracking;
let request;
let stopPairedBenchmark;
let projectDirectory;
let openingFolder = false;
let savedChat;
try {
  savedChat = savedChatFromValue(
    JSON.parse(localStorage.getItem(storageKey) || '[]'));
} catch {
  savedChat = { messages: [], entries: undefined };
}
let messages = savedChat.messages;
let entries = chatEntries(savedChat);

const historyView = transcript.parentElement;
function followingTranscript() {
  return historyView.scrollHeight - historyView.clientHeight
    - historyView.scrollTop <= 1;
}

function addMessage(entry) {
  if (!entry || ((entry.role === 'user' || entry.role === 'assistant') &&
      (typeof entry.content !== 'string' || !entry.content))) return;
  emptyChat.hidden = true;
  const follow = followingTranscript();
  const article = renderMessage(entry);
  transcript.append(article);
  if (follow) historyView.scrollTop = historyView.scrollHeight;
  return article;
}

function appendMessage(entry) {
  entries.push(entry);
  const article = addMessage(entry);
  persistChat();
  return article;
}

function persistChat() {
  try { localStorage.setItem(storageKey, JSON.stringify({ messages, entries })); } catch {}
}

for (const entry of entries) addMessage(entry);

function stopModelWork() {
  if (!request || request.signal.aborted) return;
  request.abort();
  if (stopPairedBenchmark) {
    stopPairedBenchmark();
    return;
  }
  stop.disabled = true;
  press.setAttribute('stopping', '');
  press.reset();
  setStatus('Stopping…');
}
stop.addEventListener('click', stopModelWork);
newChat.addEventListener('click', () => {
  messages = [];
  entries = [];
  transcript.replaceChildren();
  thinkingMount.replaceChildren();
  emptyChat.hidden = false;
  output.textContent = '';
  persistChat();
  placeFeedback(chatFeedback);
  setStatus('');
  metrics.textContent = rateLabel.textContent = '';
  activity.hidden = true;
});

terminalProject.addEventListener('click', async () => {
  if (request || openingFolder || terminalProject.hidden) return;
  openingFolder = true;
  updateTerminalEligibility();
  try {
    const selected = await window.showDirectoryPicker({ mode: 'read' });
    if (selected.name && !isProjectEntry(selected.name)) {
      throw new Error('Choose a project folder outside the excluded paths. ' + projectExclusions);
    }
    clearBrowserTerminal();
    projectDirectory = selected;
    projectSummary.textContent = selected.name || 'Folder open';
    terminalProject.textContent = 'Change project folder';
    delete folderStatus.dataset.error;
    folderStatus.textContent = 'Project open · ' + projectSummary.textContent;
  } catch (error) {
    if (error.name !== 'AbortError') {
      folderStatus.dataset.error = '';
      folderStatus.textContent = error.message;
    }
  } finally {
    openingFolder = false;
    updateTerminalEligibility();
  }
});

let engine;
let loadedModel;
let onnx;

function setStatus(message, error = false, receipt) {
  progress.hidden = true;
  if (receipt) status.dataset.receipt = receipt;
  else delete status.dataset.receipt;
  status.toggleAttribute('data-error', error);
  status.textContent = message;

  tracking?.phase(message);
}

// Two frame callbacks leave a paint opportunity between the status change and
// work that can occupy the UI thread. A suspended/throttled tab must not hang.
async function showModelPhase(message, signal) {
  signal.throwIfAborted();
  setStatus(message);
  await paintCheckpoint(signal);
}

function renderDownload(label, bar, action, { loaded = 0, total = 0 }) {
  bar.hidden = false;
  const { percent, text } = downloadProgressLabel(action, loaded, total);
  if (percent === undefined) bar.removeAttribute('value');
  else bar.value = percent;
  if (label.textContent !== text) label.textContent = text;
}
function showDownload(event, action) {
  if (request?.signal.aborted) return;
  modelGlass.transfer(event);
  const rail = progress.parentElement;
  const previous = !progress.hidden && progress.hasAttribute('value') ? progress.value : null;
  delete status.dataset.receipt;
  renderDownload(status, progress,
    action || event.action || (runtime?.model.id === 'k2-onnx-int4' ? 'Preparing INT4 model' : 'Downloading model'), event);
  const measured = progress.hasAttribute('value');
  rail.toggleAttribute('data-flow', measured && previous !== null && progress.value >= previous);
  rail.style.setProperty('--transferred', measured ? progress.value / 100 : 0);
}

function onModelStatus(message) {
  if (!request?.signal.aborted) setStatus(message);
}

function showGuestProgress(detail) {
  tracking?.record(detail.kind, detail.label, detail.value);
  if (detail.kind === 'phase') {
    status.textContent = detail.label;
    delete status.dataset.receipt;
  } else if (detail.kind === 'call') {
    status.textContent = 'Running ' + detail.label;
    status.dataset.receipt = 'tool';
  } else if (detail.kind === 'result') {
    status.textContent = detail.label + ' complete.';
    delete status.dataset.receipt;
  }
}
function generationProgress(data) {
  if (request?.signal.aborted) return;
  modelGlass.update(data);
  tracking?.update(data);
  if (data.phase && status.textContent !== data.phase) status.textContent = data.phase;
  if (typeof data.text !== 'string' || data.text === output.textContent) return;
  const follow = followingTranscript();
  output.textContent = data.text;
  if (follow) historyView.scrollTop = historyView.scrollHeight;
}

const modelPreferenceKey = 'k2-horizon-model-v1';
const browserCapabilities = runtimeCapabilities(navigator);
const isONNX = isOnnxBackend;
const modelHint = document.querySelector('#onnx-model');
const runtimeFallback = document.querySelector('#runtime-fallback');
const onnxSourcePanel = document.querySelector('#onnx-source-panel');
const onnxSourceMode = document.querySelector('#onnx-source');
const ggufTransportMode = document.querySelector('#gguf-transport');
const ggufAction = transport => transport === 'xet' ? 'Trying native Xet'
  : transport === 'http-fallback' ? 'Downloading via HTTP fallback'
  : 'Downloading via HTTP';
const int4SourcePanel = document.querySelector('#int4-source-panel');
const int4PackStatus = document.querySelector('#int4-pack-status');
const checkInt4Pack = document.querySelector('#check-int4-pack');
const feedback = status.parentElement;
const chatFeedback = document.querySelector('#chat-feedback');
function placeFeedback(destination) {
  if (feedback.parentElement !== destination) {
    setStatus('');
    destination.append(feedback);
  }
}
function selectedModelSource(entry, mode) {
  return entry.url ? 'Hugging Face' : preparationSource(
    entry.id === 'k2-onnx-int4', mode, document.querySelector('#onnx-mirror').value);
}
runtimePicker.catalog = models;
runtimePicker.capabilities = browserCapabilities;

let savedPreference = null;
try { savedPreference = localStorage.getItem(modelPreferenceKey); } catch {}
let runtime;

function updateInt4SourcePanel() {
  int4SourcePanel.hidden = runtime.model.id !== 'k2-onnx-int4' ||
    onnxSourceMode.value !== 'public';
  if (int4SourcePanel.hidden) int4SourcePanel.open = false;
}

let packCheck = 0;
async function refreshSavedInt4Pack() {
  const check = ++packCheck;
  int4PackStatus.textContent = 'Checking model cache on this device…';
  let message;
  try {
    message = await hasSavedInt4Pack(onnxCacheKey)
      ? 'Complete INT4 pack found in this browser.'
      : 'No complete INT4 pack found in this browser.';
  } catch {
    message = 'Could not check the saved INT4 pack.';
  }
  if (check === packCheck) int4PackStatus.textContent = message;
}
int4SourcePanel.addEventListener('toggle', () => {
  if (int4SourcePanel.open) void refreshSavedInt4Pack();
});
checkInt4Pack.addEventListener('click', refreshSavedInt4Pack);
function updateReceipt() {
  const entry = runtime.model;
  const int4 = entry.id === 'k2-onnx-int4';
  const mode = onnxSourceMode.value;
  document.querySelector('#folder-requirement').hidden =
    mode !== 'drive' && mode !== 'local';
  const source = selectedModelSource(entry, mode);
  const compatible = entry.url ? 'GGUF CPU / WebGPU' : int4 ? 'WebNN only'
    : 'WebNN / experimental ONNX CPU (may exceed Wasm memory)';
  modelHint.textContent = `${entry.name} · ${modelSize(entry.bytes)} · ` +
    `${source} · ${compatible} · ${entry.contextTokens.toLocaleString()} ` +
    'token context.';
  onnxSourceMode.options[0].text = int4 ? 'Automatic (verified INT4 pack)' : 'Hugging Face';
  const convert = onnxSourceMode.querySelector('[value="convert"]');
  convert.hidden = !int4 && mode !== 'convert';
  convert.text = int4 ? 'Hugging Face · INT4 conversion (2.16 GB)'
    : 'Hugging Face FP16';
}
onnxSourceMode.addEventListener('change', () => {
  updateInt4SourcePanel();
  updateReceipt();
});
document.querySelector('#onnx-mirror').addEventListener('input', updateReceipt);
int4SourcePanel.addEventListener('pack-source-saved', updateReceipt);

async function checkTerminalPackage() {
  if (!canCheckTerminalPackage({
    mode: terminalMode, visible: terminalVisible,
    published: terminalPublished,
  })) return;
  const check = ++packageCheck;
  packageState = 'checking';
  updateTerminalEligibility();
  try {
    const installed = await terminalInstalled();
    if (!isCurrentTerminalPackageCheck(check, packageCheck)) return;
    packageState = installed ? 'ready' : 'missing';
  } catch {
    if (!isCurrentTerminalPackageCheck(check, packageCheck)) return;
    packageState = 'error';
  }
  updateTerminalEligibility();
}
document.addEventListener('terminal-package-change', checkTerminalPackage);

function updateTerminalEligibility() {
  const view = terminalView({
    mode: terminalMode, published: terminalPublished, packageState,
    browserOmpSupported, idle: terminalStop.hidden, openingFolder,
    hasRequest: Boolean(request),
    hasProjectDirectory: Boolean(projectDirectory),
    hasOmpModel: Boolean(ompModel),
    hasModelController: Boolean(modelController),
    hasOmpController: Boolean(ompController),
    hasOmpScreen: Boolean(ompScreen),
  });
  const {browser, canUse} = view;
  document.querySelector('#omp-profile-label').hidden = !browser;
  document.querySelector('#omp-profile').disabled = view.modesDisabled;
  ompTrust.hidden = view.trustHidden;
  ompStop.hidden = view.ompStopHidden;
  ompHost.hidden = view.ompHostHidden;
  terminalLinux.hidden = terminalLinuxHelp.hidden = view.linuxHidden;
  terminalStart.hidden = view.startHidden;
  terminalInstall.hidden = view.installHidden;
  terminalInference.hidden = terminalProject.hidden = projectSummary.hidden =
    view.inferenceHidden;
  terminalModes.disabled = view.modesDisabled;
  terminalProject.disabled = view.projectDisabled;
  terminalStart.disabled = view.startDisabled;
  terminalPrepare.disabled = terminalDevice.disabled =
    view.prepareDisabled;
  const availability = browser ? browserAvailabilityText({
    canUse,
    hasWorkerVersion: Boolean(browserOmpWorkerVersion),
  }) : linuxAvailabilityText({
    supported: terminalSupported,
    published: terminalPublished,
    packageState,
  });
  if (terminalAvailability.textContent !== availability) {
    terminalAvailability.textContent = availability;
  }
}

function updateBackend(selection, changed) {
  const update = backendUpdate(models, selection, changed);
  if (!update) return;
  runtime = { model: update.entry, backend: selection.backend };
  // ONNX generation samples greedily and takes no temp/top_p, so the
  // live controls would silently do nothing there; disable them.
  for (const input of [generationTemperature, generationTopP,
      generationMaxTokens]) {
    input.disabled = update.generationDisabled;
  }
  showThreads(update.entry, selection.backend);
  runtimePicker.preference = selection;
  runtimePicker.thinking = thinkingModeFor(thinkingOptions,
    selection.model, selection.backend);
  refreshVerifiedBadge();
  onnxSourcePanel.hidden = update.onnxPanelHidden;
  updateInt4SourcePanel();
  document.querySelector('#model-name').textContent = update.entry.name;
  document.querySelector('#model-runtime').textContent =
    runtimeBackendName(selection.backend);
  prompt.placeholder = 'Message ' + update.entry.name.split(' ')[0] + '…';
  updateReceipt();
  updateTerminalEligibility();
  if (update.preference !== undefined) {
    runtimeFallback.hidden = true;
    preparation.clear();
    try { localStorage.setItem(modelPreferenceKey, update.preference); } catch {}
  }
}
runtimePicker.addEventListener('runtime-picker-change', event => {
  if (runtimePicker.disabled) return;
  const selection = supportedRuntime(models, event.detail, browserCapabilities);
  if (selection) updateBackend(selection, true);
});
runtimePicker.addEventListener('thinking-change', event => {
  if (runtimePicker.disabled) return;
  const mode = event.detail;
  if (mode !== 'default' && mode !== 'on' && mode !== 'off') return;
  thinkingOptions = withThinkingMode(thinkingOptions,
    runtime.model.id, runtime.backend, mode);
  saveThinkingOptions();
  runtimePicker.thinking = mode;
  refreshVerifiedBadge();
});
const restored = restoreRuntime(models, savedPreference, browserCapabilities);
updateBackend(restored.selection);
runtimeFallback.textContent = restored.notice;
runtimeFallback.hidden = restored.notice === null;

function draftText() {
  return prompt.value.trim();
}

function syncFacet() {
  const ready = !button.disabled && !terminalVisible && draftText();
  press.dataset.facet = ready ? 'ember' : 'silver';
}
prompt.addEventListener('input', syncFacet);
window.addEventListener('pageshow', syncFacet);
syncFacet();

function setModelBusy(busy) {
  threadBusy(busy);
  runtimePicker.disabled = button.disabled = newChat.disabled = busy;
  terminalTab.disabled = busy && !terminalController && !ompController;
  updateTerminalEligibility();
  onnxSourcePanel.inert = busy;
  ggufTransportMode.disabled = busy;
  press.toggleAttribute('busy', busy);
  press.removeAttribute('stopping');
  syncFacet();
  stop.disabled = !busy;
  preparation.setBusy(busy);
}

function modelFailure(error, signal) {
  setStatus(signal.aborted ? 'Stopped.' : error?.message || String(error), !signal.aborted);
}

async function cacheGGUF(instance, entry, signal, reportTransfer, note) {
  await showModelPhase('Checking model cache…', signal);
  try {
    let action;
    return await acquireGGUF(instance.modelManager, entry, signal, loaded => {
      if (loaded < entry.bytes) reportTransfer({ loaded, total: entry.bytes }, action);
    }, {
      preferXet: ggufTransportMode.value === 'xet',
      note,
      onTransport(transport) {
        action = ggufAction(transport);
        reportTransfer({ loaded: 0, total: entry.bytes }, action);
      },
    });
  } catch (error) {
    if (error instanceof TypeError && !signal.aborted) {
      throw new Error(`Could not download ${entry.name}. Check your connection to Hugging Face and retry.`, { cause: error });
    }
    throw error;
  }
}

const chatWasmURL = new URL('./runtime/wasm/wllama.wasm',document.baseURI).href;

function ggufEngine() {
  return engine ??= createChatEngine(chatWasmURL);
}

const preparation = bindModelPreparation(document, {
  acquire() {
    if (request || openingFolder) return;
    return request = new AbortController();
  },
  release(owner) {
    if (request === owner) request = undefined;
  },
  setBusy(busy) {
    if (busy) modelGlass.begin();
    else modelGlass.reset();
    setModelBusy(busy);
  },
  transfer(progress) {
    modelGlass.transfer(progress ?? {});
  },
  select() {
    const { model: entry, backend: device } = runtime;
    const useONNX = isONNX(device);
    return {
      model: entry.name,
      runtime: runtimeBackendName(device),
      source: selectedModelSource(entry, onnxSourceMode.value),
      initial: useONNX ? 'Opening ONNX model preparation'
        : 'Checking saved GGUF files',
      async execute(run, signal) {
        const trace = runtimeTrace(debugLink?.report, 'prepare', entry.id, device);
        try {
          // Ask for eviction protection only on an explicit download action.
          void navigator.storage?.persist?.().catch(() => {});
          await paintCheckpoint(signal);
          if (useONNX) {
            const { prepareONNX } = await import('./onnx-stage.js');
            signal.throwIfAborted();
            await prepareONNX(run, signal, entry.id, trace?.note);
          } else {
            await prepareGGUF(ggufEngine().modelManager, entry.url, signal, run,
              undefined, {
                expectedBytes: entry.bytes, xet: entry.xet,
                preferXet: ggufTransportMode.value === 'xet',
                note: trace?.note,
              });
            if (device === 'cpu') {
              if (loadedModel && engine) {
                await engine.exit();
                engine = undefined;
                loadedModel = undefined;
              }
              await tuneCPU(entry,signal,localModelLoadOptions(entry,device));
            }
          }
          trace?.finish(signal);
        } catch (error) {
          trace?.finish(signal, error, true);
          throw error;
        }
      },
      after() {
        if (entry.id === 'k2-onnx-int4' && int4SourcePanel.open) {
          void refreshSavedInt4Pack();
        }
      },
    };
  },
});

onnxSourceMode.addEventListener('change', preparation.clear);
document.querySelector('#onnx-mirror')
  .addEventListener('input', preparation.clear);
document.querySelector('#onnx-folder')
  .addEventListener('change', preparation.clear);
int4SourcePanel.addEventListener('pack-source-saved', preparation.clear);

const benchmarkRun = document.querySelector('#run-webnn-benchmark');
const benchmarkMode = document.querySelector('#webnn-test');
const benchmarkStop = document.querySelector('#stop-webnn-benchmark');
const benchmarkStatus = document.querySelector('#webnn-benchmark-status');
const benchmarkExport = document.querySelector('#webnn-benchmark-export');
let benchmarkJSON = '';
// Interrupted paired diagnostics persist a sanitized partial report so a
// reload still offers the export; raw error text never enters storage.
const diagnosticStore = createDiagnosticStore((() => {
  try { return localStorage; } catch {
    return {getItem: () => null, setItem: () => {}, removeItem: () => {}};
  }
})());
const recoveredDiagnostic = diagnosticStore.load();
if (recoveredDiagnostic) {
  benchmarkJSON = JSON.stringify(recoveredDiagnostic, null, 2);
  if (benchmarkExport) benchmarkExport.hidden = false;
  if (benchmarkStatus) {
    const stage = recoveredDiagnostic.lastStartedStage ?? 'unknown';
    const outcome = recoveredDiagnostic.outcome ?? 'unknown';
    const arms = recoveredDiagnostic.completedArms.length;
    benchmarkStatus.textContent =
      `Recovered an earlier diagnostic (stage: ${stage}, outcome: ${outcome}, ` +
      `completed arms: ${arms.toString()}). Download JSON has the saved results.`;
  }
}
benchmarkStop?.addEventListener('click', () => {
  stopModelWork();
  if (stopPairedBenchmark) return;
  benchmarkStop.disabled = true;
  benchmarkStatus.textContent = 'Stopping after the current runtime operation…';
});
benchmarkRun?.addEventListener('click', async () => {
  if (request || openingFolder) return;
  const preset = runtime.model.id;
  const selectedBackend = runtime.backend;
  const mode = benchmarkMode.value;
  const paired = mode === 'host' || mode === 'resident';
  if (paired && (preset !== 'k2-onnx' || selectedBackend !== 'webnn')) {
    benchmarkStatus.textContent = 'Choose a prepared FP16 model with WebNN.';
    return;
  }
  if (!['k2-onnx','k2-onnx-int4'].includes(preset) ||
      !isONNX(selectedBackend)) {
    benchmarkStatus.textContent = 'Choose K2 Horizon 0.9B FP16 with ' +
      'ONNX CPU or WebNN, or choose INT4 with WebNN in Settings.';
    return;
  }
  request = new AbortController();
  const {signal} = request;
  const trace = runtimeTrace(debugLink?.report, 'benchmark', preset, selectedBackend);
  const reverse = mode === 'resident';
  const startedAt = paired ? performance.now() : 0;
  let pairProgress = !paired ? undefined : {
    order: reverse ? ['resident', 'host'] : ['host', 'resident'],
  };
  let pairText;
  const updatePair = progress => {
    pairProgress = {...pairProgress, ...progress,
      elapsedMs: performance.now() - startedAt};
    const text = formatFP16KVProgress(pairProgress);
    if (text !== pairText) {
      benchmarkStatus.textContent = text;
      pairText = text;
    }
    try {
      diagnosticStore.save({...kv, outcome: 'running', mode, preset});
    } catch { /* recovery state is best-effort */ }
  };
  stopPairedBenchmark = paired ? () => {
    updatePair({phase:'stopping'});
    benchmarkStop.disabled = true;
  } : undefined;
  benchmarkRun.disabled = true;
  benchmarkMode.disabled = true;
  benchmarkStop.hidden = false;
  benchmarkStop.disabled = false;
  benchmarkExport.hidden = true;
  benchmarkStop.focus({preventScroll:true});
  setModelBusy(true);
  const report = createWebNNReport(
    document.querySelector('meta[name="offline-release"]')?.content,
    navigator.userAgent, preset, selectedBackend);
  let handoff, result, benchmarkError, launched = false, outcome = 'failed';
  const kv = {requestedProvider:'webnn', requestedDevice:'npu', mode,
    preset, decision:'insufficient measurements',
    timingBasis:'Awaited session.run; excludes setup, prefill and warmup.',
    outputBasis:'Host-visible output bytes, not bytes transferred.',
    deviceBasis:'Dispatch graph devices only; absent evidence is unknown.'};
  const update = message => { if(!signal.aborted) benchmarkStatus.textContent = message; };
  try {
    if (paired) {
      updatePair({phase:'preflight'});
      const check = await (onnx ??= await import('./onnx.js'))
        .preflightFP16KV(signal);
      kv.preflight = check;
      diagnosticStore.save({...kv, outcome: 'running', mode, preset});
      const failedStage = check.stages.find(stage => stage.status === 'fail');
      if (failedStage) {
        throw new Error(`Preflight failed at ${failedStage.id} ` +
          `(${failedStage.code}).`);
      }
    }
    else update('Checking saved model files and runtime…');
    onnx ??= await import('./onnx.js');
    await engine?.exit();
    engine = undefined;
    loadedModel = undefined;
    if (paired) {
      await onnx.runFP16KV(reverse, signal, updatePair, () => {
        benchmarkRun.dispatchEvent(new Event('webllm:diagnostic-handoff',
          {bubbles:true}));
      }, kv);
      outcome = 'complete';
      updatePair({phase:'complete',
        detail:kv.decision + '. Copy or download results.'});
      return;
    }
    handoff = await onnx.preflightWebNNBenchmark(preset, signal, update,
      event => report.record(event), selectedBackend);
    result = handoff.setup;
    signal.throwIfAborted();
    launched = true;
    benchmarkRun.dispatchEvent(new Event('webllm:diagnostic-handoff', {bubbles:true}));
    update('Running locally · 32 prompt tokens, then eight decode steps…');
    result = await onnx.runWebNNBenchmark(handoff, signal, update, event => {
      report.record(event);
      if (trace && event.run?.devices) {
        for (const device of event.run.devices) trace.observe(device);
      }
      if (event.prompt?.processed > 0 && !event.tokens) update('Processing prompt · '+event.prompt.processed+' / 32');
      if(event.run?.stage==='Decode' && event.tokens>1) update('Measuring decode · '+(event.tokens-1)+' / 8');
    });
    outcome = 'complete';
    update('Benchmark complete. Copy or download your local results.');
  } catch(error) {
    outcome = signal.aborted ? 'stopped' : 'failed';
    benchmarkError = error;
    if (paired) {
      kv.error = typeof error?.message === 'string' ?
        error.message : String(error);
      kv.errorCode ??= classifyDiagnosticFailure(error,
        {aborted: signal.aborted}).errorCode;
      if (kv.errorCode === 'unsupported') outcome = 'unsupported';
      updatePair(signal.aborted ? {phase:'stopped'} :
        {phase:'failed', detail:kv.error});
      return;
    }
    const allocation = selectedBackend === 'onnx-cpu' &&
      onnx?.classifyONNXFailure(error).failure === 'allocation';
    benchmarkStatus.textContent = signal.aborted ? 'Benchmark stopped.'
      : allocation
        ? 'ONNX CPU ran out of runtime memory. No fallback ran. ' +
          'You can copy the available diagnostics.'
        : launched
          ? 'ONNX did not complete the benchmark. You can still copy timings.'
          : error.message;
  } finally {
    handoff?.close();
    if (trace) {
      const data = result?.instrumentationSnapshot;
      trace.observe(data?.observedDevice);
      for (const arm of [kv.host, kv.resident]) {
        for (const sample of arm?.samples ?? []) {
          for (const device of sample.dispatch?.devices ?? []) trace.observe(device);
        }
        for (const device of arm?.unsupported?.dispatch?.devices ?? []) trace.observe(device);
      }
      const summary = {};
      const host = kv.host?.medianMs, resident = kv.resident?.medianMs;
      const decode = data?.steady?.medianMs;
      if (Number.isFinite(host)) summary.hostDecodeMs = Math.round(host);
      if (Number.isFinite(resident)) summary.residentDecodeMs = Math.round(resident);
      if (Number.isFinite(decode)) summary.decodeMs = Math.round(decode);
      trace.finish(signal, benchmarkError, outcome !== 'complete', summary);
    }
    if (paired || launched) {
      if (paired) {
        diagnosticStore.save({...kv, outcome, mode, preset});
      }
      const data = paired ?
        sanitizeDiagnosticReport({...kv, outcome, mode, preset}) :
        report.toJSON(result, outcome);
      benchmarkJSON = JSON.stringify(data ?? {...kv, outcome}, null, 2);
      benchmarkExport.hidden = false;
    }
    request = undefined;
    stopPairedBenchmark = undefined;
    setModelBusy(false);
    const restoreFocus = document.activeElement===benchmarkStop;
    benchmarkStop.hidden = true;
    benchmarkRun.disabled = false;
    benchmarkMode.disabled = false;
    if (restoreFocus) benchmarkRun.focus({preventScroll:true});
  }
});
document.querySelector('#copy-webnn-benchmark')?.addEventListener('click', async () => {
  try { await navigator.clipboard.writeText(benchmarkJSON); benchmarkStatus.textContent='Results copied.'; }
  catch { benchmarkStatus.textContent='Could not copy. Use Download JSON instead.'; }
});
document.querySelector('#save-webnn-benchmark')?.addEventListener('click', () => {
  const url = URL.createObjectURL(new Blob([benchmarkJSON],{type:'application/json'}));
  const link = document.createElement('a');
  link.href=url;
  link.download='webnn-benchmark.json';
  link.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
});

// Local benchmark loop: the collector client is imported only when the
// person explicitly connects, so normal use makes no collector requests.
const loopStatus = document.querySelector('#loop-status');
const loopStop = document.querySelector('#loop-stop');
let loopRunner, debugLink, connecting = false;
const panel = developerPanel(()=>debugLink);
testingBridge(document.querySelector('#testing-bridge'), async (plan, signal) => {
  if (request || openingFolder || modelController || ompModel || engine?.isModelLoaded() || onnx?.hasResidentONNX())
    return {version:1, error:'busy-or-model-resident'};
  if (navigator.deviceMemory > 0 && navigator.deviceMemory < 4)
    return {version:1,error:'device-memory-floor'};
  const owner = request = new AbortController();
  try {
    const {runInferenceInWorker} = await import('./testing-inference-client.js');
    return await runInferenceInWorker(plan,AbortSignal.any([signal,owner.signal]),chatWasmURL);
  } finally {
    if (request === owner) request = undefined;
  }
});
function stageLog(code, start) {
  if (debugLink) debugLink.log(code, start);
  else panel.record(code, start === undefined ? 0 :
    Math.round(performance.now()-start), 'Local');
}
loopStop?.addEventListener('click', () => {
  panel.session(false);
  debugLink?.stop();
  debugLink = undefined;
  loopRunner?.stop();
  loopRunner = undefined;
  loopStop.hidden = true;
  document.querySelector('#loop-connect').hidden = false;
  if (loopStatus) loopStatus.textContent = 'Disconnected.';
});
const loopConnect = document.querySelector('#loop-connect');
loopConnect?.addEventListener('click', async () => {
  if (loopRunner || connecting) return;
  const baseUrl = document.querySelector('#loop-url')?.value.trim();
  const token = document.querySelector('#loop-token')?.value ?? '';
  if (!baseUrl || !token) {
    if (loopStatus) loopStatus.textContent = 'Enter the collector URL and pairing token.';
    return;
  }
  connecting = loopConnect.disabled = true;
  const lan = document.querySelector('#loop-lan').checked;
  const shareRuntime = lan && document.querySelector('#loop-runtime').checked;
  panel.session(true);
  try {
    if (lan) {
      const {lanDebug} = await import('./lan-debug.js');
      const link = await lanDebug(baseUrl, token, loopStatus, panel, shareRuntime);
      if (loopRunner) { link.stop(); return; }
      debugLink = loopRunner = link;
      loopStop.hidden = false;
      document.querySelector('#loop-connect').hidden = true;
      document.querySelector('#loop-token').value = '';
      loopStatus.textContent = 'Pairing LAN diagnostics…';
      void link.start();
      return;
    }
    const {createRunner} = await import('./benchmark-loop-client.js');
    const handlers = {
      ping: async () => ({status: 'complete', metrics: {ok: 1}}),
      'synthetic-roundtrip': async (params, {signal} = {}) => {
        if (!navigator.ml || !globalThis.MLGraphBuilder) {
          return {status: 'unsupported', errorCode: 'webnn-unavailable', metrics: {}};
        }
        const experiment = await import('./webnn-roundtrip-experiment.js');
        const context = await navigator.ml.createContext({deviceType: 'npu'});
        try {
          const synthetic = experiment.createSyntheticWebNNRunner({
            context, MLGraphBuilder: globalThis.MLGraphBuilder});
          const iterations = params.iterations ?? 8;
          const result = await experiment.runPairedExperiment({
            sizes: params.sizes, repetitions: params.repetitions ?? 5,
            warmup: params.warmup ?? 2, signal,
            runHost: size => synthetic.runHost(size, {iterations}),
            runResident: size => synthetic.runResident(size, {iterations}),
          });
          if (signal?.aborted) {
            const error = new Error('synthetic roundtrip aborted');
            error.name = 'AbortError';
            throw error;
          }
          const metrics = {};
          for (const entry of result.sizes) {
            const prefix = 's' + entry.size;
            if (entry.stats.medianHostMs !== null) {
              metrics[prefix + 'MedianHostMs'] = entry.stats.medianHostMs;
              metrics[prefix + 'MedianResidentMs'] = entry.stats.medianResidentMs;
              metrics[prefix + 'MedianDeltaMs'] = entry.stats.medianDeltaMs;
              metrics[prefix + 'Pairs'] = entry.stats.count;
            }
            if (entry.logicalBytesPerRun) {
              metrics[prefix + 'LogicalBytesPerRun'] = entry.logicalBytesPerRun;
            }
          }
          if (result.decision === 'invalid-output') {
            return {status: 'failed', errorCode: 'invalid-output', metrics};
          }
          if (!result.valid) {
            return {status: 'unsupported', errorCode: 'unsupported-device-route', metrics};
          }
          return {status: 'complete', metrics};
        } finally { context.destroy?.(); }
      },
      'fixed-benchmark': async (_params, {signal}) => {
        const preset = runtime.model.id;
        const backend = runtime.backend;
        if (!['k2-onnx', 'k2-onnx-int4'].includes(preset) || !isONNX(backend)) {
          return {status: 'failed', errorCode: 'runner-error', metrics: {}};
        }
        onnx ??= await import('./onnx.js');
        const report = createWebNNReport(
          document.querySelector('meta[name="offline-release"]')?.content,
          navigator.userAgent, preset, backend);
        const handoff = await onnx.preflightWebNNBenchmark(preset, signal,
          () => {}, event => report.record(event), backend);
        try {
          const result = await onnx.runWebNNBenchmark(handoff, signal,
            () => {}, event => report.record(event));
          const data = report.toJSON(result, 'complete');
          const decode = [...data.runs].reverse()
            .find(run => run.steady?.medianMs !== undefined);
          const metrics = {};
          if (decode) metrics.decodeMedianMs = decode.steady.medianMs;
          if (data.instrumentation?.coldMs !== null &&
              data.instrumentation?.coldMs !== undefined) {
            metrics.coldMs = data.instrumentation.coldMs;
          }
          return {status: 'complete', metrics};
        } finally { handoff.close(); }
      },
    };
    const {pairedDebug} = await import('./paired-debug.js');
    if (loopRunner) return;
    const link = pairedDebug(baseUrl, token, loopStatus, undefined, panel);
    loopRunner = createRunner({baseUrl, token, handlers,
      onContact: link.contact, onUnavailable: panel.unavailable,
      onStatus: text => { if (loopStatus) loopStatus.textContent = text; }});
    debugLink = link;
    loopRunner.setRecoverConsent(
      document.querySelector('#loop-recover')?.checked === true);
    loopStop.hidden = false;
    document.querySelector('#loop-connect').hidden = true;
    if (loopStatus) loopStatus.textContent = 'Benchmark runner running…';
    void loopRunner.start().catch(() => {});
  } catch {
    panel.session(false);
    if (loopStatus) loopStatus.textContent = 'Could not start pairing. Check the address and key format.';
  } finally {
    connecting = loopConnect.disabled = false;
  }
});

async function loadLocalModel(entry, device, signal, reportTransfer, trace) {
  // Guided placement probe (no picker control): ?gpu_layers=half|max|N.
  // Legacy loading stays the default when the parameter is absent or max.
  const probe = probeGpuPlacement(location.search);
  if (probe.kind !== 'legacy' && device !== 'gpu') {
    throw new Error('Explicit GPU layer probe requires the WebGPU ' +
      'backend. No fallback ran.');
  }
  let gpuLayers = probe.kind === 'layers' ? probe.count : undefined;
  await onnx?.releaseONNX();
  const adapterError = webgpuAdapterError(device,
    device !== 'gpu' || Boolean(await navigator.gpu?.requestAdapter()));
  if (adapterError !== null) throw new Error(adapterError);

  let precached;
  if (probe.kind === 'half') {
    // A derived count validated earlier this page for this entry
    // is reused as a scalar, so an unchanged loaded instance skips
    // OPFS/cache/open/scan entirely. Only a miss validates the cache
    // before load, then remembers the derived count per entry id.
    const remembered = rememberedHalfGpuLayers(entry.id);
    if (remembered !== undefined) {
      gpuLayers = remembered;
    } else {
      precached = await cacheGGUF(ggufEngine(), entry, signal, reportTransfer, trace?.note);
      signal.throwIfAborted();
      try {
        const shards = await precached.open();
        const first = shards[0];
        if (!first) {
          throw new Error('the cached model has no readable first shard');
        }
        gpuLayers = halfGpuLayerCount(await ggufBlockCount(first));
      } catch (error) {
        throw new Error(`Half offload unsupported for ${entry.name}: ` +
          `${error.message} No fallback ran.`, { cause: error });
      }
      rememberHalfGpuLayers(entry.id, gpuLayers);
    }
  }
  const cpu = device === 'cpu' ? cpuOptions(entry) : {};
  const identity = effectivePlacementIdentity(entry, device, gpuLayers) +
    (cpu.n_threads ? '/threads=' + cpu.n_threads : '');
  const decision = localModelDecision(loadedModel, device, entry.id, identity);
  setStatus(decision.statusText);
  if (!decision.needsLoad) trace?.note('cache-hit');

  loadedModel = await runLocalModelLoad(loadedModel, decision, {
    evictLoaded: async () => {
      await engine.exit();
      engine = undefined;
      loadedModel = undefined;
    },
    loadModel: async () => {
      const instance = ggufEngine();
      const cached = precached ?? await cacheGGUF(instance, entry, signal, reportTransfer, trace?.note);
      signal.throwIfAborted();
      trace?.note('load');
      await showModelPhase('Initializing local model…', signal);
      try {
        await instance.loadModel(cached,
          {...localModelLoadOptions(entry, device, gpuLayers), ...cpu});
        const templateError = missingChatTemplateError(
          entry.name, instance.getChatTemplate());
        if (templateError !== null) throw new Error(templateError);
      } catch (error) {
        engine = undefined;
        await instance.exit();
        throw error;
      }
    },
  });
  if (decision.needsLoad) signal.throwIfAborted();
  if (device === 'cpu') trace?.observe('cpu');
  if (device === 'cpu' && engine?.getNumThreads) {
    const threads = engine.getNumThreads();
    trace?.noteThreads(threads);
    document.querySelector('#thread-actual').textContent =
      'Last chat run · ' + entry.name + ' · ' + threads + ' threads';
  }

  return engine;
}

function clearBrowserTerminal() {
  ompScreen?.dispose();
  ompScreen = undefined;
  ompTrust.reset();
}

function releaseTerminalModel() {
  if (!ompModel) return;
  const instance = ompModel;
  ompModel = undefined;
  void instance.exit().catch(() => {});
  modelStatus.textContent = '';
}

function clearTerminalRun() {
  if (feedback.parentElement === terminalFeedback) setStatus('');
  terminalMetrics.textContent = '';
  terminalActivity.hidden = true;
}

function selectTerminalMode(mode) {
  const transition = terminalModeSwitch(terminalMode, mode);
  if (transition.clearBrowserTerminal) clearBrowserTerminal();
  if (transition.releaseTerminalModel) releaseTerminalModel();
  terminalMode = mode;
  terminalModes.querySelector(`#terminal-mode-${mode}`).checked = true;
  terminalInference.open = mode === 'omp';
  terminalInference.querySelector('summary').textContent = mode === 'omp'
    ? 'K2 Horizon Q4' : 'Optional OMP model';
  clearTerminalRun();
  updateTerminalEligibility();
  if (transition.checkPackage) void checkTerminalPackage();
}

terminalModes.addEventListener('change', event => {
  if (request || openingFolder || modelController) return;
  selectTerminalMode(event.target.value);
});

ompTrust.addEventListener('omp-start', () => void startBrowserOmp());
ompStop.addEventListener('click', () => ompController?.abort());

async function startBrowserOmp() {
  if (!canStartBrowserTerminal({
    mode: terminalMode, visible: terminalVisible,
    trustHidden: ompTrust.hidden,
  })) return;
  const controller = ompController = request = new AbortController();
  const {signal} = controller;
  let session;
  placeFeedback(terminalFeedback);
  clearTerminalRun();
  clearBrowserTerminal();
  setModelBusy(true);
  try {
    ompHost.hidden = false;
    ompScreen = createTerminalScreen(ompHost, {onLeave: () => ompStop.focus()});
    await showModelPhase('Loading OMP…', signal);
    const {openBrowserOmpCli} = await import('./components/omp-session/index.ts');
    session = await openBrowserOmpCli({
      quick: document.querySelector('#omp-profile').value === 'quick',
      model: ompModel, directory: projectDirectory, screen: ompScreen, signal,
      onPhase: label => { if (!signal.aborted) setStatus(label); },
    });
    const code = await session.done;
    signal.throwIfAborted();
    if (code !== 0) throw new Error(`OMP exited with status ${code}.`);
    setStatus('OMP exited.', false, 'done');
  } catch (error) {
    if (signal.aborted) setStatus('OMP stopped.');
    else modelFailure(error, signal);
  } finally {
    try {
      await session?.close();
    } catch (error) {
      if (!signal.aborted) modelFailure(error, signal);
    }
    ompController = request = undefined;
    setModelBusy(false);
  }
}

function selectTerminal(show) {
  terminalVisible = show;
  syncFacet();
  terminalTab.setAttribute('aria-expanded', String(show));
  terminalTab.textContent = show ? 'Back to chat' : 'Terminal';
  terminalPanel.hidden = !show;
  form.hidden = newChat.hidden = output.parentElement.hidden =
    chatFeedback.hidden = document.querySelector('.starters').hidden = show;
  metrics.hidden = show;
  activity.parentElement.hidden = show;
  chatHeading.textContent = show ? 'Terminal' : 'Chat';
  document.querySelector('.state-strip').hidden = show;
  updateTerminalEligibility();
  if (show && terminalMode === 'linux') void checkTerminalPackage();
}
terminalTab.addEventListener('click', () => {
  if ((!request && !openingFolder) || terminalController || ompController) {
    selectTerminal(!terminalVisible);
  }
});
document.querySelector('#chat-link').addEventListener('click', event => {
  if (event.button !== 0 || event.metaKey || event.ctrlKey ||
      event.shiftKey || event.altKey) return;
  event.preventDefault();
  if (terminalVisible) selectTerminal(false);
  chatHeading.focus({preventScroll: true});
});
terminalCancel.addEventListener('click', () => {
  modelController?.abort();
  terminalCancel.disabled = true;
  modelStatus.textContent = 'Canceling model preparation…';
});
terminalPrepare.addEventListener('click', async () => {
  if (modelController || ompModel || terminalInference.hidden ||
      (request && request !== terminalController)) return;
  const entry = models.find(candidate => candidate.id === terminalModelId);
  const controller = modelController = new AbortController();
  const preferXet = ggufTransportMode.value === 'xet';
  const {signal} = controller;
  updateTerminalEligibility();
  terminalCancel.hidden = false;
  terminalCancel.disabled = false;
  let instance, url;
  const started = performance.now();
  stageLog('prepare');
  try {
    if (terminalMode === 'omp') {
      modelStatus.textContent = 'Saving OMP runtime…';
      const {prepareBrowserOmpRuntime} =
        await import('./components/omp-session/offline.ts');
      await prepareBrowserOmpRuntime(browserOmpWorkerVersion,
        document.querySelector('meta[name="offline-release"]').content, signal);
    }
    modelStatus.textContent = 'Preparing K2 Q4…';
    const {prepareTerminalWasm} =
      await import('./components/terminal-model-runtime.ts');
    const wasm = await prepareTerminalWasm(signal);
    signal.throwIfAborted();
    if (terminalDevice.value === 'gpu' &&
        !await navigator.gpu?.requestAdapter()) {
      throw new Error('No WebGPU adapter available.');
    }
    url = URL.createObjectURL(wasm);
    instance = new Wllama({default: url});
    const manager = instance.modelManager;
    const compatible = m => m.url === entry.url && m.size === entry.bytes &&
      m.validate() === 'valid';
    const saved = (await manager.getModels()).find(compatible);
    signal.throwIfAborted();
    const stageStart = performance.now();
    const cached = saved ?? await acquireGGUF(manager, entry, signal, loaded => {
      if (signal.aborted || !Number.isFinite(loaded) || loaded < 0) return;
      terminalModelTransfer.max = entry.bytes;
      terminalModelTransfer.value = Math.min(loaded, entry.bytes);
      terminalModelTransfer.hidden = false;
    }, {
      preferXet,
      onTransport(transport) {
        terminalModelTransfer.value = 0;
        modelStatus.textContent = `${ggufAction(transport)} · K2 Q4`;
      },
    });
    terminalModelTransfer.hidden = true;
    signal.throwIfAborted();
    if (!compatible(cached)) throw new Error('Invalid local K2 Q4 package.');
    stageLog(saved ? 'cached' : 'staging', stageStart);
    modelStatus.textContent = 'Loading K2 Q4…';
    await paintCheckpoint(signal);
    const loadOptions = terminalMode === 'omp' ? ompK2LoadOptions : {
      n_ctx: entry.contextTokens, jinja: true,
      default_template_kwargs: {reasoning_effort: 'low'},
    };
    const loadStart = performance.now();
    await instance.loadModel(cached, {
      ...loadOptions,
      ...(terminalDevice.value === 'cpu' ? {n_gpu_layers: 0, ...cpuOptions(entry)} : {}),
    });
    signal.throwIfAborted();
    if (!instance.getChatTemplate()) throw new Error('Missing K2 template.');
    stageLog('loading', loadStart);
    stageLog('ready', started);
    ompModel = instance;
    modelStatus.textContent = 'K2 Q4 is ready for OMP.';
  } catch (error) {
    stageLog(signal.aborted ? 'cancelled' : 'prepare-failed', started);
    modelStatus.textContent = signal.aborted
      ? 'Model preparation canceled.' : `OMP unavailable: ${error.message}`;
    await instance?.exit().catch(() => {});
  } finally {
    if (url) URL.revokeObjectURL(url);
    terminalModelTransfer.hidden = true;
    modelController = undefined;
    updateTerminalEligibility();
    terminalCancel.hidden = true;
  }
});
terminalClear.addEventListener('click', () => terminalScreen?.clear());
terminalStop.addEventListener('click', () => closeTerminal('Linux stopped.'));
window.addEventListener('pagehide', () => {
  ompController?.abort();
  if (terminalController) closeTerminal('Linux closed.');
});

function closeTerminal(label, error = false) {
  const controller = terminalController;
  if (!canCloseLinuxTerminal({
    hasController: Boolean(controller),
    aborted: controller?.signal.aborted ?? false,
  })) return;
  controller.abort();
  const session = terminalSession;
  terminalSession = undefined;
  terminalScreen?.disconnect();
  setStatus(label, error);
  tracking?.finish(label);
  tracking = undefined;
  terminalStop.disabled = true;
  // Preserve the shared model lock until canceled boot or transport cleanup settles.
  const teardown = session ? Promise.resolve().then(() => session.close()) : terminalBoot;
  void Promise.resolve(teardown).catch(() => {}).finally(() => {
    if (request !== controller) return;
    terminalController = terminalBoot = request = undefined;
    terminalStop.hidden = true;
    void checkTerminalPackage();
    setModelBusy(false);
  });
}
terminalStart.addEventListener('click', () => {
  if (!canStartLinuxTerminal({
    mode: terminalMode, visible: terminalVisible,
    published: terminalPublished, packageState, openingFolder,
    hasRequest: Boolean(request),
    hasModelController: Boolean(modelController),
  })) return;
  terminalBoot = startTerminal();
});
async function startTerminal() {
  placeFeedback(terminalFeedback);
  const controller = terminalController = request = new AbortController();
  const {signal} = controller;
  setModelBusy(true);
  terminalStop.hidden = terminalStop.disabled = false;
  terminalStart.hidden = true;
  terminalClear.hidden = true;
  tracking = trackGeneration('Linux terminal',
    terminalMetrics, terminalActivity, {phaseInMetrics: false});
  try {
    const assets = await loadTerminalBootAssets(signal);
    terminalScreen?.dispose();
    terminalHost.replaceChildren();
    terminalHost.hidden = false;
    signal.throwIfAborted();
    terminalScreen = createTerminalScreen(terminalHost, {onLeave: () => terminalStop.focus()});
    terminalClear.hidden = false;
    await showModelPhase('Starting Linux…', signal);
    terminalBootLog.textContent = '';
    terminalBootPanel.hidden = false;
    terminalBootPanel.open = true;
    const session = await openGuestTerminal({
      getModel: () => ompModel, directory: projectDirectory, assets, signal,
      onBoot(text) {
        if (signal.aborted) return;
        terminalBootLog.textContent = appendTerminalBootLog(
          terminalBootLog.textContent, text);
      },
      onData(data) { if (!signal.aborted) terminalScreen.output(data); },
      onState(state) {
        if (signal.aborted) return;
        if (Number.isFinite(state.loaded) && Number.isFinite(state.total) && state.total > 0) showDownload(state, 'Downloading Linux files');
        else if (state.message) setStatus(state.message, state.phase === 'error');
        if (state.phase === 'closed' || state.phase === 'error') closeTerminal(state.message || 'Linux disconnected. Start the terminal again.', state.phase === 'error');
      },
      progress(detail) {
        if (signal.aborted) return;
        showGuestProgress(detail);
      },
    });
    if (signal.aborted) { await session.close(); return; }
    terminalSession = session;
    terminalScreen.connect(session);
    setStatus('Linux is ready.', false, 'done');
  } catch (error) {
    if (request === controller) closeTerminal(error.message || String(error), true);
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (request || terminalVisible) return;
  const text = draftText();
  if (!text) return;
  placeFeedback(chatFeedback);

  const { model: entry, backend: device } = runtime;
  thinkingMount.replaceChildren();
  const thinking = renderThinking(thinkingMount);
  let reply, chatError;
  let failed = false;
  const trace = runtimeTrace(debugLink?.report, 'chat', entry.id, device);
  const onToken = trace ? data => {
    if (!request.signal.aborted) trace.progress(data);
    generationProgress(data);
  } : generationProgress;
  tracking = trackGeneration(entry.name + ' · ' + runtimeBackendName(device),
    metrics, activity, {
      showThinking: thinking.update,
      showRate(value) { rateLabel.textContent = value; },
    });
  setModelBusy(true);
  modelGlass.begin();
  request = new AbortController();
  messages.push({ role: 'user', content: text });
  appendMessage({ role: 'user', content: text });
  prompt.value = '';
  press.begin();
  output.textContent = '';
  // Old agent history stays on disk and visible, but only chat text goes to the model.
  const context = [];
  for (const message of messages) {
    if (message?.role !== 'user' && message?.role !== 'assistant') continue;
    const { role, content } = message;
    if (typeof content === 'string' && content) context.push({ role, content });
  }
  let acquisition;
  function transferModel(event, action) {
    showDownload(event, action);
    if (request.signal.aborted || event.action === 'Using saved INT4 model' ||
        (!acquisition && event.total > 0 && event.loaded === event.total)) return;
    const phase = action || event.action || 'Preparing ONNX model files';
    acquisition ??= preparation.observe({
      model: entry.name, runtime: runtimeBackendName(device),
      source: selectedModelSource(entry, onnxSourceMode.value),
    }, phase);
    acquisition.run.phase(phase.replace(/…$/, ''));
    acquisition.run.progress(event.loaded, event.total > 0 ? event.total : undefined);
  }
  function finishAcquisition(outcome, error) {
    acquisition?.finish(outcome, error);
    acquisition = undefined;
  }
  try {
    if (isONNX(device)) {
      await showModelPhase('Checking ONNX model…', request.signal);
      await engine?.exit();
      engine = undefined;
      loadedModel = undefined;
      onnx ??= await import('./onnx.js');
      setStatus(await onnx.generateONNX(context, message => {
        onModelStatus(message);
        if (message.startsWith('Processing prompt')) finishAcquisition('done');
        else acquisition?.run.phase(message.replace(/…$/, ''));
      }, transferModel, onToken, request.signal, entry.id, device, trace?.note));
      finishAcquisition('done');
      return;
    }
    await loadLocalModel(entry, device, request.signal, transferModel, trace);
    finishAcquisition('done');

    trace?.note('prefill');
    modelGlass.process();
    setStatus('Processing prompt…');
    const thinkingKwargs = thinkingChatTemplateKwargs(entry,
      thinkingModeFor(thinkingOptions, entry.id, device));
    const result = await completeChat(engine, {
      messages: context, abortSignal: request.signal, seed: 42,
      ...generationOptions(),
      ...(thinkingKwargs ? { chat_template_kwargs: thinkingKwargs } : {}),
    }, onToken);
    output.textContent = result.choices[0].message.content ?? '';
    const limited = result.choices[0].finish_reason === 'length';
    setStatus(limited ? 'Generation reached the output limit.' : 'Generation complete.', false, limited ? undefined : 'done');
  } catch (error) {
    failed = true;
    chatError = error;
    finishAcquisition(request.signal.aborted ? 'stopped' : 'failed', error?.message || String(error));
    if (!request.signal.aborted) tracking.record('error', undefined, error?.message || String(error));
    if (device === 'onnx-cpu' && !request.signal.aborted &&
        onnx?.classifyONNXFailure(error).failure === 'allocation') {
      setStatus('ONNX CPU ran out of runtime memory. No fallback ran.', true);
    } else modelFailure(error, request.signal);
  } finally {
    trace?.finish(request.signal, chatError, failed);
    modelGlass.end(!failed && !request.signal.aborted);
    tracking.finish(status.textContent);
    tracking = undefined;
    const follow = followingTranscript();
    if (output.textContent) {
      messages.push({ role: 'assistant', content: output.textContent });
      reply = appendMessage({ role: 'assistant', author: entry.name, content: output.textContent });
      const trace = document.querySelector("#arrival-trace");
      if (reply && trace && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
        const print = trace.cloneNode(false);
        print.removeAttribute("id");
        print.setAttribute("aria-hidden","true");
        if (modelGlass.printTrace?.(print)) {
          reply.querySelector(".message-label")?.prepend(print);
        }
      }
    }
    output.textContent = '';
    thinking.finish(reply, request.signal.aborted ? 'Stopped' : failed ? 'Interrupted' : '');
    if (follow) historyView.scrollTop = historyView.scrollHeight;
    request = undefined;
    setModelBusy(false);
  }
});
