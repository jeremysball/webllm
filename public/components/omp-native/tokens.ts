export enum Encoding {
  O200kBase = "O200kBase",
  Cl100kBase = "Cl100kBase",
  ClaudeV3 = "ClaudeV3",
  ClaudeV47 = "ClaudeV47",
  ClaudeV5 = "ClaudeV5",
  ClaudeV5Sonnet = "ClaudeV5Sonnet",
  Qwen3 = "Qwen3",
  DeepSeekV3 = "DeepSeekV3",
  KimiK2 = "KimiK2",
  Glm5 = "Glm5",
  Qwen2 = "Qwen2",
  MiniMax = "MiniMax",
  Llama4 = "Llama4",
  Gemma3 = "Gemma3",
  Gemma4 = "Gemma4",
  Gemini4 = "Gemini4",
  Jev = "Jev",
}

export enum ThinkingReplay {
  Native,
  Text,
  Dropped,
  Demoted,
  SignatureGated,
}

export interface ReplayPlan {
  thinking: ThinkingReplay;
  signatures: boolean;
  redacted: boolean;
  serverTools: boolean;
  reasoningTokens: number;
  outputFloor?: number | undefined;
  keepsAbandonedSignatures: boolean;
}

export interface MessageCounterOptions {
  encoding?: Encoding | undefined;
  image: (image: unknown) => number;
  frame: (data: string) => number;
  demote: (thinking: string) => string | undefined;
  keepsThinking: (signature: string | undefined) => boolean;
  json: (value: unknown) => string;
}

declare global {
  var ompNativeTokenizerWasm: WebAssembly.Module | undefined;
}

// Order matches ENCODINGS in the pinned tokenizer Wasm bridge.
const ENCODINGS = Object.values(Encoding);

type WasmFunction = (first: number, second?: number) => number;

function isWasmFunction(value: unknown): value is WasmFunction {
  return typeof value === "function";
}

function exportedFunction(exports: WebAssembly.Exports, name: string):
  WasmFunction {
  const value = exports[name];
  if (!isWasmFunction(value)) {
    throw new Error(`OMP tokenizer Wasm is missing ${name}`);
  }
  return value;
}

class TokenizerWasm {
  readonly #memory: WebAssembly.Memory;
  readonly #prepare: WasmFunction;
  readonly #count: WasmFunction;
  readonly #truncate: WasmFunction;
  #units: Uint16Array | undefined;

  constructor(module: WebAssembly.Module) {
    const { exports } = new WebAssembly.Instance(module, {
      env: {
        fill_random: (address: number, size: number): void => {
          const memory = this.#memory.buffer;
          for (let i = 0; i < size; i += 65_536) {
            const view = new Uint8Array(memory, (address >>> 0) + i,
              Math.min(size - i, 65_536));
            globalThis.crypto.getRandomValues(view);
          }
        },
      },
    });
    const memory = exports.memory;
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new Error("OMP tokenizer Wasm does not export its memory");
    }
    this.#memory = memory;
    this.#prepare = exportedFunction(exports, "prepare_input");
    this.#count = exportedFunction(exports, "count_tokens");
    this.#truncate = exportedFunction(exports, "truncate_to_tokens");
  }

  #input(text: string): void {
    const offset = (this.#prepare(text.length) >>> 0) / 2;
    let units = this.#units;
    if (!units || units.buffer !== this.#memory.buffer) {
      units = this.#units = new Uint16Array(this.#memory.buffer);
    }
    for (let i = 0; i < text.length; i++) {
      units[offset + i] = text.charCodeAt(i);
    }
  }

  count(text: string, encoding: number): number {
    this.#input(text);
    return this.#count(text.length, encoding) >>> 0;
  }

  truncate(text: string, budget: number): number {
    this.#input(text);
    return this.#truncate(text.length, budget) >>> 0;
  }
}

let instance: TokenizerWasm | undefined;

function tokenizer(): TokenizerWasm {
  if (instance) return instance;
  const module = globalThis.ompNativeTokenizerWasm;
  if (!(module instanceof WebAssembly.Module)) {
    throw new Error("OMP tokenizer Wasm was not preloaded by the browser host");
  }
  return instance = new TokenizerWasm(module);
}

export function countTokens(input: string | readonly string[],
  encoding?: Encoding | null): number {
  const family = ENCODINGS.indexOf(encoding ?? Encoding.O200kBase);
  if (family === -1) throw new RangeError("Unsupported OMP tokenizer encoding");
  const wasm = tokenizer();
  if (typeof input === "string") return wasm.count(input, family);
  let total = 0;
  // Each fragment has its own token boundaries, as on the native API.
  for (const text of input) total += wasm.count(text, family);
  return total;
}

export function truncateToTokens(text: string, maxTokens: number): number {
  return tokenizer().truncate(text, maxTokens);
}

function isArray(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

const EMPTY: readonly unknown[] = [];
function elements(value: unknown): readonly unknown[] {
  return isArray(value) ? value : EMPTY;
}

// Like the native counter, reuse completed long blocks in streaming messages.
// OMP itself memoizes whole settled messages in its agent Tokenizer.
const CACHE_MIN_UNITS = 256;
const CACHE_MAX_UNITS = 512 * 1024;
const CACHE_MAX_ENTRIES = 4096;

export class MessageCounter {
  readonly #options: MessageCounterOptions;
  readonly #counts = new Map<string, number>();
  #cachedUnits = 0;

  constructor(options: MessageCounterOptions) {
    this.#options = { ...options };
  }

  #text(value: unknown): number {
    if (typeof value !== "string") return 0;
    const length = value.length;
    if (length < CACHE_MIN_UNITS || length > CACHE_MAX_UNITS) {
      return countTokens(value, this.#options.encoding);
    }
    const cached = this.#counts.get(value);
    if (cached !== undefined) {
      this.#counts.delete(value);
      this.#counts.set(value, cached);
      return cached;
    }
    const tokens = countTokens(value, this.#options.encoding);
    for (const key of this.#counts.keys()) {
      if (this.#cachedUnits + length <= CACHE_MAX_UNITS &&
        this.#counts.size < CACHE_MAX_ENTRIES) break;
      this.#counts.delete(key);
      this.#cachedUnits -= key.length;
    }
    this.#counts.set(value, tokens);
    this.#cachedUnits += length;
    return tokens;
  }

  #content(content: unknown): number {
    if (typeof content === "string") return this.#text(content);
    let tokens = 0;
    for (const block of elements(content)) {
      if (typeof block !== "object" || !block || !("type" in block)) continue;
      if (block.type === "image") tokens += this.#options.image(block);
      else if (block.type === "text" && "text" in block) {
        const text = block.text;
        if (typeof text === "string" && text.length > 0) {
          tokens += this.#text(text);
        }
      }
    }
    return tokens;
  }

  #frames(message: object): number {
    const blocks = "blocks" in message ? message.blocks : undefined;
    const hasBlocks = isArray(blocks);
    let tokens = 0;
    const frames = hasBlocks ? blocks
      : elements("images" in message ? message.images : undefined);
    for (const block of frames) {
      if (typeof block !== "object" || !block) continue;
      if (hasBlocks && "type" in block && block.type === "text") {
        if ("text" in block) tokens += this.#text(block.text);
      } else if ("data" in block) {
        const data = block.data;
        if (typeof data === "string") tokens += this.#options.frame(data);
      }
    }
    return tokens;
  }

  #assistant(message: object, plan: ReplayPlan): number {
    const floor = plan.outputFloor;
    const stop = floor !== undefined && "stopReason" in message
      ? message.stopReason : undefined;
    const interrupted = stop === "aborted" || stop === "error";
    const blocks = elements("content" in message ? message.content : undefined);
    let tokens = 0;
    let signed = false;
    let redacted = false;
    let usesTool = false;
    for (let index = 0; index < blocks.length; index++) {
      const block = blocks[index];
      if (typeof block !== "object" || !block || !("type" in block)) continue;
      switch (block.type) {
        case "text":
          if ("text" in block) tokens += this.#text(block.text);
          break;
        case "thinking": {
          const mode = plan.thinking;
          if (mode === ThinkingReplay.Dropped) break;
          let signature: unknown;
          if (mode === ThinkingReplay.SignatureGated) {
            signature = "thinkingSignature" in block
              ? block.thinkingSignature : undefined;
            if (!this.#options.keepsThinking(typeof signature === "string"
              ? signature : undefined)) break;
          }
          const text = "thinking" in block ? block.thinking : undefined;
          if (mode === ThinkingReplay.Text) {
            tokens += this.#text(text);
            break;
          }
          if (mode === ThinkingReplay.Demoted) {
            if (typeof text === "string") {
              tokens += this.#text(this.#options.demote(text));
            }
            break;
          }
          tokens += this.#text(text);
          if (mode === ThinkingReplay.Native && "thinkingSignature" in block) {
            signature = block.thinkingSignature;
          }
          if (typeof signature === "string" && signature.length > 0) {
            if (plan.signatures) tokens += this.#text(signature);
            signed ||= !interrupted || index !== blocks.length - 1;
          }
          break;
        }
        case "toolCall":
          usesTool = true;
          if ("name" in block) tokens += this.#text(block.name);
          tokens += this.#text(this.#options.json("arguments" in block
            ? block.arguments : undefined));
          break;
        case "redactedThinking":
          redacted = true;
          if (plan.redacted && "data" in block) {
            tokens += this.#text(block.data);
          }
          break;
        case "anthropicServerTool":
          if (plan.serverTools) {
            tokens += this.#text(this.#options.json("block" in block
              ? block.block : undefined));
          }
          break;
      }
    }
    const total = tokens + plan.reasoningTokens;
    const abandoned = usesTool && !plan.keepsAbandonedSignatures &&
      !interrupted && stop !== "toolUse";
    return floor !== undefined && (redacted || (signed && !abandoned))
      ? Math.max(total, floor) : total;
  }

  count(message: {readonly role: string}, plan?: ReplayPlan | null): number {
    switch (message.role) {
      case "user":
      case "developer":
      case "custom":
      case "hookMessage":
      case "toolResult":
        return "content" in message ? this.#content(message.content) : 0;
      case "assistant":
        if (!plan) {
          throw new TypeError("an assistant message needs a ReplayPlan");
        }
        return this.#assistant(message, plan);
      case "branchSummary":
        return "summary" in message ? this.#text(message.summary) : 0;
      case "compactionSummary": {
        let tokens = "summary" in message ? this.#text(message.summary) : 0;
        if ("retainedPrompts" in message) {
          for (const prompt of elements(message.retainedPrompts)) {
            if (typeof prompt === "object" && prompt && "text" in prompt) {
              tokens += this.#text(prompt.text);
            }
          }
        }
        return tokens + this.#frames(message);
      }
      case "bashExecution":
      case "pythonExecution": {
        if ("excludeFromContext" in message && message.excludeFromContext) {
          return 0;
        }
        let tokens = 0;
        if ("command" in message) tokens += this.#text(message.command);
        if ("code" in message) tokens += this.#text(message.code);
        if ("output" in message) tokens += this.#text(message.output);
        if (message.role === "bashExecution" && "images" in message) {
          for (const image of elements(message.images)) {
            tokens += this.#options.image(image);
          }
        }
        return tokens;
      }
      case "fileMention": {
        let tokens = 0;
        if (!("files" in message)) return 0;
        for (const file of elements(message.files)) {
          if (typeof file !== "object" || !file || isArray(file)) continue;
          if ("path" in file) tokens += this.#text(file.path);
          if ("content" in file) tokens += this.#text(file.content);
          const image = "image" in file ? file.image : undefined;
          if (typeof image === "object" && image) {
            tokens += this.#options.image(image);
          }
        }
        return tokens;
      }
      default:
        return 0;
    }
  }
}
