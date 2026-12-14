// OpenAI-compatible HTTP surface for a local chat engine: routing,
// request validation, context gating and SSE framing. Backend-neutral —
// the engine (see contract.ts) is the only model-specific part. The OMP
// runtime owns fetch interception and points it at the returned fetch.

import {ContextLengthExceededError} from './contract.ts';
import type {
  LocalChatEngine, LocalChatMessage, LocalChatTool, LocalCompletionRequest,
  LocalResponseFormat, LocalSampling,
} from './contract.ts';

export interface LocalProviderConfig {
  origin: string;
  modelId: string;
  /** Human label used in error messages, e.g. 'K2'. */
  label: string;
  requiredContextTokens: number;
  defaultMaxTokens: number;
}

export type LocalModelFetch = (request: Request) => Promise<Response>;

const encoder = new TextEncoder();
const samplingFields = [
  ['temperature', 'temperature'],
  ['top_p', 'topP'],
  ['top_k', 'topK'],
  ['min_p', 'minP'],
  ['presence_penalty', 'presencePenalty'],
  ['frequency_penalty', 'frequencyPenalty'],
  ['repeat_penalty', 'repeatPenalty'],
  ['seed', 'seed'],
] as const;

type ChatBody = Record<string, unknown> & {
  messages: LocalChatMessage[];
  tools?: LocalChatTool[];
};

class InvalidRequest extends Error {
  readonly code: string;
  constructor(message: string, code = 'invalid_request') {
    super(message);
    this.code = code;
  }
}

function isArray(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function isChatBody(value: unknown): value is ChatBody {
  // The native OpenAI parser owns message and tool schema validation. Ensure
  // the engine gets the object/array shapes it reads before that.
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

function isStringArray(value: unknown): value is string[] {
  return isArray(value) &&
    value.every(item => typeof item === 'string');
}

function isResponseFormat(value: unknown): value is LocalResponseFormat {
  return typeof value === 'object' && value !== null &&
    'type' in value && (value.type === 'text' ||
      value.type === 'json_object' || value.type === 'json_schema');
}

function completionRequest(
  body: ChatBody, capacity: number, config: LocalProviderConfig,
): LocalCompletionRequest {
  if (body.stream !== undefined && typeof body.stream !== 'boolean') {
    throw new InvalidRequest('stream must be a boolean.');
  }
  const limit = body.max_completion_tokens ?? body.max_tokens ??
    config.defaultMaxTokens;
  if (typeof limit !== 'number' || !Number.isSafeInteger(limit) || limit < 1) {
    throw new InvalidRequest(
      'The completion limit must be a positive integer.',
    );
  }
  if (limit >= capacity) {
    throw new InvalidRequest(
      `${config.label} cannot reserve ${String(limit)} output tokens ` +
      `in ${String(capacity)} context tokens.`,
      'context_length_exceeded',
    );
  }
  if (body.n !== undefined && body.n !== 1) {
    throw new InvalidRequest(
      `${config.label} supports one completion per request.`,
    );
  }

  const sampling: LocalSampling = {};
  for (const [field, key] of samplingFields) {
    const value = body[field];
    if (value === undefined) continue;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new InvalidRequest(`${field} must be a finite number.`);
    }
    sampling[key] = value;
  }
  if (body.repetition_penalty !== undefined) {
    const value = body.repetition_penalty;
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      throw new InvalidRequest('repetition_penalty must be a finite number.');
    }
    // Validated after repeat_penalty and therefore wins, as before.
    sampling.repeatPenalty = value;
  }

  const request: LocalCompletionRequest = {
    messages: body.messages,
    maxTokens: limit,
    sampling,
  };
  if (body.tools !== undefined) request.tools = body.tools;
  const choice = body.tool_choice;
  if (choice !== undefined) {
    if (choice !== 'auto' && choice !== 'none' && choice !== 'required') {
      throw new InvalidRequest(
        `${config.label} requires auto, none or required tool_choice.`,
      );
    }
    request.toolChoice = choice;
  }
  if (body.stop !== undefined) {
    const stop = body.stop;
    if (typeof stop !== 'string' && !isStringArray(stop)) {
      throw new InvalidRequest('stop must be a string or an array of strings.');
    }
    request.stop = stop;
  }
  if (body.response_format !== undefined) {
    const format = body.response_format;
    if (!isResponseFormat(format)) {
      throw new InvalidRequest('Unsupported response_format.');
    }
    request.responseFormat = format;
  }
  const streamOptions = body.stream_options;
  if (typeof streamOptions === 'object' && streamOptions !== null &&
      'include_usage' in streamOptions &&
      streamOptions.include_usage === true) {
    request.includeUsage = true;
  }
  return request;
}

function checkContext(
  prompt: number, output: number, capacity: number, label: string,
): void {
  if (prompt + output >= capacity) {
    throw new InvalidRequest(
      `${label} context is ${String(capacity)} tokens. ` +
      `The rendered prompt uses ${String(prompt)} and the request reserves ` +
      `${String(output)} for output. Shorten the session ` +
      'or lower the output limit.',
      'context_length_exceeded',
    );
  }
}

function streamCompletion(
  engine: LocalChatEngine,
  request: LocalCompletionRequest,
  capacity: number,
  label: string,
  requestSignal: AbortSignal,
): Promise<Response> {
  const canceled = new AbortController();
  const signal = AbortSignal.any([requestSignal, canceled.signal]);
  // Executor form, not Promise.withResolvers: the repo lib predates it.
  return new Promise<Response>((resolve, reject) => {
    let opened = false;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        void engine.stream(request, signal, chunk => {
          signal.throwIfAborted();
          if (chunk.promptProgress) {
            // The engine counts the native rendered prompt, including the
            // full stock OMP tool schemas. No estimate, trimming or retry.
            if (!opened) {
              checkContext(
                chunk.promptProgress.total, request.maxTokens, capacity,
                label,
              );
              opened = true;
              // An engine may report progress synchronously, before the
              // stream body above has been assigned; open on a microtask.
              queueMicrotask(() => {
                resolve(new Response(body, {headers: {
                  'content-type': 'text/event-stream; charset=utf-8',
                  'cache-control': 'no-store',
                }}));
              });
            }
            return;
          }
          if (!opened) {
            throw new Error(
              `${label} did not report the rendered prompt size.`,
            );
          }
          const frame = `data: ${JSON.stringify(chunk.payload)}\n\n`;
          controller.enqueue(encoder.encode(frame));
        }).then(() => {
          if (!opened) throw new Error(`${label} returned no completion.`);
          signal.throwIfAborted();
          controller.enqueue(encoder.encode('data: [DONE]\n\n'));
          controller.close();
        }).catch((error: unknown) => {
          if (!opened) {
            reject(error instanceof Error ? error : new Error(String(error)));
          } else if (!canceled.signal.aborted) controller.error(error);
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

export function createLocalChatProvider(
  engine: LocalChatEngine, config: LocalProviderConfig,
): LocalModelFetch {
  return async request => {
    const {origin, pathname} = new URL(request.url);
    if (origin !== config.origin ||
        (pathname !== '/v1/models' && pathname !== '/v1/chat/completions')) {
      return errorResponse(
        `Unknown ${config.label} endpoint.`, 404, 'not_found',
      );
    }
    if (pathname === '/v1/models' && request.method === 'GET') {
      return Response.json({object: 'list', data: [{
        id: config.modelId, object: 'model', owned_by: 'local', created: 0,
      }]});
    }
    if (pathname !== '/v1/chat/completions' || request.method !== 'POST') {
      return errorResponse('Unsupported method.', 405, 'method_not_allowed');
    }
    request.signal.throwIfAborted();
    try {
      const payload: {json(): Promise<unknown>} = request;
      const body = await payload.json();
      if (!isChatBody(body)) {
        throw new InvalidRequest(
          `${config.label} requires a nonempty text messages array.`,
        );
      }
      if (body.model !== config.modelId) {
        return errorResponse(
          `Only the local ${config.modelId} model exists.`, 404,
          'model_not_found',
        );
      }
      const capacity = engine.contextCapacity();
      if (capacity < config.requiredContextTokens) {
        const required = config.requiredContextTokens;
        throw new Error(
          `Prepare ${config.label} with ${String(required)} context tokens ` +
          `for OMP; the loaded instance has ${String(capacity)}.`,
        );
      }
      const completion = completionRequest(body, capacity, config);
      request.signal.throwIfAborted();
      if (body.stream === true) {
        return await streamCompletion(
          engine, completion, capacity, config.label, request.signal,
        );
      }
      const result = await engine.complete(completion, request.signal);
      // Post-generation check, as before: engines report the exact
      // rendered prompt count in promptTokens.
      checkContext(
        result.promptTokens, completion.maxTokens, capacity, config.label,
      );
      return Response.json(result.payload);
    } catch (error) {
      request.signal.throwIfAborted();
      if (error instanceof InvalidRequest) {
        return errorResponse(error.message, 400, error.code);
      }
      if (error instanceof SyntaxError) {
        return errorResponse('Malformed request JSON.', 400, 'invalid_request');
      }
      if (error instanceof ContextLengthExceededError) {
        return errorResponse(
          error.message, 400, 'context_length_exceeded',
        );
      }
      const message = error instanceof Error ? error.message : String(error);
      return errorResponse(message, 500, 'model_error');
    }
  };
}
