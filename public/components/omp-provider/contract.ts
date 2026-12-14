// Backend-neutral contract between the OpenAI-compatible local provider
// (provider.ts) and a local chat engine. The provider owns HTTP routing,
// request validation, context gating and SSE framing; an engine owns model
// execution. Today the only engine is the Wllama adapter in k2.ts.
//
// Message, tool and response-format shapes below are the OpenAI chat
// completion shapes, restated locally so this file imports no runtime.
// Engines forward response and chunk `payload`s verbatim, so an engine must
// produce OpenAI-shaped objects itself; the provider never synthesizes
// content, tool calls, usage or timings.
//
// Requirements for any adapter, including a future WebNN/ONNX one:
//
// 1. contextCapacity() returns the loaded window's true usable token count
//    and is re-read per request. The provider refuses capacities below its
//    configured requirement, so report the safe capacity (what prompt +
//    reserved output must fit), not a nominal maximum position count.
// 2. Prompt rendering is the engine's job: render messages, tools,
//    tool_choice and response_format with the model's real chat template
//    and tokenizer, counting rendered prompt tokens exactly (tool schemas
//    included; the provider never estimates, trims or retries).
// 3. complete() runs one completion (the provider enforces n = 1), applies
//    the validated sampling, stop and response_format, honors the abort
//    signal, and returns promptTokens as the exact rendered-prompt count
//    plus the full OpenAI chat.completion object as payload. It must not
//    invent usage numbers.
// 4. stream() first reports promptProgress.total (that exact rendered
//    count) before any payload chunk; the provider gates the context on
//    it and errors if a payload arrives first or the stream ends without
//    it. Payload chunks are OpenAI chat.completion.chunk objects forwarded
//    as-is; finish_reason is 'tool_calls' only when real parsed tool calls
//    were emitted, 'length' when maxTokens was hit, 'stop' otherwise.
//    Tool-choice enforcement ('none' suppresses calls, 'required' demands
//    at least one real call) and response_format enforcement (text,
//    json_object, json_schema) happen inside the engine's decoding; an
//    engine that cannot parse tool calls or enforce a format must reject
//    rather than fabricate output.
// 5. Both methods stop promptly on abort and leave no per-request state
//    behind. Calls are serial (the provider is configured n_parallel = 1);
//    an engine may assume one in-flight completion and must not interleave
//    KV/session state between requests.
// 6. Errors: throw ContextLengthExceededError for rendered-prompt overflow
//    (the provider maps it to 400 context_length_exceeded); any other
//    rejection surfaces to the client as 500 model_error with its message.
//    Nothing is swallowed after a stream has opened, except abort caused
//    by the client cancelling the response body.

export interface LocalChatTextPart {
  type: 'text';
  text: string;
}

export interface LocalChatToolCall {
  id: string;
  type: 'function';
  function: {
    name: string;
    arguments: string;
  };
}

export type LocalChatMessage =
  | {role: 'system'; content: string; name?: string}
  | {
      role: 'user';
      content: string | LocalChatTextPart[];
      name?: string;
    }
  | {
      role: 'assistant';
      content?: string | null;
      name?: string;
      tool_calls?: LocalChatToolCall[];
    }
  | {role: 'tool'; content: string; tool_call_id: string};

export interface LocalChatToolFunctionParameters {
  type: 'object';
  properties: Record<string, {
    type: string;
    description?: string;
    enum?: string[];
    [key: string]: unknown;
  }>;
  required?: string[];
  additionalProperties?: boolean;
}

export interface LocalChatTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters?: LocalChatToolFunctionParameters;
    strict?: boolean;
  };
}

export type LocalToolChoice = 'auto' | 'none' | 'required';

export interface LocalResponseFormat {
  type: 'text' | 'json_object' | 'json_schema';
  json_schema?: {
    name: string;
    schema: unknown;
    strict?: boolean;
  };
}

/** Sampling fields already validated as finite numbers by the provider. */
export interface LocalSampling {
  temperature?: number;
  topP?: number;
  topK?: number;
  minP?: number;
  presencePenalty?: number;
  frequencyPenalty?: number;
  repeatPenalty?: number;
  seed?: number;
}

export interface LocalCompletionRequest {
  messages: LocalChatMessage[];
  maxTokens: number;
  tools?: LocalChatTool[];
  toolChoice?: LocalToolChoice;
  sampling: LocalSampling;
  stop?: string | string[];
  responseFormat?: LocalResponseFormat;
  includeUsage?: boolean;
}

export interface LocalChatResponse {
  /** Exact rendered-prompt token count, for the provider's context gate. */
  promptTokens: number;
  /** Full OpenAI chat.completion object, returned to the client verbatim. */
  payload: unknown;
}

export interface LocalChatChunk {
  /**
   * Rendered-prompt progress. The first chunk must carry total before any
   * payload; later progress chunks are dropped by the provider.
   */
  promptProgress?: {total: number};
  /** OpenAI chat.completion.chunk object, framed as SSE data verbatim. */
  payload: unknown;
}

export interface LocalChatEngine {
  contextCapacity(): number;
  complete(
    request: LocalCompletionRequest, signal: AbortSignal,
  ): Promise<LocalChatResponse>;
  stream(
    request: LocalCompletionRequest, signal: AbortSignal,
    onChunk: (chunk: LocalChatChunk) => void,
  ): Promise<void>;
}

/** Rendered prompt does not fit the loaded context; maps to HTTP 400. */
export class ContextLengthExceededError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ContextLengthExceededError';
  }
}
