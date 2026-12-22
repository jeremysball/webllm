import type {ChatCompletionParams, Wllama} from '@wllama/wllama';
import {readableFailure} from '../runtime-diagnostics.js';
import type {OwnerRecorder} from '../runtime-diagnostics.js';

export const ompModelOrigin = 'https://webllm-model.invalid';
export const ompModelBaseURL = `${ompModelOrigin}/v1`;
export const ompK2LoadOptions = {
  n_ctx: 16_384,
  n_parallel: 1,
  ctx_shift: false,
  jinja: true,
  default_template_kwargs: {reasoning_effort: 'low'},
};
export const ompK2MaxTokens = 1024;

const modelId = 'k2';

export const ompK2ModelsYAML = `providers:
  browser-k2:
    baseUrl: ${ompModelBaseURL}
    api: openai-completions
    type: llama.cpp
    apiKey: browser-local
    models:
      - id: ${modelId}
        name: K2 in Browser
        reasoning: false
        input: [text]
        contextWindow: ${String(ompK2LoadOptions.n_ctx)}
        maxTokens: ${String(ompK2MaxTokens)}
        cost: {input: 0, output: 0, cacheRead: 0, cacheWrite: 0}
`;

const encoder = new TextEncoder();
const samplingFields = [
  'temperature', 'top_p', 'top_k', 'min_p', 'presence_penalty',
  'frequency_penalty', 'repeat_penalty', 'seed',
];

type Engine = Pick<Wllama, 'createChatCompletion' | 'getLoadedContextInfo'>;
type FetchModel = (request: Request) => Promise<Response>;
type ChatOptions = ChatCompletionParams & {max_tokens: number};
type ChatBody = Record<string, unknown> &
  Pick<ChatCompletionParams, 'messages' | 'tools'>;

class InvalidRequest extends Error {
  constructor(message: string, readonly code = 'invalid_request') {
    super(message);
  }
}

function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isChatBody(value: unknown): value is ChatBody {
  // The native OpenAI parser owns message and tool schema validation. Ensure
  // the JS Wllama wrapper gets the object/array shapes it reads before that.
  return typeof value === 'object' && value !== null &&
    'messages' in value && isArray(value.messages) &&
    value.messages.length > 0 && value.messages.every(message =>
      typeof message === 'object' && message !== null &&
      (!('content' in message) || !isArray(message.content) ||
        message.content.every(part =>
          typeof part === 'object' && part !== null &&
          'type' in part && part.type === 'text' &&
          'text' in part && typeof part.text === 'string')),
    ) && (!('tools' in value) || isArray(value.tools));
}

function chatOptions(body: ChatBody, capacity: number): ChatOptions {
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    throw new InvalidRequest('stream must be a boolean.');
  }
  const limit = body.max_completion_tokens ?? body.max_tokens ?? ompK2MaxTokens;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) {
    throw new InvalidRequest(
      'The completion limit must be a positive integer.',
    );
  }
  if (limit >= capacity) {
    throw new InvalidRequest(
      `K2 cannot reserve ${String(limit)} output tokens ` +
      `in ${String(capacity)} context tokens.`,
      'context_length_exceeded',
    );
  }
  if (body.n !== undefined && body.n !== 1) {
    throw new InvalidRequest('K2 supports one completion per request.');
  }

  const options: ChatOptions & Record<string, unknown> = {
    model: modelId,
    messages: body.messages,
    max_tokens: limit,
  };
  if (body.tools !== undefined) options.tools = body.tools;
  const choice = body.tool_choice;
  if (choice !== undefined) {
    if (choice !== 'auto' && choice !== 'none' && choice !== 'required') {
      throw new InvalidRequest(
        'K2 requires auto, none or required tool_choice.',
      );
    }
    options.tool_choice = choice;
  }
  for (const field of samplingFields) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new InvalidRequest(`${field} must be a finite number.`);
    }
    options[field] = value;
  }
  if (body.repetition_penalty !== undefined) {
    const value = body.repetition_penalty;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new InvalidRequest('repetition_penalty must be a finite number.');
    }
    options['repeat_penalty'] = value;
  }
  if (body.stop !== undefined) {
    const stop = body.stop;
    if (typeof stop !== 'string' &&
        (!isArray(stop) || stop.some(value => typeof value !== 'string'))) {
      throw new InvalidRequest('stop must be a string or an array of strings.');
    }
    options['stop'] = stop;
  }
  if (body.response_format !== undefined) {
    const format = body.response_format;
    if (typeof format !== 'object' || format === null || !('type' in format) ||
        (format.type !== 'text' && format.type !== 'json_object' &&
          format.type !== 'json_schema')) {
      throw new InvalidRequest('Unsupported response_format.');
    }
    const forwarded: Record<string, unknown> = options;
    forwarded['response_format'] = format;
  }
  const streamOptions = body.stream_options;
  if (typeof streamOptions === 'object' && streamOptions !== null &&
      'include_usage' in streamOptions &&
      streamOptions.include_usage === true) {
    options['stream_options'] = {include_usage: true};
  }
  return options;
}

function checkContext(prompt: number, output: number, capacity: number): void {
  if (prompt + output >= capacity) {
    throw new InvalidRequest(
      `K2 context is ${String(capacity)} tokens. ` +
      `The rendered prompt uses ${String(prompt)} and the request reserves ` +
      `${String(output)} for output. Shorten the session ` +
      'or lower the output limit.',
      'context_length_exceeded',
    );
  }
}

function streamCompletion(
  model: Engine,
  parameters: ChatOptions,
  capacity: number,
  requestSignal: AbortSignal,
  recorder: OwnerRecorder,
): Promise<Response> {
  const canceled = new AbortController();
  const signal = AbortSignal.any([requestSignal, canceled.signal]);
  return new Promise<Response>((resolve, reject) => {
    let opened = false;
    let sawToken = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        void Promise.resolve().then(() => model.createChatCompletion({
          ...parameters,
          stream: true,
          return_progress: true,
          abortSignal: signal,
          onData(chunk) {
            signal.throwIfAborted();
            if (chunk.prompt_progress) {
              // llama.cpp counts the native rendered prompt, including the
              // full stock OMP tool schemas. No estimate, trimming or retry.
              if (!opened) {
                recorder.observeGeneration({prompt: true});
                checkContext(
                  chunk.prompt_progress.total, parameters.max_tokens, capacity,
                );
                opened = true;
                resolve(new Response(body, {headers: {
                  'content-type': 'text/event-stream; charset=utf-8',
                  'cache-control': 'no-store',
                }}));
              }
              return;
            }
            if (!opened) {
              throw new Error('K2 did not report the rendered prompt size.');
            }
            if (!sawToken && chunk.choices.some(({delta}) => delta.content)) {
              sawToken = true;
              recorder.observeGeneration({tokens: 1});
            }
            const frame = `data: ${JSON.stringify(chunk)}\n\n`;
            controller.enqueue(encoder.encode(frame));
          },
        })).then(() => {
          if (!opened) throw new Error('K2 returned no completion.');
          signal.throwIfAborted();
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
          recorder.inferenceFinished();
          recorder.delivered();
        }).catch((error: unknown) => {
          if (!opened) {
            reject(error instanceof Error ? error :
              new Error(readableFailure(error)));
          } else {
            recorder.inferenceFinished();
            if (signal.aborted) recorder.failWith('AbortError');
            else recorder.fail(error);
            if (!canceled.signal.aborted) controller.error(error);
          }
        });
      },
      cancel() { canceled.abort(); },
    });
  });
}

function errorResponse(
  message: string, status: number, code: string,
): Response {
  const type = status < 500 ? 'invalid_request_error' : 'server_error';
  return Response.json({error: {message, type, code}}, {status});
}

/** Local OpenAI-compatible provider; runtime owns the fetch interception. */
export function createOmpK2Provider(
  model: Engine, recorder: OwnerRecorder,
): FetchModel {
  return async request => {
    const {origin, pathname} = new URL(request.url);
    if (origin !== ompModelOrigin ||
        (pathname !== '/v1/models' && pathname !== '/v1/chat/completions')) {
      return errorResponse('Unknown K2 endpoint.', 404, 'not_found');
    }
    if (pathname === '/v1/models' && request.method === 'GET') {
      return Response.json({object: 'list', data: [{
        id: modelId, object: 'model', owned_by: 'local', created: 0,
      }]});
    }
    if (pathname !== '/v1/chat/completions' || request.method !== 'POST') {
      return errorResponse('Unsupported method.', 405, 'method_not_allowed');
    }
    recorder.beginRequest();
    let inferring = false;
    try {
      request.signal.throwIfAborted();
      const payload: {json(): Promise<unknown>} = request;
      const body = await payload.json();
      if (!isChatBody(body)) {
        throw new InvalidRequest('K2 requires a nonempty text messages array.');
      }
      if (body.model !== modelId) {
        recorder.failWith('RequestFailed');
        return errorResponse('Only the local k2 model exists.', 404,
          'model_not_found');
      }
      const capacity = model.getLoadedContextInfo().n_ctx;
      if (capacity < ompK2LoadOptions.n_ctx) {
        const required = ompK2LoadOptions.n_ctx;
        throw new Error(
          `Prepare K2 with ${String(required)} context tokens for OMP; ` +
          `the loaded instance has ${String(capacity)}.`,
        );
      }
      const options = chatOptions(body, capacity);
      request.signal.throwIfAborted();
      recorder.inferenceStarted();
      inferring = true;
      if (body.stream === true) {
        return await streamCompletion(model, options, capacity, request.signal,
          recorder);
      }
      const result = await model.createChatCompletion({
        ...options, stream: false, abortSignal: request.signal,
      });
      request.signal.throwIfAborted();
      checkContext(result.usage.prompt_tokens, options.max_tokens, capacity);
      const response = Response.json(result);
      recorder.inferenceFinished();
      recorder.delivered();
      return response;
    } catch (error) {
      if (inferring) recorder.inferenceFinished();
      if (request.signal.aborted) recorder.failWith('AbortError');
      else recorder.fail(error);
      request.signal.throwIfAborted();
      if (error instanceof InvalidRequest) {
        return errorResponse(error.message, 400, error.code);
      }
      if (error instanceof SyntaxError) {
        return errorResponse('Malformed request JSON.', 400, 'invalid_request');
      }
      const message = readableFailure(error);
      if (message.includes('exceeds the available context size')) {
        return errorResponse(message, 400, 'context_length_exceeded');
      }
      return errorResponse(message, 500, 'model_error');
    }
  };
}
