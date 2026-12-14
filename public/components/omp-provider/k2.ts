import type {ChatCompletionParams, Wllama} from '@wllama/wllama';
import {ContextLengthExceededError} from './contract.ts';
import type {
  LocalChatEngine, LocalCompletionRequest,
} from './contract.ts';
import {createLocalChatProvider} from './provider.ts';
import type {LocalModelFetch} from './provider.ts';

export const ompModelOrigin = 'https://webllm-model.invalid';
export const ompModelBaseURL = `${ompModelOrigin}/v1`;
// No n_threads, deliberately — same Wllama auto default as Chat:
// floor(hardwareConcurrency / 2) with SharedArrayBuffer support, else
// one thread (see local-model-load.ts for the measured evidence).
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

type Engine = Pick<Wllama, 'createChatCompletion' | 'getLoadedContextInfo'>;

function wllamaParams(
  id: string, request: LocalCompletionRequest,
): ChatCompletionParams & Record<string, unknown> {
  const params: ChatCompletionParams & Record<string, unknown> = {
    model: id,
    messages: request.messages,
    max_tokens: request.maxTokens,
  };
  if (request.tools !== undefined) params.tools = request.tools;
  if (request.toolChoice !== undefined) {
    params.tool_choice = request.toolChoice;
  }
  const sampling = request.sampling;
  if (sampling.temperature !== undefined) {
    params.temperature = sampling.temperature;
  }
  if (sampling.topP !== undefined) params.top_p = sampling.topP;
  if (sampling.topK !== undefined) params['top_k'] = sampling.topK;
  if (sampling.minP !== undefined) params['min_p'] = sampling.minP;
  if (sampling.presencePenalty !== undefined) {
    params['presence_penalty'] = sampling.presencePenalty;
  }
  if (sampling.frequencyPenalty !== undefined) {
    params['frequency_penalty'] = sampling.frequencyPenalty;
  }
  if (sampling.repeatPenalty !== undefined) {
    params['repeat_penalty'] = sampling.repeatPenalty;
  }
  if (sampling.seed !== undefined) params.seed = sampling.seed;
  if (request.stop !== undefined) params['stop'] = request.stop;
  if (request.responseFormat !== undefined) {
    params['response_format'] = request.responseFormat;
  }
  if (request.includeUsage === true) {
    params['stream_options'] = {include_usage: true};
  }
  return params;
}

function mapEngineError(error: unknown): unknown {
  const message = error instanceof Error ? error.message : String(error);
  return message.includes('exceeds the available context size')
    ? new ContextLengthExceededError(message)
    : error;
}

/** Wllama adapter for the backend-neutral local engine contract. */
export function createWllamaLocalEngine(
  model: Engine, id: string = modelId,
): LocalChatEngine {
  return {
    contextCapacity() {
      return model.getLoadedContextInfo().n_ctx;
    },
    async complete(request, signal) {
      try {
        const result = await model.createChatCompletion({
          ...wllamaParams(id, request), stream: false,
          abortSignal: signal,
        });
        return {
          promptTokens: result.usage.prompt_tokens, payload: result,
        };
      } catch (error) {
        throw mapEngineError(error);
      }
    },
    async stream(request, signal, onChunk) {
      try {
        await model.createChatCompletion({
          ...wllamaParams(id, request),
          stream: true,
          return_progress: true,
          abortSignal: signal,
          onData(chunk) {
            onChunk(chunk.prompt_progress
              ? {promptProgress: {total: chunk.prompt_progress.total},
                payload: chunk}
              : {payload: chunk});
          },
        });
      } catch (error) {
        throw mapEngineError(error);
      }
    },
  };
}

/** Local OpenAI-compatible provider; runtime owns the fetch interception. */
export function createOmpK2Provider(model: Engine): LocalModelFetch {
  return createLocalChatProvider(createWllamaLocalEngine(model), {
    origin: ompModelOrigin,
    modelId,
    label: 'K2',
    requiredContextTokens: ompK2LoadOptions.n_ctx,
    defaultMaxTokens: ompK2MaxTokens,
  });
}
