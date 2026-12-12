import { createWebNNReport } from './webnn-benchmark-report.js';
import { completeChat, trackGeneration } from './generation.js';
import { ModelManager, Wllama } from '@wllama/wllama';
import { renderMessage, renderThinking } from './transcript.js';
import { models, modelSize } from './model-catalog.js';
import { bindWorkspace } from './components/workspace.ts';
import { isProjectEntry, projectExclusions } from './project-snapshot.js';
import { paintCheckpoint } from './ui-checkpoint.js';
import { bindONNXSourceControls, onnxCacheKey } from './onnx-source.js';
import { hasSavedInt4Pack } from './components/int4-pack-cache.ts';
import { preparationSource } from './components/model-receipt.ts';
import {formatFP16KVProgress} from './components/webnn-pair-progress.ts';
import {bindModelPreparation} from './components/model-prepare-controls.ts';
import {
  cacheGGUF as cacheGGUFFiles, prepareGGUF, readSavedGGUF,
} from './components/prepare-gguf.ts';
import './components/model-prepare-details.ts';
import {
  RuntimeDiagnostics, readableFailure,
} from './components/runtime-diagnostics.ts';
import { recordONNXAttempt } from './components/onnx-attempt.ts';
import './components/runtime-diagnostics-panel.ts';
import {loadTerminalBootAssets, terminalInstalled}
  from './components/terminal-boot-assets.js';
import {createTerminalScreen} from './terminal-screen.js';
import {openGuestTerminal} from './guest-terminal-transport.js';
import {
  restoreRuntime, runtimeBackendName, runtimeCapabilities, supportedRuntime,
} from './components/runtime-picker-options.ts';
import { pagesInt4 } from './components/pages-int4-profile.ts';

if (!pagesInt4) bindONNXSourceControls();
bindWorkspace(document, navigator.platform);

document.querySelector('#project-exclusions').textContent = projectExclusions;

const form = document.querySelector('#chat-form');
const runtimePicker = document.querySelector('webllm-runtime-picker');
const prompt = document.querySelector('#prompt');
try {
  const draft = sessionStorage.getItem('webllm-update-draft');
  if (draft !== null) {
    if (!prompt.value) prompt.value = draft;
    sessionStorage.removeItem('webllm-update-draft');
  }
} catch {}
const status = document.querySelector('#status');
const output = document.querySelector('#output');
const progress = document.querySelector('#download-progress');
const button = form.querySelector('button[type="submit"]');
const terminalTab = document.querySelector('#terminal-tab');
const terminalPanel = document.querySelector('#terminal-panel');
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
const terminalModelId = '0.9B/1B-Q4_K_M';
// Chat and OMP run separate Wllama workers, so each owner has its own phase.
const runtimeDiagnostics = new RuntimeDiagnostics({
  build: document.querySelector('meta[name="offline-release"]')?.content,
});
for (const panel of document.querySelectorAll('webllm-runtime-diagnostics')) {
  panel.diagnostics = runtimeDiagnostics;
}
for (const settings of document.querySelectorAll('webllm-terminal-packages')) {
  settings.diagnostics = runtimeDiagnostics;
}
const ompModelName = () =>
  models.find(candidate => candidate.id === terminalModelId).name;
// OMP loads only the Q4 above, however Chat's selection is cached.
runtimeDiagnostics.omp.notPrepared(ompModelName());
// A read-only listing of saved GGUF files: no download, no worker, no removal.
// Without it the diagnostics could not say what is saved until a prepare.
Promise.resolve().then(() => readSavedGGUF(new ModelManager(),
  models.filter(({ url }) => url), runtimeDiagnostics.chat))
  .catch(error => { reportError(error); });
const terminalStop = document.querySelector('#terminal-stop');
const terminalClear = document.querySelector('#terminal-clear');
const terminalHost = document.querySelector('#terminal-screen');
const terminalProject = document.querySelector('#terminal-project');
let terminalVisible = false, terminalSession, terminalScreen, terminalController, terminalBoot;
const terminalAvailability = document.querySelector('#terminal-availability');
const terminalSupported = typeof window.showDirectoryPicker === 'function' &&
  window.isSecureContext && typeof CompressionStream === 'function';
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
let messages = [];
let entries;
try {
  const saved = JSON.parse(localStorage.getItem(storageKey) || '[]');
  if (Array.isArray(saved)) messages = saved;
  else if (Array.isArray(saved?.messages) && Array.isArray(saved.entries)) {
    ({ messages, entries } = saved);
  }
} catch {}

entries ??= messages.filter(entry => entry &&
  ['user', 'assistant', 'tool', 'edit'].includes(entry.role));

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
  metrics.textContent = '';
  activity.hidden = true;
});

terminalProject.addEventListener('click', async () => {
  if (request || openingFolder || !terminalPublished) return;
  openingFolder = terminalProject.disabled = true;
  try {
    const selected = await window.showDirectoryPicker({ mode: 'read' });
    if (selected.name && !isProjectEntry(selected.name)) {
      throw new Error('Choose a project folder outside the excluded paths. ' + projectExclusions);
    }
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
    openingFolder = terminalProject.disabled = false;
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
  const mib = (bytes) => (bytes / 1024 ** 2).toFixed(1) + ' MiB';
  let detail = mib(loaded);
  if (total > 0) {
    bar.value = Math.min(100, Math.floor(100 * loaded / total));
    detail = bar.value + '% · ' + detail + ' / ' + mib(total);
  } else bar.removeAttribute('value');
  const text = action + ' · ' + detail;
  if (label.textContent !== text) label.textContent = text;
}
function showDownload(event, action) {
  if (request?.signal.aborted) return;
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
  // Counts and flags only: no streamed text enters the diagnostics.
  if (!isONNX(runtime.backend)) {
    runtimeDiagnostics.chat.observeGeneration({
      prompt: data.prompt !== undefined,
      tokens: typeof data.tokens === 'number' ? data.tokens : undefined,
      visible: typeof data.text === 'string' && data.text.length > 0,
    });
  }
  tracking?.update(data);
  if (data.phase && status.textContent !== data.phase) status.textContent = data.phase;
  if (typeof data.text !== 'string' || data.text === output.textContent) return;
  const follow = followingTranscript();
  output.textContent = data.text;
  if (follow) historyView.scrollTop = historyView.scrollHeight;
}

const modelPreferenceKey = 'k2-horizon-model-v1';
const browserCapabilities = runtimeCapabilities(navigator);
const isONNX = device => device === 'webnn' || device === 'onnx-cpu';
const modelHint = document.querySelector('#onnx-model');
const runtimeFallback = document.querySelector('#runtime-fallback');
const onnxSourcePanel = document.querySelector('#onnx-source-panel');
const onnxSourceMode = document.querySelector('#onnx-source');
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
  if (pagesInt4 && !entry.url) return 'Pinned Hugging Face checkpoint';
  return entry.url ? 'Hugging Face' : preparationSource(
    entry.id === 'k2-onnx-int4', mode, document.querySelector('#onnx-mirror').value);
}
runtimePicker.catalog = models;
runtimePicker.capabilities = browserCapabilities;

let savedPreference = null;
try { savedPreference = localStorage.getItem(modelPreferenceKey); } catch {}
let runtime;

function updateInt4SourcePanel() {
  int4SourcePanel.hidden = pagesInt4 || runtime.model.id !== 'k2-onnx-int4' ||
    onnxSourceMode.value !== 'public';
  if (int4SourcePanel.hidden) int4SourcePanel.open = false;
}

let packCheck = 0;
const pagesSourceHint = 'Prepare model downloads about 2.16 GB from the ' +
  'pinned Hugging Face checkpoint and converts it locally. ' +
  'About 753 MB is saved on this device. ' +
  'Use the WebNN NPU check before downloading; the picker only checks browser APIs.';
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
  if (pagesInt4 && int4) {
    modelHint.textContent = entry.name + ' · WebNN only · ' + pagesSourceHint;
    return;
  }
  const mode = onnxSourceMode.value;
  document.querySelector('#folder-requirement').hidden =
    mode !== 'drive' && mode !== 'local';
  const source = selectedModelSource(entry, mode);
  const compatible = entry.url ? 'GGUF CPU / WebGPU' : int4 ? 'WebNN only'
    : 'WebNN / experimental ONNX CPU (may exceed Wasm memory)';
  modelHint.textContent = `${entry.name} · ${modelSize(entry.bytes)} · ` +
    `${source} · ${compatible} · ${entry.contextTokens.toLocaleString()} ` +
    'token context.';
  onnxSourceMode.options[0].text = int4 ? 'Pinned INT4 pack' : 'Hugging Face';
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
  if (!terminalVisible || !terminalPublished) return;
  const check = ++packageCheck;
  packageState = 'checking';
  updateTerminalEligibility();
  try {
    const installed = await terminalInstalled();
    if (check !== packageCheck) return;
    packageState = installed ? 'ready' : 'missing';
  } catch {
    if (check !== packageCheck) return;
    packageState = 'error';
  }
  updateTerminalEligibility();
}
document.addEventListener('terminal-package-change', checkTerminalPackage);

function updateTerminalEligibility() {
  const canStart = terminalPublished;
  const idle = canStart && terminalStop.hidden;
  terminalStart.hidden = !idle || packageState !== 'ready';
  terminalInstall.hidden = !idle || packageState !== 'missing';
  terminalInference.hidden = !canStart || packageState !== 'ready';
  terminalProject.hidden = !canStart || packageState !== 'ready';
  if (!terminalSupported) {
    terminalAvailability.textContent = 'Terminal needs a secure desktop ' +
      'browser with local folder access and compression. Chat is still ' +
      'available here.';
  } else if (!canStart) {
    terminalAvailability.textContent = 'This saved app build does not list ' +
      'Terminal support. Chat is still available.';
  } else {
    terminalAvailability.textContent = {
      checking: 'Checking the local Linux package…',
      error: 'Could not check local storage. Reopen Terminal to retry.',
      missing: 'Install the Linux package to use a local shell.',
      ready: 'Your local Linux shell runs without a model.',
    }[packageState];
  }
}

function updateBackend(selection, changed) {
  const { model: id, backend: device } = selection;
  const entry = models.find(model => model.id === id);
  runtime = { model: entry, backend: device };
  runtimePicker.preference = selection;
  onnxSourcePanel.hidden = pagesInt4 || !isONNX(device);
  updateInt4SourcePanel();
  document.querySelector('#runtime-summary').textContent =
    entry.name + ' · ' + runtimeBackendName(device);
  updateReceipt();
  updateTerminalEligibility();
  if (changed) {
    runtimeFallback.hidden = true;
    preparation.clear();
    try { localStorage.setItem(modelPreferenceKey, JSON.stringify({ model: entry.id, backend: device })); } catch {}
  }
}
runtimePicker.addEventListener('runtime-picker-change', event => {
  if (runtimePicker.disabled) return;
  const selection = supportedRuntime(models, event.detail, browserCapabilities);
  if (selection) updateBackend(selection, true);
});
const restored = restoreRuntime(models, savedPreference, browserCapabilities);
updateBackend(restored.selection);
runtimeFallback.textContent = restored.notice;
runtimeFallback.hidden = restored.notice === null;

function setModelBusy(busy) {
  runtimePicker.disabled = button.disabled = newChat.disabled = busy;
  terminalProject.disabled = busy || openingFolder;
  terminalTab.disabled = terminalStart.disabled = busy;
  onnxSourcePanel.inert = busy;
  stop.disabled = !busy;
  preparation.setBusy(busy);
}

function modelFailure(error, signal) {
  setStatus(signal.aborted ? 'Stopped.' : readableFailure(error), !signal.aborted);
}

async function cacheGGUF(instance, entry, signal) {
  await showModelPhase('Checking model cache…', signal);
  try {
    // A saved model is a cache hit and never reaches the download phases.
    return await cacheGGUFFiles(instance.modelManager, entry, signal,
      runtimeDiagnostics.chat, ({ loaded, total }) => {
        if (loaded < total) showDownload({ loaded, total });
      });
  } catch (error) {
    if (error instanceof TypeError && !signal.aborted) {
      throw new Error(`Could not download ${entry.name}. Check your connection to Hugging Face and retry.`, { cause: error });
    }
    throw error;
  }
}

function ggufEngine() {
  return engine ??= new Wllama({ default: new URL('./runtime/wasm/wllama.wasm', document.baseURI).href });
}

const preparation = bindModelPreparation(document, {
  acquire() {
    if (request || openingFolder) return;
    return request = new AbortController();
  },
  release(owner) {
    if (request === owner) request = undefined;
  },
  setBusy: setModelBusy,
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
        // Ask for eviction protection only on an explicit download action.
        void navigator.storage?.persist?.().catch(() => {});
        await paintCheckpoint(signal);
        if (useONNX) {
          const { prepareONNX } = await import('./onnx-stage.js');
          signal.throwIfAborted();
          await prepareONNX(run, signal, entry.id);
        } else {
          runtimeDiagnostics.chat.backend({ selected: device });
          await prepareGGUF(ggufEngine().modelManager, entry.url, signal, run,
            runtimeDiagnostics.chat, { engineLoaded: Boolean(loadedModel) });
          runtimeDiagnostics.chat.cached(entry.name);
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
if (pagesInt4) {
  benchmarkMode.querySelector('[value="host"]').remove();
  benchmarkMode.querySelector('[value="resident"]').remove();
}
const benchmarkStop = document.querySelector('#stop-webnn-benchmark');
const benchmarkStatus = document.querySelector('#webnn-benchmark-status');
const benchmarkExport = document.querySelector('#webnn-benchmark-export');
let benchmarkJSON = '';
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
  if (paired && (pagesInt4 || preset !== 'k2-onnx' ||
      selectedBackend !== 'webnn')) {
    benchmarkStatus.textContent = pagesInt4 ?
      'This build offers the INT4 WebNN benchmark only.' :
      'Choose a prepared FP16 model with WebNN.';
    return;
  }
  if (!['k2-onnx','k2-onnx-int4'].includes(preset) ||
      !isONNX(selectedBackend)) {
    benchmarkStatus.textContent = pagesInt4 ? 'Choose INT4 with WebNN in Settings.'
      : 'Choose K2 Horizon 0.9B FP16 with ONNX CPU or WebNN, ' +
        'or choose INT4 with WebNN in Settings.';
    return;
  }
  request = new AbortController();
  const {signal} = request;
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
  let handoff, result, launched = false, outcome = 'failed';
  const kv = {requestedProvider:'webnn', requestedDevice:'npu', mode,
    preset, decision:'insufficient measurements',
    timingBasis:'Awaited session.run; excludes setup, prefill and warmup.',
    outputBasis:'Host-visible output bytes, not bytes transferred.',
    deviceBasis:'Dispatch graph devices only; absent evidence is unknown.'};
  const update = message => { if(!signal.aborted) benchmarkStatus.textContent = message; };
  try {
    if (paired) updatePair({phase:'preflight'});
    else update('Checking saved model files and runtime…');
    onnx ??= await import('./onnx.js');
    await engine?.exit();
    engine = undefined;
    loadedModel = undefined;
    runtimeDiagnostics.chat.unloaded();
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
      if (event.prompt?.processed > 0 && !event.tokens) update('Processing prompt · '+event.prompt.processed+' / 32');
      if(event.run?.stage==='Decode' && event.tokens>1) update('Measuring decode · '+(event.tokens-1)+' / 8');
    });
    outcome = 'complete';
    update('Benchmark complete. Copy or download your local results.');
  } catch(error) {
    outcome = signal.aborted ? 'stopped' : 'failed';
    if (paired) {
      kv.error = typeof error?.message === 'string' ?
        error.message : String(error);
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
    if (paired || launched) {
      const data = paired ? {...kv, outcome} : report.toJSON(result,outcome);
      benchmarkJSON = JSON.stringify(data, null, 2);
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

async function loadLocalModel(entry, device, signal) {
  const modelKey = `${device}/${entry.id}`;
  setStatus(loadedModel === modelKey ? 'Starting the local run…' : 'Checking model cache…');
  await onnx?.releaseONNX();
  if (device === 'gpu' && !(await navigator.gpu?.requestAdapter())) {
    throw new Error('No WebGPU adapter is available. Select CPU (Wasm).');
  }

  if (loadedModel !== modelKey) {
    if (loadedModel) {
      await engine.exit();
      engine = undefined;
      loadedModel = undefined;
    }
    const instance = ggufEngine();
    runtimeDiagnostics.chat.backend({ selected: device });
    // The engine was exited above, so a failed switch reports nothing loaded.
    runtimeDiagnostics.chat.startPreparation();
    const cached = await cacheGGUF(instance, entry, signal);
    signal.throwIfAborted();
    await showModelPhase('Initializing local model…', signal);
    runtimeDiagnostics.chat.cached(entry.name);
    runtimeDiagnostics.chat.enter('loading');
    try {
      await instance.loadModel(cached, {
        n_ctx: entry.contextTokens,
        jinja: true,
        ...(entry.name.startsWith('K2 Horizon') ? { default_template_kwargs: { reasoning_effort: 'low' } } : {}),
        ...(device === 'cpu' ? { n_gpu_layers: 0 } : {}),
      });
      if (!instance.getChatTemplate()) {
        throw new Error(`${entry.name} has no embedded chat template. Select another model.`);
      }
    } catch (error) {
      engine = undefined;
      await instance.exit();
      throw error;
    }
    loadedModel = modelKey;
    runtimeDiagnostics.chat.loaded(entry.name);
    runtimeDiagnostics.chat.backend({ loaded: device });
    signal.throwIfAborted();
  }

  return engine;
}

function selectTerminal(show) {
  terminalVisible = show;
  terminalTab.setAttribute('aria-expanded', String(show));
  terminalTab.textContent = show ? 'Back to chat' : 'Terminal';
  terminalPanel.hidden = !show;
  form.hidden = newChat.hidden = output.parentElement.hidden =
    chatFeedback.hidden = document.querySelector('.starters').hidden = show;
  metrics.hidden = show;
  activity.parentElement.hidden = show;
  chatHeading.textContent = show ? 'Terminal' : 'Chat';
  document.querySelector('.state-strip').hidden = show;
  projectSummary.parentElement.hidden = !show || !terminalPublished;
  if (show) void checkTerminalPackage();
  else {
    modelController?.abort();
    const instance = ompModel;
    ompModel = undefined;
    if (instance) {
      void instance.exit().catch(() => {});
      runtimeDiagnostics.omp.notPrepared(ompModelName());
    }
    if (!modelController) {
      terminalPrepare.disabled = terminalDevice.disabled = false;
      modelStatus.textContent = '';
    }
  }
}
terminalTab.addEventListener('click', () => { if (!request) selectTerminal(!terminalVisible); });
terminalCancel.addEventListener('click', () => {
  modelController?.abort();
  terminalCancel.disabled = true;
  modelStatus.textContent = 'Canceling model preparation…';
});
terminalPrepare.addEventListener('click', async () => {
  if (modelController || ompModel || packageState !== 'ready') return;
  const entry = models.find(candidate => candidate.id === terminalModelId);
  const controller = modelController = new AbortController();
  const {signal} = controller;
  terminalPrepare.disabled = terminalDevice.disabled = true;
  terminalCancel.hidden = false;
  terminalCancel.disabled = false;
  let instance, url;
  const omp = runtimeDiagnostics.omp;
  omp.startPreparation();
  omp.requireModel(entry.name);
  omp.backend({ selected: terminalDevice.value });
  try {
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
    omp.event(saved ? 'cache-hit' : 'cache-miss');
    if (!saved) omp.enter('downloading');
    const cached = saved ?? await manager.getModelOrDownload({url: entry.url},
      {signal, progressCallback: ({loaded, total}) => {
        if (signal.aborted || !Number.isFinite(loaded) ||
            !Number.isFinite(total) || total <= 0 || loaded < 0) return;
        omp.progress(loaded, total);
        terminalModelTransfer.max = total;
        terminalModelTransfer.value = Math.min(loaded, total);
        terminalModelTransfer.hidden = false;
      }});
    terminalModelTransfer.hidden = true;
    signal.throwIfAborted();
    omp.enter('verifying');
    if (!compatible(cached)) throw new Error('Invalid local K2 Q4 package.');
    omp.cached(entry.name);
    modelStatus.textContent = 'Loading K2 Q4…';
    omp.enter('loading');
    await paintCheckpoint(signal);
    await instance.loadModel(cached, {
      n_ctx: entry.contextTokens, jinja: true,
      default_template_kwargs: {reasoning_effort: 'low'},
      ...(terminalDevice.value === 'cpu' ? {n_gpu_layers: 0} : {}),
    });
    signal.throwIfAborted();
    if (!instance.getChatTemplate()) throw new Error('Missing K2 template.');
    ompModel = instance;
    omp.loaded(entry.name);
    omp.backend({ loaded: terminalDevice.value });
    modelStatus.textContent = 'K2 Q4 is ready for OMP.';
  } catch (error) {
    omp.fail(error);
    modelStatus.textContent = signal.aborted
      ? 'Model preparation canceled.' : `OMP unavailable: ${readableFailure(error)}`;
    await instance?.exit().catch(() => {});
  } finally {
    if (url) URL.revokeObjectURL(url);
    terminalModelTransfer.hidden = true;
    modelController = undefined;
    terminalPrepare.disabled = terminalDevice.disabled = Boolean(ompModel);
    terminalCancel.hidden = true;
  }
});
terminalClear.addEventListener('click', () => terminalScreen?.clear());
terminalStop.addEventListener('click', () => closeTerminal('Terminal stopped.'));
window.addEventListener('pagehide', () => { if (terminalVisible && request) closeTerminal('Terminal closed.'); });

function closeTerminal(label, error = false) {
  const controller = terminalController;
  if (!controller || controller.signal.aborted) return;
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
    updateTerminalEligibility();
    void checkTerminalPackage();
    setModelBusy(false);
  });
}
terminalStart.addEventListener('click', () => {
  if (request || openingFolder || !terminalVisible || !terminalPublished ||
      packageState !== 'ready') return;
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
    document.querySelector('#terminal-metrics'),
    document.querySelector('#terminal-activity'), {phaseInMetrics: false});
  try {
    const assets = await loadTerminalBootAssets(signal);
    terminalScreen?.dispose();
    terminalHost.replaceChildren();
    terminalHost.hidden = false;
    signal.throwIfAborted();
    terminalScreen = createTerminalScreen(terminalHost, {onLeave: () => terminalStop.focus()});
    terminalClear.hidden = false;
    await showModelPhase('Starting Linux…', signal);
    const session = await openGuestTerminal({
      getModel: () => ompModel, directory: projectDirectory, assets, signal,
      diagnostics: runtimeDiagnostics.omp,
      onData(data) {
        if (signal.aborted) return;
        terminalScreen.output(data);
        runtimeDiagnostics.omp.visibleOutput();
      },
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
    if (request === controller) closeTerminal(readableFailure(error), true);
  }
}

form.addEventListener('submit', async (event) => {
  event.preventDefault();
  if (request || terminalVisible) return;
  const text = prompt.value.trim();
  if (!text) return;
  placeFeedback(chatFeedback);

  const { model: entry, backend: device } = runtime;
  thinkingMount.replaceChildren();
  const thinking = renderThinking(thinkingMount);
  let reply;
  let failed = false;
  tracking = trackGeneration(entry.name + ' · ' + runtimeBackendName(device),
    metrics, activity, { showThinking: thinking.update });
  setModelBusy(true);
  request = new AbortController();
  messages.push({ role: 'user', content: text });
  appendMessage({ role: 'user', content: text });
  prompt.value = '';
  output.textContent = '';
  // Old agent history stays on disk and visible, but only chat text goes to the model.
  const context = [];
  for (const message of messages) {
    if (message?.role !== 'user' && message?.role !== 'assistant') continue;
    const { role, content } = message;
    if (typeof content === 'string' && content) context.push({ role, content });
  }
  try {
    if (isONNX(device)) {
      await showModelPhase('Checking ONNX model…', request.signal);
      await engine?.exit();
      engine = undefined;
      loadedModel = undefined;
      onnx ??= await import('./onnx.js');
      setStatus(await recordONNXAttempt(runtimeDiagnostics.chat, device,
        () => onnx.generateONNX(context, onModelStatus, showDownload,
          generationProgress, request.signal, entry.id, device)));
      return;
    }
    runtimeDiagnostics.chat.beginRequest();
    await loadLocalModel(entry, device, request.signal);

    setStatus('Generating…');
    runtimeDiagnostics.chat.inferenceStarted();
    const result = await completeChat(engine, {
      messages: context, abortSignal: request.signal, max_tokens: 512, seed: 42,
    }, generationProgress);
    runtimeDiagnostics.chat.inferenceFinished();
    runtimeDiagnostics.chat.enter('ready');
    output.textContent = result.choices[0].message.content ?? '';
    const limited = result.choices[0].finish_reason === 'length';
    setStatus(limited ? 'Generation reached the output limit.' : 'Generation complete.', false, limited ? undefined : 'done');
  } catch (error) {
    failed = true;
    runtimeDiagnostics.chat.fail(error);
    if (!request.signal.aborted) tracking.record('error', undefined, readableFailure(error));
    if (device === 'onnx-cpu' && !request.signal.aborted &&
        onnx?.classifyONNXFailure(error).failure === 'allocation') {
      setStatus('ONNX CPU ran out of runtime memory. No fallback ran.', true);
    } else modelFailure(error, request.signal);
  } finally {
    tracking.finish(status.textContent);
    tracking = undefined;
    const follow = followingTranscript();
    if (output.textContent) {
      messages.push({ role: 'assistant', content: output.textContent });
      reply = appendMessage({ role: 'assistant', author: entry.name, content: output.textContent });
    }
    output.textContent = '';
    thinking.finish(reply, request.signal.aborted ? 'Stopped' : failed ? 'Interrupted' : '');
    if (follow) historyView.scrollTop = historyView.scrollHeight;
    request = undefined;
    setModelBusy(false);
  }
});
