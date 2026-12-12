import {createHighlightWasi} from "./highlight-wasi.ts";

export interface HighlightColors {
  comment: string;
  keyword: string;
  function: string;
  variable: string;
  string: string;
  number: string;
  type: string;
  operator: string;
  punctuation: string;
  inserted?: string;
  deleted?: string;
}

declare global {
  var ompNativeHighlightWasm: WebAssembly.Module | undefined;
}

type WasmFunction = (...args: number[]) => number;

function isWasmFunction(value: unknown): value is WasmFunction {
  return typeof value === "function";
}

function wasmFunction(exports: WebAssembly.Exports, name: string):
  WasmFunction {
  const method: unknown = exports[name];
  if (!isWasmFunction(method)) {
    throw new Error(`OMP syntax Wasm is missing ${name}`);
  }
  return method;
}

class Highlighter {
  readonly #memory: WebAssembly.Memory;
  readonly #encoder = new TextEncoder();
  readonly #decoder = new TextDecoder("utf-8", {ignoreBOM: true});
  readonly #prepare: (size: number) => number;
  readonly #resultPtr: () => number;
  readonly #resultLen: () => number;
  readonly #startStream: (length: number) => number;
  readonly #streamChunk: (id: number, length: number, preview: number) => number;
  readonly supported: (id: number) => number;
  readonly release: (id: number) => number;
  readonly #supports: (length: number) => number;
  readonly #languages: () => number;
  readonly warm: () => number;

  constructor(module: WebAssembly.Module) {
    const imports = createHighlightWasi(() => this.#memory);
    const {exports} = new WebAssembly.Instance(module,
      {wasi_snapshot_preview1: imports});
    if (!(exports.memory instanceof WebAssembly.Memory)) {
      throw new Error("OMP syntax Wasm does not export its memory");
    }
    this.#memory = exports.memory;
    wasmFunction(exports, "_initialize")();
    this.#prepare = wasmFunction(exports, "prepare_input");
    this.#resultPtr = wasmFunction(exports, "result_ptr");
    this.#resultLen = wasmFunction(exports, "result_len");
    this.#startStream = wasmFunction(exports, "start_stream");
    this.#streamChunk = wasmFunction(exports, "stream_chunk");
    this.supported = wasmFunction(exports, "stream_supported");
    this.release = wasmFunction(exports, "stop_stream");
    this.#supports = wasmFunction(exports, "supports");
    this.#languages = wasmFunction(exports, "languages");
    this.warm = wasmFunction(exports, "warm");
  }

  #input(text: string): number {
    const capacity = text.length * 3;
    const ptr = this.#prepare(capacity);
    const target = new Uint8Array(this.#memory.buffer, ptr, capacity);
    const {written} = this.#encoder.encodeInto(text, target);
    return written;
  }

  #result(): string {
    const ptr = this.#resultPtr();
    const size = this.#resultLen();
    return this.#decoder.decode(new Uint8Array(this.#memory.buffer, ptr, size));
  }

  start(lang: string | null | undefined, colors: HighlightColors): number {
    return this.#startStream(this.#input(JSON.stringify({lang, colors})));
  }

  chunk(id: number, code: string, preview: boolean): string {
    this.#streamChunk(id, this.#input(code), Number(preview));
    return this.#result();
  }

  supports(lang: string): boolean {
    return Boolean(this.#supports(this.#input(lang)));
  }

  languages(): string[] {
    this.#languages();
    const value: unknown = JSON.parse(this.#result());
    if (!Array.isArray(value) || !value.every(item => typeof item === "string")) {
      throw new Error("Invalid OMP syntax Wasm language list");
    }
    return value;
  }
}

let instance: Highlighter | undefined;

function highlighter(): Highlighter {
  if (instance) return instance;
  const module = globalThis.ompNativeHighlightWasm;
  if (!(module instanceof WebAssembly.Module)) {
    throw new Error("OMP syntax Wasm was not preloaded by the browser host");
  }
  return instance = new Highlighter(module);
}

const streams = new FinalizationRegistry<number>(id => {
  highlighter().release(id);
});

export class HighlightStream {
  readonly #engine: Highlighter;
  readonly #id: number;

  constructor(lang: string | null | undefined, colors: HighlightColors) {
    this.#engine = highlighter();
    this.#id = this.#engine.start(lang, colors);
    streams.register(this, this.#id);
  }

  get supported(): boolean { return Boolean(this.#engine.supported(this.#id)); }

  push(code: string): string { return this.#engine.chunk(this.#id, code, false); }

  preview(code: string): string {
    return this.#engine.chunk(this.#id, code, true);
  }
}

export function highlightCode(code: string, lang: string | null | undefined,
  colors: HighlightColors): string {
  if (lang == null) return code;
  const engine = highlighter();
  const id = engine.start(lang, colors);
  try {
    return engine.chunk(id, code, false);
  } finally {
    engine.release(id);
  }
}

export function supportsLanguage(lang: string): boolean {
  return highlighter().supports(lang);
}

export function getSupportedLanguages(): string[] {
  return highlighter().languages();
}

export function warmHighlighter(): Promise<undefined> {
  return Promise.resolve().then(() => {
    highlighter().warm();
    return undefined;
  });
}
