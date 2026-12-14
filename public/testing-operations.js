/**
 * Fixed, fixture-only testing operations for the Tabrun testing bridge.
 *
 * The app path calls runTestingSuite(id, signal) only after receiving
 * local permission for that scope; this module grants nothing by itself
 * and there is no way to supply ad-hoc actions, commands, or inputs.
 * Every suite runs production functions over deterministic in-memory
 * fixture data. Nothing here reads storage, the network, app globals,
 * host files, or user/profile data, and nothing downloads a model.
 *
 * Measurement: the resolved value is the number of named assertions
 * that passed. The first failure or abort throws, so a returned count
 * means every named assertion in that suite passed. No durations are
 * measured or reported by this module.
 *
 * Limitations: fixture engines are in-memory stand-ins implementing the
 * same structural interfaces as the production engines. They run no
 * model weights, perform no inference, and exercise no browser OMP
 * runtime, DOM rendering, or downloads. A pass shows the production
 * logic named in each assertion behaves on fixture input; it is not
 * evidence that a real LLM or browser OMP session works.
 */
import { models, modelSize } from './model-catalog.js';
import {
  readGenerationOptions, savedGenerationOptions,
} from './components/generation-options.ts';
import {
  thinkingSupported, thinkingModesFor, thinkingChatTemplateKwargs,
} from './components/thinking-options.ts';
import {
  savedChatFromValue, chatEntries,
} from './components/chat-history.ts';
import { completeChat } from './generation.js';
import { assistantBlocks } from './components/transcript.ts';
import {
  createOmpK2Provider, ompK2LoadOptions, ompK2MaxTokens,
  ompK2ModelsYAML, ompModelBaseURL,
} from './components/omp-provider/k2.ts';
import {
  terminalView, canStartLinuxTerminal, canStartBrowserTerminal,
  canCheckTerminalPackage, isCurrentTerminalPackageCheck,
  terminalModeSwitch, appendTerminalBootLog, terminalBootLogLimit,
  canCloseLinuxTerminal,
} from './components/terminal-lifecycle.ts';
import { downloadProgressLabel } from './components/app-download-progress.ts';

function same(actual, expected) {
  if (Object.is(actual, expected)) return true;
  if (typeof actual !== 'object' || typeof expected !== 'object' ||
      actual === null || expected === null) return false;
  if (Array.isArray(actual) !== Array.isArray(expected)) return false;
  const actualKeys = Object.keys(actual);
  if (actualKeys.length !== Object.keys(expected).length) return false;
  return actualKeys.every(key => Object.hasOwn(expected, key) &&
    same(actual[key], expected[key]));
}

function brief(value) {
  let text;
  try { text = JSON.stringify(value); } catch { text = undefined; }
  text = String(text ?? value);
  return text.length > 120 ? text.slice(0, 117) + '...' : text;
}

function harness(signal) {
  let passed = 0;
  const guard = () => { signal?.throwIfAborted(); };
  const fail = (name, detail) => {
    throw new Error(`Testing suite assertion failed: ${name}` +
      (detail ? ` (${detail})` : ''));
  };
  return {
    get passed() { return passed; },
    eq(name, actual, expected) {
      guard();
      if (!same(actual, expected)) {
        fail(name, `expected ${brief(expected)}, got ${brief(actual)}`);
      }
      passed += 1;
    },
    ok(name, condition) {
      guard();
      if (!condition) fail(name);
      passed += 1;
    },
    async rejects(name, run, verify) {
      guard();
      let error;
      try { await run(); } catch (caught) { error = caught; }
      guard();
      if (error === undefined) fail(name, 'expected a rejection');
      if (verify && !verify(error)) {
        fail(name, `unexpected error ${brief(error?.message ?? error)}`);
      }
      passed += 1;
    },
  };
}

function modelSetup(t) {
  t.ok('catalog entries carry id, name, size, context and backends',
    models.length > 0 && models.every(entry =>
      typeof entry.id === 'string' && entry.id !== '' &&
      typeof entry.name === 'string' && entry.name !== '' &&
      Number.isFinite(entry.bytes) && entry.bytes > 0 &&
      Number.isFinite(entry.contextTokens) && entry.contextTokens > 0 &&
      Array.isArray(entry.backends) && entry.backends.length > 0));
  t.eq('modelSize formats sub-gigabyte and gigabyte fixture sizes',
    [modelSize(0), modelSize(666184064), modelSize(2158123700)],
    ['0 MB', '666 MB', '2.16 GB']);
  t.eq('generation options clamp out-of-range control values',
    readGenerationOptions({ temp: '9', topP: '0', maxTokens: '99999' }),
    { temp: 2, top_p: 0.05, max_tokens: 4096 });
  t.eq('generation options fall back to defaults for non-numeric values',
    readGenerationOptions({ temp: 'x', topP: 'x', maxTokens: 'nope' }),
    { temp: 0.8, top_p: 0.9, max_tokens: 512 });
  t.eq('saved generation options keep finite numeric fields only',
    savedGenerationOptions({ temp: 0.3, top_p: '0.4', max_tokens: NaN }),
    { temp: 0.3 });
  const supported = models.find(entry => entry.id === '0.9B/1B-Q4_K_M');
  t.ok('supported catalog entry serializes thinking modes to template kwargs',
    supported !== undefined && thinkingSupported(supported) &&
    same(thinkingModesFor(supported), ['default', 'on', 'off']) &&
    same(thinkingChatTemplateKwargs(supported, 'on'),
      { enable_thinking: true, reasoning_effort: 'high' }) &&
    same(thinkingChatTemplateKwargs(supported, 'off'),
      { enable_thinking: false }) &&
    thinkingChatTemplateKwargs(supported, 'default') === undefined);
  const unsupported = models.find(entry => entry.id === 'k2-onnx');
  t.ok('unsupported catalog entry serializes no thinking kwargs',
    unsupported !== undefined && !thinkingSupported(unsupported) &&
    same(thinkingModesFor(unsupported), ['default']) &&
    thinkingChatTemplateKwargs(unsupported, 'off') === undefined);
}

function fixtureChatEngine(chunks, seen) {
  return {
    createChatCompletion(options) {
      seen.options = options;
      for (const chunk of chunks) options.onData(chunk);
    },
  };
}

async function chatSuite(t) {
  const fixtureMessages = [
    { role: 'user', content: 'fixture prompt' },
    { role: 'assistant', content: 'fixture reply' },
  ];
  t.eq('saved chat accepts the in-memory messages array form',
    savedChatFromValue(fixtureMessages),
    { messages: fixtureMessages, entries: undefined });
  t.ok('saved chat maps non-chat fixture values to an empty history',
    same(savedChatFromValue('text'), { messages: [], entries: undefined }) &&
    same(savedChatFromValue({ messages: 'no', entries: [] }),
      { messages: [], entries: undefined }) &&
    same(savedChatFromValue(null), { messages: [], entries: undefined }));
  const mixed = [
    { role: 'user', content: 'a' },
    { role: 'system', content: 'drop' },
    'drop',
    null,
    { role: 'assistant', content: 'b' },
    { role: 'tool', content: 'c' },
    { role: 'edit', content: 'd' },
    { content: 'no role' },
  ];
  t.ok('chat entries prefer stored entries and otherwise keep chat roles only',
    same(chatEntries({ messages: mixed, entries: undefined }),
      [mixed[0], mixed[4], mixed[5], mixed[6]]) &&
    same(chatEntries({ messages: mixed, entries: [{ anything: true }] }),
      [{ anything: true }]));

  const seen = {};
  const events = [];
  const chunks = [
    { prompt_progress: { total: 24, processed: 24 } },
    { choices: [{ delta: { reasoning_content: 'fixture thought' } }] },
    { choices: [{ delta: { content: 'Hello ' } }] },
    { choices: [{ delta: { content: 'fixture' }, finish_reason: 'stop' }] },
  ];
  const result = await completeChat(
    fixtureChatEngine(chunks, seen),
    {
      messages: fixtureMessages,
      temp: 0.3,
      top_p: 0.8,
      max_tokens: 99,
      chat_template_kwargs: { enable_thinking: false },
    },
    data => events.push(data));
  t.ok('completeChat assembles streamed fixture text and reasoning',
    same(result.choices[0].message,
      { role: 'assistant', content: 'Hello fixture' }) &&
    result.choices[0].finish_reason === 'stop' &&
    events[0]?.prompt?.total === 24 &&
    events.some(event => event.reasoningDelta === 'fixture thought') &&
    events.at(-1)?.stopReason === 'stop');
  t.ok('completeChat forwards sampling and template options to the fixture engine',
    seen.options?.stream === true &&
    seen.options?.return_progress === true &&
    seen.options?.timings_per_token === true &&
    seen.options?.temp === 0.3 &&
    seen.options?.top_p === 0.8 &&
    seen.options?.max_tokens === 99 &&
    same(seen.options?.chat_template_kwargs, { enable_thinking: false }) &&
    same(seen.options?.messages, fixtureMessages));
  await t.rejects('completeChat rejects a fixture stream that ends without finishing',
    () => completeChat(
      fixtureChatEngine([{ choices: [{ delta: { content: 'partial' } }] }], {}),
      { messages: fixtureMessages }),
    error => /before the model finished/.test(error?.message ?? ''));
  await t.rejects('completeChat rejects a finished fixture stream with no answer text',
    () => completeChat(
      fixtureChatEngine(
        [{ choices: [{ delta: {}, finish_reason: 'stop' }] }], {}),
      { messages: fixtureMessages }),
    error => /without an answer/.test(error?.message ?? ''));
  t.ok('assistantBlocks splits fixture prose and fenced code',
    same([...assistantBlocks('Before\n```sh\nrun fixture\n```\nAfter')],
      [
        { kind: 'prose', text: 'Before\n' },
        { kind: 'code', language: 'sh', text: 'run fixture\n' },
        { kind: 'prose', text: 'After' },
      ]) &&
    same([...assistantBlocks('plain\n```sh\nunfinished')],
      [{ kind: 'prose', text: 'plain\n```sh\nunfinished' }]));
}

function fixtureOmpEngine({
  contextTokens = ompK2LoadOptions.n_ctx,
  promptTokens = 12,
  streamChunks = [],
  hangAfterChunks = false,
} = {}) {
  const state = { calls: [], sawAbort: false };
  return {
    state,
    getLoadedContextInfo() { return { n_ctx: contextTokens }; },
    async createChatCompletion(parameters) {
      state.calls.push(parameters);
      if (!parameters.stream) {
        return {
          id: 'fixture-completion',
          object: 'chat.completion',
          model: 'k2',
          choices: [{
            index: 0,
            message: { role: 'assistant', content: 'fixture reply' },
            finish_reason: 'stop',
          }],
          usage: {
            prompt_tokens: promptTokens,
            completion_tokens: 3,
            total_tokens: promptTokens + 3,
          },
        };
      }
      // Production engines report progress asynchronously; deferring
      // keeps fixture callbacks out of the provider stream's start.
      await Promise.resolve();
      parameters.onData({ prompt_progress: { total: promptTokens } });
      for (const chunk of streamChunks) parameters.onData(chunk);
      if (hangAfterChunks) {
        return new Promise((resolve, reject) => {
          parameters.abortSignal.addEventListener('abort', () => {
            state.sawAbort = true;
            reject(parameters.abortSignal.reason);
          }, { once: true });
        });
      }
      return null;
    },
  };
}

function ompRequest(path, { method = 'POST', body, signal } = {}) {
  return new Request(`${ompModelBaseURL}${path}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
    ...(signal ? { signal } : {}),
  });
}

async function ompSuite(t, signal) {
  const messages = [{ role: 'user', content: 'fixture prompt' }];
  t.ok('provider manifest matches the production load limits',
    ompK2ModelsYAML.includes(`contextWindow: ${ompK2LoadOptions.n_ctx}`) &&
    ompK2ModelsYAML.includes(`maxTokens: ${ompK2MaxTokens}`) &&
    ompK2ModelsYAML.includes(ompModelBaseURL));

  const listEngine = fixtureOmpEngine();
  const listProvider = createOmpK2Provider(listEngine);
  const listResponse = await listProvider(ompRequest('/models', { method: 'GET' }));
  const listBody = await listResponse.json();
  t.ok('provider lists only the local fixture model',
    listResponse.status === 200 &&
    same(listBody.data,
      [{ id: 'k2', object: 'model', owned_by: 'local', created: 0 }]) &&
    listEngine.state.calls.length === 0);
  const unknownResponse = await listProvider(
    ompRequest('/unknown', { method: 'GET' }));
  const unknownBody = await unknownResponse.json();
  t.ok('provider rejects endpoints outside the local fixture surface',
    unknownResponse.status === 404 && unknownBody.error?.code === 'not_found');

  const plainEngine = fixtureOmpEngine({ promptTokens: 12 });
  const plainResponse = await createOmpK2Provider(plainEngine)(
    ompRequest('/chat/completions', {
      body: {
        model: 'k2',
        messages,
        temperature: 0.25,
        top_p: 0.8,
        max_tokens: 64,
        repetition_penalty: 1.1,
        seed: 7,
      },
      signal,
    }));
  const plainBody = await plainResponse.json();
  const forwarded = plainEngine.state.calls[0];
  t.ok('provider forwards fixture sampling options and renames the repetition penalty',
    plainResponse.status === 200 &&
    plainEngine.state.calls.length === 1 &&
    forwarded?.stream === false &&
    same(forwarded?.messages, messages) &&
    forwarded?.temperature === 0.25 &&
    forwarded?.top_p === 0.8 &&
    forwarded?.max_tokens === 64 &&
    forwarded?.repeat_penalty === 1.1 &&
    forwarded?.seed === 7 &&
    !(forwarded && 'repetition_penalty' in forwarded));
  t.eq('provider returns the fixture engine completion unchanged', plainBody, {
    id: 'fixture-completion',
    object: 'chat.completion',
    model: 'k2',
    choices: [{
      index: 0,
      message: { role: 'assistant', content: 'fixture reply' },
      finish_reason: 'stop',
    }],
    usage: { prompt_tokens: 12, completion_tokens: 3, total_tokens: 15 },
  });

  const streamChunks = [
    {
      id: 'fixture-1',
      choices: [{
        index: 0,
        delta: { role: 'assistant', content: 'fix' },
        finish_reason: null,
      }],
    },
    {
      id: 'fixture-2',
      choices: [{
        index: 0,
        delta: { content: 'ture' },
        finish_reason: 'stop',
      }],
    },
  ];
  const streamEngine = fixtureOmpEngine({ promptTokens: 9, streamChunks });
  const streamResponse = await createOmpK2Provider(streamEngine)(
    ompRequest('/chat/completions', {
      body: { model: 'k2', messages, stream: true, max_tokens: 32 },
      signal,
    }));
  const streamText = await streamResponse.text();
  const streamed = streamEngine.state.calls[0];
  t.ok('provider streams fixture chunks as SSE frames ending in DONE',
    streamResponse.status === 200 &&
    (streamResponse.headers.get('content-type') ?? '')
      .includes('text/event-stream') &&
    streamText ===
      streamChunks.map(chunk => `data: ${JSON.stringify(chunk)}\n\n`).join('') +
        'data: [DONE]\n\n' &&
    streamed?.stream === true &&
    streamed?.return_progress === true);

  const limitEngine = fixtureOmpEngine();
  const limitResponse = await createOmpK2Provider(limitEngine)(
    ompRequest('/chat/completions', {
      body: { model: 'k2', messages, max_tokens: ompK2LoadOptions.n_ctx },
    }));
  const limitBody = await limitResponse.json();
  t.ok('provider rejects an output limit that leaves no context room',
    limitResponse.status === 400 &&
    limitBody.error?.code === 'context_length_exceeded' &&
    limitEngine.state.calls.length === 0);

  const promptEngine = fixtureOmpEngine({
    promptTokens: ompK2LoadOptions.n_ctx - 4,
    streamChunks,
  });
  const promptResponse = await createOmpK2Provider(promptEngine)(
    ompRequest('/chat/completions', {
      body: { model: 'k2', messages, stream: true, max_tokens: 64 },
    }));
  const promptBody = await promptResponse.json();
  t.ok('provider rejects a streaming fixture prompt that fills the context',
    promptResponse.status === 400 &&
    promptBody.error?.code === 'context_length_exceeded');

  const smallEngine = fixtureOmpEngine({ contextTokens: 4096 });
  const smallResponse = await createOmpK2Provider(smallEngine)(
    ompRequest('/chat/completions', {
      body: { model: 'k2', messages, max_tokens: 16 },
    }));
  const smallBody = await smallResponse.json();
  t.ok('provider refuses a fixture engine loaded below the required context',
    smallResponse.status === 500 &&
    smallBody.error?.code === 'model_error' &&
    (smallBody.error?.message ?? '').includes(String(ompK2LoadOptions.n_ctx)));

  const abortedController = new AbortController();
  abortedController.abort();
  const abortedEngine = fixtureOmpEngine();
  await t.rejects('provider rejects a request whose signal is already aborted',
    () => createOmpK2Provider(abortedEngine)(
      ompRequest('/chat/completions', {
        body: { model: 'k2', messages },
        signal: abortedController.signal,
      })),
    error => error?.name === 'AbortError' &&
      abortedEngine.state.calls.length === 0);

  const cancelController = new AbortController();
  const cancelSignal = signal && typeof AbortSignal.any === 'function' ?
    AbortSignal.any([signal, cancelController.signal]) :
    cancelController.signal;
  const cancelEngine = fixtureOmpEngine({
    promptTokens: 5,
    streamChunks: [streamChunks[0]],
    hangAfterChunks: true,
  });
  const cancelResponse = await createOmpK2Provider(cancelEngine)(
    ompRequest('/chat/completions', {
      body: { model: 'k2', messages, stream: true, max_tokens: 16 },
      signal: cancelSignal,
    }));
  const reader = cancelResponse.body.getReader();
  const firstFrame = await reader.read();
  const firstText = new TextDecoder().decode(
    firstFrame.value ?? new Uint8Array());
  cancelController.abort();
  await reader.cancel().catch(() => {});
  t.ok('cancelling the request aborts the fixture engine stream',
    firstFrame.done === false &&
    firstText.includes('fixture-1') &&
    cancelEngine.state.sawAbort === true);
}

function uiSuite(t) {
  t.eq('terminal view shows controls for a ready idle browser fixture',
    terminalView({
      mode: 'omp',
      published: true,
      packageState: 'ready',
      browserOmpSupported: true,
      idle: true,
      openingFolder: false,
      hasRequest: false,
      hasProjectDirectory: true,
      hasOmpModel: true,
      hasModelController: false,
      hasOmpController: false,
      hasOmpScreen: false,
    }),
    {
      browser: true,
      linuxReady: true,
      canUse: true,
      trustHidden: false,
      ompStopHidden: true,
      ompHostHidden: true,
      linuxHidden: true,
      startHidden: false,
      installHidden: true,
      inferenceHidden: false,
      modesDisabled: false,
      projectDisabled: false,
      startDisabled: false,
      prepareDisabled: true,
    });
  t.eq('terminal view disables controls while a fixture request is busy',
    terminalView({
      mode: 'linux',
      published: true,
      packageState: 'ready',
      browserOmpSupported: false,
      idle: false,
      openingFolder: false,
      hasRequest: true,
      hasProjectDirectory: false,
      hasOmpModel: false,
      hasModelController: false,
      hasOmpController: false,
      hasOmpScreen: false,
    }),
    {
      browser: false,
      linuxReady: true,
      canUse: true,
      trustHidden: true,
      ompStopHidden: true,
      ompHostHidden: true,
      linuxHidden: false,
      startHidden: true,
      installHidden: true,
      inferenceHidden: false,
      modesDisabled: true,
      projectDisabled: true,
      startDisabled: true,
      prepareDisabled: false,
    });
  t.ok('terminal start predicates require mode, visibility and readiness',
    canStartLinuxTerminal({
      mode: 'linux', visible: true, published: true,
      packageState: 'ready', openingFolder: false, hasRequest: false,
      hasModelController: false,
    }) === true &&
    canStartLinuxTerminal({
      mode: 'linux', visible: true, published: true,
      packageState: 'missing', openingFolder: false, hasRequest: false,
      hasModelController: false,
    }) === false &&
    canStartBrowserTerminal({
      mode: 'omp', visible: true, trustHidden: false,
    }) === true &&
    canStartBrowserTerminal({
      mode: 'omp', visible: true, trustHidden: true,
    }) === false &&
    canCheckTerminalPackage({
      mode: 'linux', visible: true, published: true,
    }) === true &&
    canCheckTerminalPackage({
      mode: 'omp', visible: true, published: true,
    }) === false &&
    isCurrentTerminalPackageCheck(2, 2) === true &&
    isCurrentTerminalPackageCheck(2, 3) === false &&
    canCloseLinuxTerminal({ hasController: true, aborted: false }) === true &&
    canCloseLinuxTerminal({ hasController: true, aborted: true }) === false &&
    canCloseLinuxTerminal({ hasController: false, aborted: false }) === false);
  t.ok('terminal mode switch clears browser state and checks Linux packages',
    same(terminalModeSwitch('omp', 'linux'), {
      changed: true,
      clearBrowserTerminal: true,
      releaseTerminalModel: true,
      checkPackage: true,
    }) &&
    same(terminalModeSwitch('linux', 'omp'), {
      changed: true,
      clearBrowserTerminal: true,
      releaseTerminalModel: true,
      checkPackage: false,
    }) &&
    same(terminalModeSwitch('linux', 'linux'), {
      changed: false,
      clearBrowserTerminal: false,
      releaseTerminalModel: false,
      checkPackage: true,
    }));
  const trimmed = appendTerminalBootLog(
    'a'.repeat(terminalBootLogLimit + 1024), 'END');
  t.ok('boot log keeps only the newest fixture output within its limit',
    trimmed.length === terminalBootLogLimit &&
    trimmed.startsWith('a') &&
    trimmed.endsWith('END'));
  t.eq('download progress label formats percent and byte totals',
    [
      downloadProgressLabel('Downloading model', 524288, 1048576),
      downloadProgressLabel('Downloading model', 524288, 0),
    ],
    [
      { percent: 50, text: 'Downloading model · 50% · 0.5 MiB / 1.0 MiB' },
      { percent: undefined, text: 'Downloading model · 0.5 MiB' },
    ]);
}

const operations = new Map([
  ['model-setup', modelSetup],
  ['chat', chatSuite],
  ['omp', ompSuite],
  ['ui', uiSuite],
]);

export async function runTestingSuite(id, signal) {
  const run = operations.get(id);
  if (!run) throw new Error('Unknown testing suite.');
  if (signal !== undefined && typeof signal?.throwIfAborted !== 'function') {
    throw new TypeError('runTestingSuite requires an AbortSignal or undefined.');
  }
  signal?.throwIfAborted();
  const assertions = harness(signal);
  await run(assertions, signal);
  signal?.throwIfAborted();
  return assertions.passed;
}
