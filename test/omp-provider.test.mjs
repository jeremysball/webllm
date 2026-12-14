// Characterize the local OpenAI-compatible OMP provider (k2.ts) and the
// backend-neutral contract it is being refactored onto (contract.ts /
// provider.ts). No browser, no model: a fake engine stands in for Wllama.
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {
  createOmpK2Provider, createWllamaLocalEngine, ompK2LoadOptions,
  ompK2MaxTokens, ompK2ModelsYAML, ompModelBaseURL, ompModelOrigin,
} from '../public/components/omp-provider/k2.ts';
import {ContextLengthExceededError} from '../public/components/omp-provider/contract.ts';
import {createLocalChatProvider} from '../public/components/omp-provider/provider.ts';

const origin = ompModelOrigin;
const chatUrl = `${origin}/v1/chat/completions`;
const modelsUrl = `${origin}/v1/models`;
const userMessage = {role: 'user', content: 'hello'};

function completion(promptTokens = 10, content = 'hi') {
  return {
    id: 'chatcmpl-1', object: 'chat.completion', created: 0, model: 'k2',
    choices: [{
      index: 0, finish_reason: 'stop', logprobs: null,
      message: {role: 'assistant', content},
    }],
    usage: {prompt_tokens: promptTokens, completion_tokens: 2,
      total_tokens: promptTokens + 2},
  };
}

function chunk(content = 'hi') {
  return {
    id: 'chatcmpl-1', object: 'chat.completion.chunk', created: 0,
    model: 'k2', logprobs: null,
    choices: [{index: 0, delta: {role: 'assistant', content},
      finish_reason: 'stop'}],
  };
}

function fakeEngine({nCtx = 16384, onComplete, onStream} = {}) {
  const calls = [];
  return {
    calls,
    getLoadedContextInfo() {
      return {n_ctx: nCtx};
    },
    async createChatCompletion(params) {
      calls.push(params);
      if (params.stream) {
        // Real Wllama invokes onData asynchronously; a synchronous fake
        // would fire before the provider's stream body exists.
        await Promise.resolve();
        if (onStream) return onStream(params);
        params.onData({prompt_progress: {total: 10, processed: 10,
          cache: 0, time_ms: 1}, choices: []});
        params.onData(chunk());
        return undefined;
      }
      if (onComplete) return onComplete(params);
      return completion();
    },
  };
}

function providerFor(engine) {
  return createOmpK2Provider(engine);
}

async function postChat(fetchModel, body, {raw, signal, url = chatUrl} = {}) {
  return fetchModel(new Request(url, {
    method: 'POST', headers: {'content-type': 'application/json'},
    body: raw ?? JSON.stringify(body),
    ...(signal ? {signal} : {}),
  }));
}

async function errorOf(response) {
  assert.match(response.headers.get('content-type') ?? '',
    /^application\/json/);
  const body = await response.json();
  return body.error;
}

test('models endpoint lists only the local k2 model', async () => {
  const fetchModel = providerFor(fakeEngine());
  const response = await fetchModel(new Request(modelsUrl));
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), {object: 'list', data: [{
    id: 'k2', object: 'model', owned_by: 'local', created: 0,
  }]});
});

test('unknown origins and paths are 404, wrong methods are 405', async () => {
  const fetchModel = providerFor(fakeEngine());
  const offOrigin = await fetchModel(
    new Request('https://elsewhere.invalid/v1/models'));
  assert.equal(offOrigin.status, 404);
  assert.deepEqual(await errorOf(offOrigin),
    {message: 'Unknown K2 endpoint.', type: 'invalid_request_error',
      code: 'not_found'});

  const offPath = await fetchModel(new Request(`${origin}/v1/nope`));
  assert.equal(offPath.status, 404);
  assert.equal((await errorOf(offPath)).code, 'not_found');

  const postModels = await fetchModel(
    new Request(modelsUrl, {method: 'POST'}));
  assert.equal(postModels.status, 405);
  assert.deepEqual(await errorOf(postModels),
    {message: 'Unsupported method.', type: 'invalid_request_error',
      code: 'method_not_allowed'});

  const getChat = await fetchModel(new Request(chatUrl));
  assert.equal(getChat.status, 405);
});

test('k2 constants and models YAML are unchanged', () => {
  assert.equal(ompModelOrigin, 'https://webllm-model.invalid');
  assert.equal(ompModelBaseURL, 'https://webllm-model.invalid/v1');
  assert.deepEqual(ompK2LoadOptions, {
    n_ctx: 16_384, n_parallel: 1, ctx_shift: false, jinja: true,
    default_template_kwargs: {reasoning_effort: 'low'},
  });
  assert.equal(ompK2MaxTokens, 1024);
  assert.match(ompK2ModelsYAML,
    /baseUrl: https:\/\/webllm-model\.invalid\/v1/);
  assert.match(ompK2ModelsYAML, /- id: k2/);
  assert.match(ompK2ModelsYAML, /contextWindow: 16384/);
  assert.match(ompK2ModelsYAML, /maxTokens: 1024/);
  assert.match(ompK2ModelsYAML, /api: openai-completions/);
});

test('non-streaming forwards validated options and returns the result verbatim', async () => {
  const engine = fakeEngine();
  const fetchModel = providerFor(engine);
  const tools = [{type: 'function', function: {name: 'read',
    parameters: {type: 'object', properties: {path: {type: 'string'}}}}}];
  const response = await postChat(fetchModel, {
    model: 'k2', messages: [userMessage], tools, tool_choice: 'required',
    max_completion_tokens: 64, max_tokens: 999,
    temperature: 0.7, top_p: 0.9, top_k: 40, min_p: 0.05,
    presence_penalty: 0.1, frequency_penalty: 0.2,
    repeat_penalty: 1.1, repetition_penalty: 1.2, seed: 42,
    stop: ['END'], response_format: {type: 'json_object'},
    stream_options: {include_usage: true},
    logit_bias: {1: 2}, user: 'ignored',
  });
  assert.equal(response.status, 200);
  assert.deepEqual(await response.json(), completion());
  assert.equal(engine.calls.length, 1);
  const params = engine.calls[0];
  assert.deepEqual(Object.keys(params).sort(), [
    'frequency_penalty', 'max_tokens', 'messages', 'min_p', 'model',
    'presence_penalty', 'repeat_penalty', 'response_format', 'seed',
    'stop', 'stream', 'stream_options', 'temperature', 'tool_choice',
    'tools', 'top_k', 'top_p', 'abortSignal',
  ].sort());
  assert.equal(params.model, 'k2');
  assert.deepEqual(params.messages, [userMessage]);
  assert.equal(params.max_tokens, 64);
  assert.equal(params.temperature, 0.7);
  assert.equal(params.top_p, 0.9);
  assert.equal(params.top_k, 40);
  assert.equal(params.min_p, 0.05);
  assert.equal(params.presence_penalty, 0.1);
  assert.equal(params.frequency_penalty, 0.2);
  // repetition_penalty is validated second and wins over repeat_penalty.
  assert.equal(params.repeat_penalty, 1.2);
  assert.equal(params.seed, 42);
  assert.deepEqual(params.stop, ['END']);
  assert.deepEqual(params.response_format, {type: 'json_object'});
  assert.deepEqual(params.stream_options, {include_usage: true});
  assert.deepEqual(params.tools, tools);
  assert.equal(params.tool_choice, 'required');
  assert.equal(params.stream, false);
  assert.ok(params.abortSignal instanceof AbortSignal);
});

test('defaults: max_tokens 1024, include_usage only forwarded when true', async () => {
  const engine = fakeEngine();
  const fetchModel = providerFor(engine);
  await postChat(fetchModel, {model: 'k2', messages: [userMessage],
    stream_options: {include_usage: false}});
  assert.equal(engine.calls[0].max_tokens, 1024);
  assert.equal('stream_options' in engine.calls[0], false);
  assert.equal('tools' in engine.calls[0], false);
  assert.equal('tool_choice' in engine.calls[0], false);
});

test('the provider never synthesizes tool calls or alters content', async () => {
  const fetchModel = providerFor(fakeEngine({
    onComplete: () => completion(10, 'plain answer'),
  }));
  const response = await postChat(fetchModel, {
    model: 'k2', messages: [userMessage], tool_choice: 'none',
    tools: [{type: 'function', function: {name: 'read'}}],
  });
  const body = await response.json();
  assert.equal(body.choices[0].message.content, 'plain answer');
  assert.equal('tool_calls' in body.choices[0].message, false);
});

const invalidCases = [
  ['empty messages', {model: 'k2', messages: []}, 400, 'invalid_request',
    'K2 requires a nonempty text messages array.'],
  ['non-text content part', {model: 'k2', messages: [
    {role: 'user', content: [{type: 'image', data: 'x'}]}]},
    400, 'invalid_request', 'K2 requires a nonempty text messages array.'],
  ['missing messages', {model: 'k2'}, 400, 'invalid_request',
    'K2 requires a nonempty text messages array.'],
  ['non-boolean stream', {model: 'k2', messages: [userMessage],
    stream: 'yes'}, 400, 'invalid_request', 'stream must be a boolean.'],
  ['zero max_tokens', {model: 'k2', messages: [userMessage],
    max_tokens: 0}, 400, 'invalid_request',
    'The completion limit must be a positive integer.'],
  ['fractional max_tokens', {model: 'k2', messages: [userMessage],
    max_tokens: 1.5}, 400, 'invalid_request',
    'The completion limit must be a positive integer.'],
  ['string max_completion_tokens', {model: 'k2', messages: [userMessage],
    max_completion_tokens: '10'}, 400, 'invalid_request',
    'The completion limit must be a positive integer.'],
  ['max_tokens reaching capacity', {model: 'k2', messages: [userMessage],
    max_tokens: 16384}, 400, 'context_length_exceeded',
    'K2 cannot reserve 16384 output tokens in 16384 context tokens.'],
  ['n above one', {model: 'k2', messages: [userMessage], n: 2},
    400, 'invalid_request', 'K2 supports one completion per request.'],
  ['named tool_choice', {model: 'k2', messages: [userMessage],
    tool_choice: {type: 'function', function: {name: 'read'}}},
    400, 'invalid_request',
    'K2 requires auto, none or required tool_choice.'],
  ['string temperature', {model: 'k2', messages: [userMessage],
    temperature: 'hot'}, 400, 'invalid_request',
    'temperature must be a finite number.'],
  ['null top_k', {model: 'k2', messages: [userMessage], top_k: null},
    400, 'invalid_request', 'top_k must be a finite number.'],
  ['string repetition_penalty', {model: 'k2', messages: [userMessage],
    repetition_penalty: 'x'}, 400, 'invalid_request',
    'repetition_penalty must be a finite number.'],
  ['string repeat_penalty', {model: 'k2', messages: [userMessage],
    repeat_penalty: 'x'}, 400, 'invalid_request',
    'repeat_penalty must be a finite number.'],
  ['numeric stop', {model: 'k2', messages: [userMessage], stop: 42},
    400, 'invalid_request',
    'stop must be a string or an array of strings.'],
  ['non-string stop entry', {model: 'k2', messages: [userMessage],
    stop: [1]}, 400, 'invalid_request',
    'stop must be a string or an array of strings.'],
  ['unknown response_format', {model: 'k2', messages: [userMessage],
    response_format: {type: 'bogus'}}, 400, 'invalid_request',
    'Unsupported response_format.'],
  ['string response_format', {model: 'k2', messages: [userMessage],
    response_format: 'text'}, 400, 'invalid_request',
    'Unsupported response_format.'],
];

for (const [name, body, status, code, message] of invalidCases) {
  test(`invalid request: ${name}`, async () => {
    const engine = fakeEngine();
    const response = await postChat(providerFor(engine), body);
    assert.equal(response.status, status);
    assert.deepEqual(await errorOf(response),
      {message, type: 'invalid_request_error', code});
    assert.equal(engine.calls.length, 0);
  });
}

test('unknown model is 404 model_not_found before any generation', async () => {
  const engine = fakeEngine();
  const response = await postChat(providerFor(engine),
    {model: 'other', messages: [userMessage]});
  assert.equal(response.status, 404);
  assert.deepEqual(await errorOf(response), {
    message: 'Only the local k2 model exists.',
    type: 'invalid_request_error', code: 'model_not_found'});
  assert.equal(engine.calls.length, 0);
});

test('malformed JSON is a 400 invalid_request', async () => {
  const response = await postChat(providerFor(fakeEngine()), null,
    {raw: '{nope'});
  assert.equal(response.status, 400);
  assert.deepEqual(await errorOf(response), {
    message: 'Malformed request JSON.', type: 'invalid_request_error',
    code: 'invalid_request'});
});

test('a loaded context below the OMP requirement is a 500 model_error', async () => {
  const engine = fakeEngine({nCtx: 8192});
  const response = await postChat(providerFor(engine),
    {model: 'k2', messages: [userMessage]});
  assert.equal(response.status, 500);
  assert.deepEqual(await errorOf(response), {
    message: 'Prepare K2 with 16384 context tokens for OMP; ' +
      'the loaded instance has 8192.',
    type: 'server_error', code: 'model_error'});
  assert.equal(engine.calls.length, 0);
});

test('engine errors map by message: context overflow 400, others 500', async () => {
  const overflow = providerFor(fakeEngine({
    onComplete: () => {
      throw new Error('prompt exceeds the available context size');
    },
  }));
  const overflowResponse = await postChat(overflow,
    {model: 'k2', messages: [userMessage]});
  assert.equal(overflowResponse.status, 400);
  assert.deepEqual(await errorOf(overflowResponse), {
    message: 'prompt exceeds the available context size',
    type: 'invalid_request_error', code: 'context_length_exceeded'});

  const boom = providerFor(fakeEngine({
    onComplete: () => {
      throw new Error('boom');
    },
  }));
  const boomResponse = await postChat(boom,
    {model: 'k2', messages: [userMessage]});
  assert.equal(boomResponse.status, 500);
  assert.deepEqual(await errorOf(boomResponse), {
    message: 'boom', type: 'server_error', code: 'model_error'});
});

test('non-streaming context check happens after generation (current behavior)', async () => {
  const engine = fakeEngine({onComplete: () => completion(16000)});
  const response = await postChat(providerFor(engine),
    {model: 'k2', messages: [userMessage]});
  assert.equal(response.status, 400);
  assert.deepEqual(await errorOf(response), {
    message: 'K2 context is 16384 tokens. The rendered prompt uses ' +
      '16000 and the request reserves 1024 for output. Shorten the ' +
      'session or lower the output limit.',
    type: 'invalid_request_error', code: 'context_length_exceeded'});
  assert.equal(engine.calls.length, 1);
});

test('a pre-aborted request signal rejects with AbortError', async () => {
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    postChat(providerFor(fakeEngine()),
      {model: 'k2', messages: [userMessage]}, {signal: controller.signal}),
    error => error?.name === 'AbortError');
});

test('streaming: progress gates the response, chunks forward verbatim, then [DONE]', async () => {
  const engine = fakeEngine({onStream(params) {
    assert.equal(params.stream, true);
    assert.equal(params.return_progress, true);
    assert.ok(params.abortSignal instanceof AbortSignal);
    params.onData({prompt_progress: {total: 10, processed: 10,
      cache: 0, time_ms: 1}, choices: []});
    params.onData({prompt_progress: {total: 10, processed: 10,
      cache: 0, time_ms: 1}, choices: []});
    params.onData(chunk('hello '));
    params.onData(chunk('there'));
  }});
  const response = await postChat(providerFor(engine),
    {model: 'k2', messages: [userMessage], stream: true});
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('content-type'),
    'text/event-stream; charset=utf-8');
  assert.equal(response.headers.get('cache-control'), 'no-store');
  const text = await response.text();
  assert.equal(text,
    `data: ${JSON.stringify(chunk('hello '))}\n\n` +
    `data: ${JSON.stringify(chunk('there'))}\n\n` +
    'data: [DONE]\n\n');
});

test('streaming: rendered prompt over capacity is a 400 before any SSE frame', async () => {
  const engine = fakeEngine({onStream(params) {
    params.onData({prompt_progress: {total: 16000, processed: 16000,
      cache: 0, time_ms: 1}, choices: []});
  }});
  const response = await postChat(providerFor(engine),
    {model: 'k2', messages: [userMessage], stream: true});
  assert.equal(response.status, 400);
  assert.deepEqual(await errorOf(response), {
    message: 'K2 context is 16384 tokens. The rendered prompt uses ' +
      '16000 and the request reserves 1024 for output. Shorten the ' +
      'session or lower the output limit.',
    type: 'invalid_request_error', code: 'context_length_exceeded'});
});

test('streaming: a payload chunk before prompt progress is a 500', async () => {
  const engine = fakeEngine({onStream(params) {
    params.onData(chunk());
  }});
  const response = await postChat(providerFor(engine),
    {model: 'k2', messages: [userMessage], stream: true});
  assert.equal(response.status, 500);
  assert.deepEqual(await errorOf(response), {
    message: 'K2 did not report the rendered prompt size.',
    type: 'server_error', code: 'model_error'});
});

test('streaming: ending without chunks is a 500', async () => {
  const engine = fakeEngine({onStream() {}});
  const response = await postChat(providerFor(engine),
    {model: 'k2', messages: [userMessage], stream: true});
  assert.equal(response.status, 500);
  assert.deepEqual(await errorOf(response), {
    message: 'K2 returned no completion.', type: 'server_error',
    code: 'model_error'});
});

test('streaming: an engine error after open errors the body stream', async () => {
  const engine = fakeEngine({onStream(params) {
    params.onData({prompt_progress: {total: 10, processed: 10,
      cache: 0, time_ms: 1}, choices: []});
    params.onData(chunk());
    throw new Error('mid boom');
  }});
  const response = await postChat(providerFor(engine),
    {model: 'k2', messages: [userMessage], stream: true});
  assert.equal(response.status, 200);
  await assert.rejects(response.text(), /mid boom/);
});

// --- Backend-neutral provider (contract.ts / provider.ts) ---

function neutralEngine({capacity = 8192, onComplete, onStream} = {}) {
  const calls = [];
  return {
    calls,
    contextCapacity() {
      return capacity;
    },
    async complete(request, signal) {
      calls.push({kind: 'complete', request, signal});
      if (onComplete) return onComplete(request, signal);
      return {promptTokens: 7, payload: {id: 'neutral-resp',
        object: 'chat.completion', model: 'neutral-1', choices: [{
          index: 0, finish_reason: 'stop',
          message: {role: 'assistant', content: 'neutral answer'}}],
        usage: {prompt_tokens: 7, completion_tokens: 3, total_tokens: 10}}};
    },
    async stream(request, signal, onChunk) {
      calls.push({kind: 'stream', request, signal});
      if (onStream) return onStream(request, signal, onChunk);
      onChunk({promptProgress: {total: 7}});
      onChunk({payload: chunk('neutral')});
    },
  };
}

const neutralConfig = {
  origin, modelId: 'neutral-1', label: 'Neutral',
  requiredContextTokens: 4096, defaultMaxTokens: 16,
};

test('neutral provider: models list and complete() request/response', async () => {
  const engine = neutralEngine();
  const fetchModel = createLocalChatProvider(engine, neutralConfig);
  const models = await fetchModel(new Request(modelsUrl));
  assert.deepEqual((await models.json()).data.map(model => model.id),
    ['neutral-1']);

  const response = await postChat(fetchModel, {
    model: 'neutral-1', messages: [userMessage],
    max_completion_tokens: 5, max_tokens: 999,
    temperature: 0.5, top_p: 0.8, repetition_penalty: 1.3,
    tools: [{type: 'function', function: {name: 'read'}}],
    tool_choice: 'auto', stop: 'END',
    response_format: {type: 'json_object'},
    stream_options: {include_usage: true},
  });
  assert.equal(response.status, 200);
  assert.equal((await response.json()).choices[0].message.content,
    'neutral answer');
  assert.equal(engine.calls.length, 1);
  const {request, signal} = engine.calls[0];
  assert.equal(engine.calls[0].kind, 'complete');
  assert.deepEqual(request.messages, [userMessage]);
  assert.equal(request.maxTokens, 5);
  assert.deepEqual(request.sampling,
    {temperature: 0.5, topP: 0.8, repeatPenalty: 1.3});
  assert.deepEqual(request.tools,
    [{type: 'function', function: {name: 'read'}}]);
  assert.equal(request.toolChoice, 'auto');
  assert.equal(request.stop, 'END');
  assert.deepEqual(request.responseFormat, {type: 'json_object'});
  assert.equal(request.includeUsage, true);
  assert.ok(signal instanceof AbortSignal);
});

test('neutral provider: default max tokens come from config', async () => {
  const engine = neutralEngine();
  const fetchModel = createLocalChatProvider(engine, neutralConfig);
  await postChat(fetchModel, {model: 'neutral-1', messages: [userMessage]});
  assert.equal(engine.calls[0].request.maxTokens, 16);
  assert.deepEqual(engine.calls[0].request.sampling, {});
});

test('neutral provider: capacity below the requirement is a 500 naming the label', async () => {
  const fetchModel = createLocalChatProvider(
    neutralEngine({capacity: 2048}), neutralConfig);
  const response = await postChat(fetchModel,
    {model: 'neutral-1', messages: [userMessage]});
  assert.equal(response.status, 500);
  assert.deepEqual(await errorOf(response), {
    message: 'Prepare Neutral with 4096 context tokens for OMP; ' +
      'the loaded instance has 2048.',
    type: 'server_error', code: 'model_error'});
});

test('neutral provider: ContextLengthExceededError maps to 400 context_length_exceeded', async () => {
  const fetchModel = createLocalChatProvider(neutralEngine({
    onComplete: () => {
      throw new ContextLengthExceededError('rendered prompt too big');
    },
  }), neutralConfig);
  const response = await postChat(fetchModel,
    {model: 'neutral-1', messages: [userMessage]});
  assert.equal(response.status, 400);
  assert.deepEqual(await errorOf(response), {
    message: 'rendered prompt too big', type: 'invalid_request_error',
    code: 'context_length_exceeded'});
});

test('neutral provider: a synchronous streaming engine still frames SSE correctly', async () => {
  // No await before onChunk: the adapter reports progress synchronously,
  // before the provider's stream body would exist in the old structure.
  const engine = neutralEngine({onStream(request, signal, onChunk) {
    onChunk({promptProgress: {total: 7}});
    onChunk({payload: chunk('sync ')});
    onChunk({payload: chunk('engine')});
  }});
  const fetchModel = createLocalChatProvider(engine, neutralConfig);
  const response = await postChat(fetchModel,
    {model: 'neutral-1', messages: [userMessage], stream: true});
  assert.equal(response.status, 200);
  assert.equal(await response.text(),
    `data: ${JSON.stringify(chunk('sync '))}\n\n` +
    `data: ${JSON.stringify(chunk('engine'))}\n\n` +
    'data: [DONE]\n\n');
});

test('neutral provider: streaming gate uses config label and capacity', async () => {
  const engine = neutralEngine({onStream(request, signal, onChunk) {
    onChunk({promptProgress: {total: 8180}});
  }});
  const fetchModel = createLocalChatProvider(engine, neutralConfig);
  const response = await postChat(fetchModel,
    {model: 'neutral-1', messages: [userMessage], stream: true});
  assert.equal(response.status, 400);
  assert.deepEqual(await errorOf(response), {
    message: 'Neutral context is 8192 tokens. The rendered prompt ' +
      'uses 8180 and the request reserves 16 for output. Shorten ' +
      'the session or lower the output limit.',
    type: 'invalid_request_error', code: 'context_length_exceeded'});
});

test('neutral provider: payload before progress is a 500 naming the label', async () => {
  const engine = neutralEngine({onStream(request, signal, onChunk) {
    onChunk({payload: chunk()});
  }});
  const fetchModel = createLocalChatProvider(engine, neutralConfig);
  const response = await postChat(fetchModel,
    {model: 'neutral-1', messages: [userMessage], stream: true});
  assert.equal(response.status, 500);
  assert.equal((await errorOf(response)).message,
    'Neutral did not report the rendered prompt size.');
});

test('wllama adapter: capacity, complete mapping and overflow translation', async () => {
  const engine = fakeEngine();
  const adapter = createWllamaLocalEngine(engine);
  assert.equal(adapter.contextCapacity(), 16384);
  const result = await adapter.complete({
    messages: [userMessage], maxTokens: 32,
    sampling: {temperature: 0.7, topP: 0.9, repeatPenalty: 1.2, seed: 42},
    toolChoice: 'none', includeUsage: true,
  }, new AbortController().signal);
  assert.equal(result.promptTokens, 10);
  assert.deepEqual(result.payload, completion());
  const params = engine.calls[0];
  assert.equal(params.model, 'k2');
  assert.equal(params.max_tokens, 32);
  assert.equal(params.temperature, 0.7);
  assert.equal(params.top_p, 0.9);
  assert.equal(params.repeat_penalty, 1.2);
  assert.equal(params.seed, 42);
  assert.equal(params.tool_choice, 'none');
  assert.deepEqual(params.stream_options, {include_usage: true});
  assert.equal(params.stream, false);

  const overflowing = createWllamaLocalEngine(fakeEngine({
    onComplete: () => {
      throw new Error('x exceeds the available context size y');
    },
  }));
  await assert.rejects(
    overflowing.complete({messages: [userMessage], maxTokens: 1,
      sampling: {}}, new AbortController().signal),
    error => error instanceof ContextLengthExceededError &&
      error.message === 'x exceeds the available context size y');
});

test('streaming: cancelling the body aborts the engine signal', async () => {
  let engineSignal;
  const engine = fakeEngine({onStream(params) {
    engineSignal = params.abortSignal;
    params.onData({prompt_progress: {total: 10, processed: 10,
      cache: 0, time_ms: 1}, choices: []});
    params.onData(chunk());
    return new Promise(resolve => {
      params.abortSignal.addEventListener('abort', resolve, {once: true});
    });
  }});
  const response = await postChat(providerFor(engine),
    {model: 'k2', messages: [userMessage], stream: true});
  const reader = response.body.getReader();
  await reader.read();
  await reader.cancel();
  assert.equal(engineSignal.aborted, true);
});
