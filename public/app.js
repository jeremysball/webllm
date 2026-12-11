import { createWebNNReport } from './webnn-benchmark-report.js';
import { completeChat, trackGeneration } from './generation.js';
import { Wllama } from '@wllama/wllama';
import { renderMessage, renderThinking } from './transcript.js';
import { models, modelSize, selectRuntime } from './model-catalog.js';
import './workspace.js';
import { isProjectEntry, projectExclusions } from './project-snapshot.js';
import { paintCheckpoint } from './ui-checkpoint.js';

document.querySelector('#project-exclusions').textContent = projectExclusions;

const form = document.querySelector('#chat-form');
const backend = document.querySelector('#backend');
const model = document.querySelector('#model');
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
const terminalPreset = document.querySelector('#terminal-preset');
const terminalRequirement = document.querySelector('#terminal-requirement');
const terminalFeedback = document.querySelector('#terminal-feedback');
const terminalModelId = '0.9B/1B-Q4_K_M';
const terminalStop = document.querySelector('#terminal-stop');
const terminalClear = document.querySelector('#terminal-clear');
const terminalHost = document.querySelector('#terminal-screen');
const terminalProject = document.querySelector('#terminal-project');
const terminalPlaceholder = document.querySelector('#terminal-placeholder');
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

function addMessage(entry) {
  if (!entry || ((entry.role === 'user' || entry.role === 'assistant') &&
      (typeof entry.content !== 'string' || !entry.content))) return;
  emptyChat.hidden = true;
  const history = transcript.parentElement;
  const follow = history.scrollHeight - history.scrollTop - history.clientHeight < 60 || entry.role === 'user';
  const article = renderMessage(entry);
  transcript.append(article);
  if (follow) history.scrollTop = history.scrollHeight;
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
  stop.disabled = true;
  stopPreparing.disabled = true;
  setStatus('Stopping…');
}
stop.addEventListener('click', stopModelWork);
document.querySelector('#stop-preparing').addEventListener('click', stopModelWork);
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
  tracking?.update(data);
  if (data.phase && status.textContent !== data.phase) status.textContent = data.phase;
  if (typeof data.text !== 'string' || data.text === output.textContent) return;
  const history = output.parentElement;
  const follow = history.scrollHeight - history.scrollTop - history.clientHeight < 60;
  output.textContent = data.text;
  if (follow) history.scrollTop = history.scrollHeight;
}

const modelPreferenceKey = 'k2-horizon-model-v1';
const onnxAvailable = typeof __ONNX_FILES__ === 'undefined' ||
  __ONNX_FILES__.length > 0;
const int4Available = typeof __INT4_LAYOUT_AVAILABLE__ === 'undefined' ||
  __INT4_LAYOUT_AVAILABLE__;
const webnnAvailable = onnxAvailable && Boolean(navigator.ml);
const isONNX = device => device === 'webnn' || device === 'onnx-cpu';
const modelHint = document.querySelector('#onnx-model');
const onnxSourcePanel = document.querySelector('#onnx-source-panel');
const prepareModel = document.querySelector('#prepare-model');
const stopPreparing = document.querySelector('#stop-preparing');
const feedback = status.parentElement;
const chatFeedback = document.querySelector('#chat-feedback');
const prepareFeedback = document.querySelector('#prepare-feedback');
function placeFeedback(destination) {
  if (feedback.parentElement !== destination) {
    setStatus('');
    destination.append(feedback);
  }
}
document.querySelector('#gguf-model').hidden = false;
backend.querySelector('option[value="webnn"]').disabled = !webnnAvailable;
backend.querySelector('option[value="onnx-cpu"]').disabled = !onnxAvailable;
for (const entry of models) {
  const format = entry.url ? 'GGUF CPU / WebGPU' :
    entry.id === 'k2-onnx' ? 'ONNX CPU / WebNN' : 'WebNN only';
  const option = new Option(`${entry.name} · ${modelSize(entry.bytes)} · ${format}`, entry.id);
  option.disabled = (!entry.url && !onnxAvailable) ||
    (entry.id === 'k2-onnx-int4' && (!webnnAvailable || !int4Available));
  model.add(option);
}

let preference;
try { preference = JSON.parse(localStorage.getItem(modelPreferenceKey)); } catch {}
let runtime;

function terminalEligible() {
  return runtime.model.id === terminalModelId && ['cpu', 'gpu'].includes(runtime.backend);
}

function updateTerminalEligibility() {
  const canStart = terminalPublished;
  const eligible = terminalEligible();
  terminalStart.hidden = !canStart || !eligible || !terminalStop.hidden;
  terminalPreset.hidden = terminalRequirement.hidden = !canStart || eligible;
  terminalPreset.textContent = 'Use K2 0.9B Q4 on ' + (runtime.backend === 'gpu' ? 'WebGPU' : 'CPU');
  terminalProject.hidden = !canStart;
  if (terminalHost.hidden) terminalPlaceholder.hidden = !canStart || !eligible;
  if (!terminalSupported) {
    terminalAvailability.textContent = 'Terminal needs a secure desktop ' +
      'browser with local folder access and compression. Chat is still ' +
      'available here.';
  } else if (!canStart) {
    terminalAvailability.textContent = 'This saved app build does not list ' +
      'Terminal support. Chat is still available.';
  } else {
    terminalAvailability.textContent = 'This app build supports Terminal. ' +
      'Install the Terminal package in Settings before starting.';
  }
}

function updateBackend(selection, changed) {
  if (!int4Available && selection?.model === 'k2-onnx-int4') {
    selection = { backend: selection.backend };
  }
  if (!onnxAvailable &&
    (isONNX(selection?.backend) || selection?.model?.startsWith('k2-onnx'))) {
    selection = { backend: 'cpu' };
  }
  if (selection?.model === 'k2-onnx-int4' &&
      selection.backend === 'onnx-cpu' && changed) {
    backend.value = runtime.backend;
    model.value = runtime.model.id;
    modelHint.textContent = 'INT4 uses WebNN tensors. Choose FP16 before ' +
      'switching to ONNX CPU; no model was switched or downloaded.';
    return;
  }
  runtime = selectRuntime(selection ?? {}, webnnAvailable, changed);
  const { model: entry, backend: device } = runtime;
  backend.value = device;
  model.value = entry.id;
  onnxSourcePanel.hidden = !isONNX(device);
  document.querySelector('#runtime-summary').textContent = entry.name + ' · ' + backend.selectedOptions[0].textContent;
  const location = entry.url ? 'Download from Hugging Face' : entry.id === 'k2-onnx-int4'
    ? 'FP16 KV cache in WebNN tensors · reuses saved weights · a fresh Hugging Face conversion reads 2.16 GB' : device === 'onnx-cpu'
        ? 'Experimental ONNX CPU · FP16 only · may exceed Wasm memory'
        : 'WebNN NPU · source in Settings';
  modelHint.textContent = `${location} · ${entry.contextTokens.toLocaleString()} token context.`;
  updateTerminalEligibility();
  if (changed) {
    if (feedback.parentElement === prepareFeedback) setStatus('');
    try { localStorage.setItem(modelPreferenceKey, JSON.stringify({ model: entry.id, backend: device })); } catch {}
  }
}
backend.addEventListener('change', () => updateBackend({ model: model.value, backend: backend.value }, 'backend'));
model.addEventListener('change', () => updateBackend({ model: model.value, backend: backend.value }, 'model'));
updateBackend(preference);

function setModelBusy(busy) {
  backend.disabled = model.disabled = prepareModel.disabled =
    button.disabled = newChat.disabled = busy;
  terminalProject.disabled = busy || openingFolder;
  terminalTab.disabled = terminalStart.disabled = terminalPreset.disabled = busy;
  onnxSourcePanel.inert = busy;
  stop.disabled = !busy;
  stopPreparing.disabled = !busy;
}

function modelFailure(error, signal) {
  setStatus(signal.aborted ? 'Stopped.' : error.message || String(error), !signal.aborted);
}

async function cacheGGUF(instance, entry, signal) {
  await showModelPhase('Checking model cache…', signal);
  try {
    // Wllama checks its persistent cache before making any model requests.
    return await instance.modelManager.getModelOrDownload({ url: entry.url }, {
      signal, retries: 2,
      progressCallback: ({ loaded }) => {
        if (loaded < entry.bytes) showDownload({ loaded, total: entry.bytes });
      },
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

prepareModel.addEventListener('click', async () => {
  if (request || openingFolder) return;
  const { model: entry, backend: device } = runtime;
  request = new AbortController();
  const { signal } = request;
  placeFeedback(prepareFeedback);
  stop.hidden = true;
  stopPreparing.hidden = false;
  setModelBusy(true);
  stopPreparing.focus({ preventScroll: true });
  try {
    // Ask for eviction protection while handling an explicit download action.
    void navigator.storage?.persist?.().catch(() => {});
    if (isONNX(device)) {
      await showModelPhase('Preparing ONNX model files…', signal);
      const { prepareONNX } = await import('./onnx-stage.js');
      await prepareONNX(onModelStatus, showDownload, signal, entry.id);
    } else {
      await cacheGGUF(ggufEngine(), entry, signal);
    }
    signal.throwIfAborted();
    setStatus(`${entry.name} is cached on this device.`, false, 'done');
  } catch (error) {
    modelFailure(error, signal);
  } finally {
    request = undefined;
    const restoreFocus = document.activeElement === stopPreparing;
    stopPreparing.hidden = true;
    stop.hidden = false;
    setModelBusy(false);
    if (restoreFocus) prepareModel.focus({ preventScroll: true });
  }
});

const benchmarkRun = document.querySelector('#run-webnn-benchmark');
const benchmarkStop = document.querySelector('#stop-webnn-benchmark');
const benchmarkStatus = document.querySelector('#webnn-benchmark-status');
const benchmarkExport = document.querySelector('#webnn-benchmark-export');
let benchmarkJSON = '';
benchmarkStop?.addEventListener('click', () => {
  stopModelWork();
  benchmarkStop.disabled = true;
  benchmarkStatus.textContent = 'Stopping after the current runtime operation…';
});
if (!onnxAvailable && benchmarkRun) {
  benchmarkRun.disabled = true;
  benchmarkStatus.textContent = 'Supply local ONNX assets before building ' +
    'to enable this benchmark.';
}
benchmarkRun?.addEventListener('click', async () => {
  if (request || openingFolder) return;
  const preset = runtime.model.id;
  const selectedBackend = runtime.backend;
  if (!['k2-onnx','k2-onnx-int4'].includes(preset) ||
      !isONNX(selectedBackend)) {
    benchmarkStatus.textContent = 'Choose K2 Horizon 0.9B FP16 with ' +
      'ONNX CPU or WebNN, or choose INT4 with WebNN in Settings.';
    return;
  }
  request = new AbortController();
  const {signal} = request;
  benchmarkRun.disabled = true;
  benchmarkStop.hidden = false;
  benchmarkStop.disabled = false;
  benchmarkExport.hidden = true;
  benchmarkStop.focus({preventScroll:true});
  setModelBusy(true);
  const report = createWebNNReport(
    document.querySelector('meta[name="offline-release"]')?.content,
    navigator.userAgent, preset, selectedBackend);
  let handoff, result, launched = false, outcome = 'failed';
  const update = message => { if(!signal.aborted) benchmarkStatus.textContent = message; };
  try {
    update('Checking saved model files and runtime…');
    onnx ??= await import('./onnx.js');
    await engine?.exit();
    engine = undefined;
    loadedModel = undefined;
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
    if (launched) {
      benchmarkJSON = JSON.stringify(report.toJSON(result,outcome), null, 2);
      benchmarkExport.hidden = false;
    }
    request = undefined;
    setModelBusy(false);
    const restoreFocus = document.activeElement===benchmarkStop;
    benchmarkStop.hidden = true;
    benchmarkRun.disabled = false;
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
    const cached = await cacheGGUF(instance, entry, signal);
    signal.throwIfAborted();
    await showModelPhase('Initializing local model…', signal);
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
  projectSummary.parentElement.hidden = !show || !terminalPublished;
}
terminalTab.addEventListener('click', () => { if (!request) selectTerminal(!terminalVisible); });
terminalPreset.addEventListener('click', () => {
  if (request || openingFolder || !terminalVisible || !terminalPublished ||
      terminalEligible()) return;
  updateBackend({ model: terminalModelId, backend: runtime.backend === 'gpu' ? 'gpu' : 'cpu' }, 'model');
  terminalStart.focus();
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
    setModelBusy(false);
  });
}
terminalStart.addEventListener('click', () => {
  if (request || openingFolder || !terminalVisible || !terminalPublished ||
      !terminalEligible()) return;
  terminalBoot = startTerminal();
});
async function startTerminal() {
  placeFeedback(terminalFeedback);
  const {model: entry, backend: device} = runtime;
  const controller = terminalController = request = new AbortController();
  const {signal} = controller;
  setModelBusy(true);
  terminalStop.hidden = terminalStop.disabled = false;
  terminalStart.hidden = true;
  terminalClear.hidden = true;
  tracking = trackGeneration(entry.name + ' · terminal',
    document.querySelector('#terminal-metrics'),
    document.querySelector('#terminal-activity'), {phaseInMetrics: false});
  try {
    const {loadTerminalBootAssets} =
      await import('./components/terminal-boot-assets.js');
    const assets = await loadTerminalBootAssets(signal);
    terminalScreen?.dispose();
    terminalHost.replaceChildren();
    terminalHost.hidden = false;
    terminalPlaceholder.hidden = true;
    const [{createTerminalScreen}, {openGuestTerminal}] = await Promise.all([
      import('./terminal-screen.js'), import('./guest-terminal-transport.js')
    ]);
    signal.throwIfAborted();
    terminalScreen = createTerminalScreen(terminalHost, {onLeave: () => terminalStop.focus()});
    terminalClear.hidden = false;
    const model = await loadLocalModel(entry, device, signal);
    await showModelPhase('Starting Linux…', signal);
    const session = await openGuestTerminal({
      model, directory: projectDirectory, assets, signal,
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
    setStatus('Linux is ready. Type omp to start the coding agent.', false, 'done');
  } catch (error) {
    if (request === controller) closeTerminal(error.message || String(error), true);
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
  tracking = trackGeneration(entry.name + ' · ' + backend.selectedOptions[0].textContent, metrics, activity, { showThinking: thinking.update });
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
      setStatus(await onnx.generateONNX(context, onModelStatus, showDownload,
        generationProgress, request.signal, entry.id, device));
      return;
    }
    await loadLocalModel(entry, device, request.signal);

    setStatus('Generating…');
    const result = await completeChat(engine, {
      messages: context, abortSignal: request.signal, max_tokens: 512, seed: 42,
    }, generationProgress);
    output.textContent = result.choices[0].message.content ?? '';
    const limited = result.choices[0].finish_reason === 'length';
    setStatus(limited ? 'Generation reached the output limit.' : 'Generation complete.', false, limited ? undefined : 'done');
  } catch (error) {
    failed = true;
    if (!request.signal.aborted) tracking.record('error', undefined, error.message || String(error));
    if (device === 'onnx-cpu' && !request.signal.aborted &&
        onnx?.classifyONNXFailure(error).failure === 'allocation') {
      setStatus('ONNX CPU ran out of runtime memory. No fallback ran.', true);
    } else modelFailure(error, request.signal);
  } finally {
    tracking.finish(status.textContent);
    tracking = undefined;
    if (output.textContent) {
      messages.push({ role: 'assistant', content: output.textContent });
      reply = appendMessage({ role: 'assistant', author: entry.name, content: output.textContent });
    }
    const history = output.parentElement;
    const follow = history.scrollHeight - history.scrollTop - history.clientHeight < 60;
    thinking.finish(reply, request.signal.aborted ? 'Stopped' : failed ? 'Interrupted' : '');
    if (follow) history.scrollTop = history.scrollHeight;
    output.textContent = '';
    request = undefined;
    setModelBusy(false);
  }
});
