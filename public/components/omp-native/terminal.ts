import process from "node:process";
import type { FuzzyFindResult } from "./workspace.ts";

export enum Ellipsis { Unicode, Ascii, Omit }
export enum KeyEventType { Press = 1, Repeat, Release }

const kittyEvents = [undefined, KeyEventType.Press, KeyEventType.Repeat,
  KeyEventType.Release] as const;

export interface ParsedKittyResult {
  codepoint: number;
  shiftedKey?: number;
  baseLayoutKey?: number;
  modifier: number;
  eventType?: KeyEventType;
}

declare global {
  var ompNativeTerminalWasm: WebAssembly.Module | undefined;
}

type WasmFunction = (...args: number[]) => number;
const utf8 = new TextEncoder();

function isFunction(value: unknown): value is WasmFunction {
  return typeof value === "function";
}

class TerminalWasm {
  readonly #exports: WebAssembly.Exports;
  readonly #memory: WebAssembly.Memory;
  readonly #functions = new Map<string, WasmFunction>();

  constructor(module: WebAssembly.Module) {
    this.#exports = new WebAssembly.Instance(module).exports;
    const memory = this.#exports.memory;
    if (!(memory instanceof WebAssembly.Memory)) {
      throw new Error("OMP terminal Wasm does not export its memory");
    }
    this.#memory = memory;
  }

  function(name: string): WasmFunction {
    let fn = this.#functions.get(name);
    if (!fn) {
      const candidate = this.#exports[name];
      if (!isFunction(candidate)) {
        throw new Error(`OMP terminal Wasm is missing ${name}`);
      }
      fn = candidate;
      this.#functions.set(name, fn);
    }
    return fn;
  }

  input(text: string, second = ""): void {
    const length = text.length + second.length;
    const ptr = this.function("prepare_input")(length);
    const view = new Uint16Array(this.#memory.buffer, ptr, length);
    for (let i = 0; i < text.length; i++) view[i] = text.charCodeAt(i);
    for (let i = 0; i < second.length; i++) {
      view[text.length + i] = second.charCodeAt(i);
    }
  }

  fuzzyInput(text: string): number {
    const capacity = text.length * 3;
    const ptr = this.function("prepare_fuzzy_input")(capacity);
    return utf8.encodeInto(text,
      new Uint8Array(this.#memory.buffer, ptr, capacity)).written;
  }

  result(): Uint16Array {
    return new Uint16Array(this.#memory.buffer, this.function("result_ptr")(),
      this.function("result_len")());
  }
}

let instance: TerminalWasm | undefined;

export interface FuzzyRanker {
  add(path: string, directory: boolean): void;
  result(): FuzzyFindResult;
  close(): void;
}

export function createFuzzyRanker(
  query: string, capacity: number,
): FuzzyRanker | undefined {
  const wasm = terminal();
  const start = wasm.function("fuzzy_start");
  const add = wasm.function("fuzzy_add");
  const finish = wasm.function("fuzzy_finish");
  const drop = wasm.function("fuzzy_drop");
  const state = start(wasm.fuzzyInput(query), capacity);
  if (state === 0) return;
  return {
    add(path: string, directory: boolean): void {
      add(state, wasm.fuzzyInput(path), Number(directory));
    },
    result(): FuzzyFindResult {
      finish(state);
      const words = wasm.result();
      const totalMatches = readWord(words, 0);
      const matches: FuzzyFindResult["matches"] = [];
      for (let offset = 2; offset < words.length;) {
        const score = readWord(words, offset);
        const isDirectory = readWord(words, offset + 2) !== 0;
        const length = readWord(words, offset + 4);
        offset += 6;
        const path = readString(words.subarray(offset, offset + length));
        offset += length;
        matches.push({ path, isDirectory, score });
      }
      return { matches, totalMatches };
    },
    close(): void {
      drop(state);
    },
  };
}

function terminal(): TerminalWasm {
  if (instance) return instance;
  const module = globalThis.ompNativeTerminalWasm;
  if (!(module instanceof WebAssembly.Module)) {
    throw new Error("OMP terminal Wasm was not preloaded by the browser host");
  }
  return instance = new TerminalWasm(module);
}

function readString(words: Uint16Array): string {
  let result = "";
  // Preserve individual UTF-16 code units, including BOM and surrogates.
  for (let start = 0; start < words.length; start += 4096) {
    result += String.fromCharCode(...words.subarray(start, start + 4096));
  }
  return result;
}

function readWord(words: Uint16Array, offset: number): number {
  const lo = words[offset];
  const hi = words[offset + 1];
  if (lo === undefined || hi === undefined) {
    throw new Error("Truncated OMP terminal Wasm result");
  }
  return lo + hi * 65536;
}

export function setHangulCompatJamoWidthOverride(value: number): void {
  terminal().function("set_jamo")(value);
}

export function visibleWidth(text: string, tabWidth: number): number {
  const wasm = terminal();
  wasm.input(text);
  return wasm.function("width")(tabWidth);
}

export function sliceWithWidth(text: string, start: number, length: number,
  strict: boolean | null | undefined, tabWidth: number):
  {text: string; width: number} {
  if (length === 0) return {text: "", width: 0};
  const wasm = terminal();
  wasm.input(text);
  const width = wasm.function("slice")(start, length, Number(strict ?? false),
    tabWidth);
  return {text: readString(wasm.result()), width};
}

export function truncateToWidth(text: string, max: number,
  ellipsis: Ellipsis | null | undefined, pad: boolean | null | undefined,
  tabWidth: number): string {
  const wasm = terminal();
  wasm.input(text);
  const cut = wasm.function("truncate")(max, ellipsis ?? Ellipsis.Unicode,
    Number(pad ?? false), tabWidth);
  return cut ? readString(wasm.result()) : text;
}

export function wrapTextWithAnsi(text: string, width: number,
  tabWidth: number): string[] {
  const wasm = terminal();
  wasm.input(text);
  wasm.function("wrap")(width, tabWidth);
  const words = wasm.result();
  const lines: string[] = [];
  for (let offset = 0; offset < words.length;) {
    const length = readWord(words, offset);
    offset += 2;
    lines.push(readString(words.subarray(offset, offset + length)));
    offset += length;
  }
  return lines;
}

export interface ExtractSegmentsResult {
  before: string;
  beforeWidth: number;
  after: string;
  afterWidth: number;
}

export function extractSegments(text: string, beforeEnd: number,
  afterStart: number, afterLen: number, strictAfter: boolean,
  tabWidth: number): ExtractSegmentsResult {
  const wasm = terminal();
  wasm.input(text);
  wasm.function("extract")(beforeEnd, afterStart, afterLen,
    Number(strictAfter), tabWidth);
  const words = wasm.result();
  const beforeEndAt = 6 + readWord(words, 4);
  const afterAt = beforeEndAt + 2;
  return {
    before: readString(words.subarray(6, beforeEndAt)),
    beforeWidth: readWord(words, 0),
    after: readString(words.subarray(afterAt, afterAt +
      readWord(words, beforeEndAt))),
    afterWidth: readWord(words, 2),
  };
}

export function normalizePtyDimensions(cols: number, rows: number):
  {cols: number; rows: number} {
  // Rust's f64 as u16 conversion saturates and maps NaN to zero.
  const clamp = (value: number, min: number, max: number): number =>
    Number.isNaN(value) ? min : Math.max(min, Math.min(max, Math.trunc(value)));
  return {cols: clamp(cols, 20, 400), rows: clamp(rows, 5, 200)};
}

export function parseKey(data: string, kittyProtocolActive: boolean):
  string | null {
  const wasm = terminal();
  wasm.input(data);
  return wasm.function("parse_key")(Number(kittyProtocolActive)) ?
    readString(wasm.result()) : null;
}

export function matchesKey(data: string, keyId: string,
  kittyProtocolActive: boolean): boolean {
  const wasm = terminal();
  wasm.input(data, keyId);
  return Boolean(wasm.function("matches_key")(data.length,
    Number(kittyProtocolActive)));
}

export function matchesLegacySequence(data: string, keyName: string):
  boolean {
  const wasm = terminal();
  wasm.input(data, keyName);
  return Boolean(wasm.function("matches_legacy")(data.length));
}

export function matchesKittySequence(data: string, codepoint: number,
  modifier: number): boolean {
  const wasm = terminal();
  wasm.input(data);
  return Boolean(wasm.function("matches_kitty")(codepoint, modifier));
}

export function parseKittySequence(data: string): ParsedKittyResult | null {
  const wasm = terminal();
  wasm.input(data);
  if (!wasm.function("parse_kitty")()) return null;
  const words = wasm.result();
  const parsed: ParsedKittyResult = {
    codepoint: readWord(words, 0) | 0,
    modifier: readWord(words, 6),
  };
  const shifted = readWord(words, 2) | 0;
  const base = readWord(words, 4) | 0;
  const event = kittyEvents[readWord(words, 8)];
  if (shifted !== -2147483648) parsed.shiftedKey = shifted;
  if (base !== -2147483648) parsed.baseLayoutKey = base;
  if (event !== undefined) parsed.eventType = event;
  return parsed;
}

export interface DiffRun {
  count: number;
  added: boolean;
  removed: boolean;
}

export interface DiffChange extends DiffRun {
  value: string;
}

export interface PatchHunk {
  oldStart: number;
  oldLines: number;
  newStart: number;
  newLines: number;
  lines: string[];
}

class DiffResult {
  #offset = 0;

  constructor(readonly words: Uint16Array) {}

  get more(): boolean { return this.#offset < this.words.length; }

  number(): number {
    const value = readWord(this.words, this.#offset);
    this.#offset += 2;
    return value;
  }

  text(): string {
    const length = this.number();
    const start = this.#offset;
    this.#offset += length;
    return readString(this.words.subarray(start, this.#offset));
  }

  run(): DiffRun {
    const count = this.number();
    const bits = this.number();
    return {count, added: Boolean(bits & 1), removed: Boolean(bits & 2)};
  }
}

function diffChanges(old: string, next: string, byWord: boolean):
  DiffChange[] {
  const wasm = terminal();
  wasm.input(old, next);
  wasm.function("diff_changes")(old.length, Number(byWord));
  const result = new DiffResult(wasm.result());
  const changes: DiffChange[] = [];
  while (result.more) changes.push({...result.run(), value: result.text()});
  return changes;
}

export function diffWords(old: string, next: string): DiffChange[] {
  return diffChanges(old, next, true);
}

export function diffLines(old: string, next: string): DiffChange[] {
  return diffChanges(old, next, false);
}

function diffRuns(old: string, next: string, maxEdits?: number):
  DiffRun[] | null {
  const wasm = terminal();
  wasm.input(old, next);
  if (!wasm.function("diff_runs")(old.length, maxEdits ?? 0,
    Number(maxEdits !== undefined))) return null;
  const result = new DiffResult(wasm.result());
  const runs: DiffRun[] = [];
  while (result.more) runs.push(result.run());
  return runs;
}

export function diffLineRuns(old: string, next: string): DiffRun[] {
  const runs = diffRuns(old, next);
  if (runs === null) throw new Error("Unbounded OMP diff returned no result");
  return runs;
}

export function diffLineRunsWithin(old: string, next: string,
  maxEdits: number): DiffRun[] | null {
  return diffRuns(old, next, maxEdits);
}

export function structuredPatchHunks(old: string, next: string,
  context?: number | null): PatchHunk[] {
  const wasm = terminal();
  wasm.input(old, next);
  wasm.function("diff_hunks")(old.length, context ?? 0, Number(context != null));
  const result = new DiffResult(wasm.result());
  const hunks: PatchHunk[] = [];
  while (result.more) {
    const oldStart = result.number();
    const oldLines = result.number();
    const newStart = result.number();
    const newLines = result.number();
    const lineCount = result.number();
    const lines: string[] = [];
    for (let i = 0; i < lineCount; i++) lines.push(result.text());
    hunks.push({oldStart, oldLines, newStart, newLines, lines});
  }
  return hunks;
}

interface MermaidTheme {
  fg?: string;
  border?: string;
  line?: string;
  arrow?: string;
  accent?: string;
  bg?: string;
  corner?: string;
  junction?: string;
}

type MermaidColorMode =
  "none" | "auto" | "ansi16" | "ansi256" | "truecolor" | "html";

export interface MermaidRenderOptions {
  useAscii?: boolean;
  paddingX?: number;
  paddingY?: number;
  boxBorderPadding?: number;
  direction?: "TD" | "TB" | "LR" | "BT" | "RL";
  colorMode?: MermaidColorMode;
  theme?: MermaidTheme;
}

function defaultMermaidColorMode(): MermaidColorMode {
  if (!process.stdout.isTTY) return "none";
  const colorTerm = process.env.COLORTERM?.toLowerCase();
  if (colorTerm === "truecolor" || colorTerm === "24bit") return "truecolor";
  const term = process.env.TERM?.toLowerCase();
  if (term?.includes("256")) return "ansi256";
  return term && term !== "dumb" ? "ansi16" : "none";
}

export function renderMermaidAscii(code: string,
  options?: MermaidRenderOptions | null): string {
  const colorMode = options?.colorMode;
  const resolved = colorMode === undefined || colorMode === "auto"
    ? {...options, colorMode: defaultMermaidColorMode()}
    : options;
  const wasm = terminal();
  wasm.input(code, JSON.stringify(resolved));
  const ok = wasm.function("render_mermaid")(code.length);
  const output = readString(wasm.result());
  if (!ok) throw new Error(output);
  return output;
}
