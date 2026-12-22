import { WASI } from "node:wasi";

declare global {
  var ompNativeEditWasm: WebAssembly.Module | undefined;
}

interface EditExports {
  memory: WebAssembly.Memory;
  reserve: (capacity: number) => number;
  dispatch: (length: number) => number;
  length: () => number;
  release: () => void;
}

let runtime: EditExports | undefined;
const encoder = new TextEncoder();
const decoder = new TextDecoder();

function wasmFunction(value: unknown): value is (...args: number[]) => unknown {
  return typeof value === "function";
}

function load(): EditExports {
  const wasm = globalThis.ompNativeEditWasm;
  if (!wasm) throw new Error("OMP edit Wasm was not preloaded");
  const wasi = new WASI({
    version: "preview1",
    preopens: { "/": "/" },
    returnOnExit: true,
  });
  const instance = new WebAssembly.Instance(wasm, wasi.getImportObject());
  const {
    memory, reserve_input, dispatch, output_len, release_output,
  } = instance.exports;
  if (!(memory instanceof WebAssembly.Memory) ||
    !wasmFunction(reserve_input) || !wasmFunction(dispatch) ||
    !wasmFunction(output_len) || !wasmFunction(release_output)) {
    throw new Error("Incompatible OMP edit Wasm exports");
  }
  wasi.initialize(instance);
  return {
    memory,
    reserve: (capacity) => Number(reserve_input(capacity)),
    dispatch: (length) => Number(dispatch(length)),
    length: () => Number(output_len()),
    release: () => { release_output(); },
  };
}

export function editCall(input: object): unknown {
  const edit = runtime ??= load();
  const json = JSON.stringify(input);
  const capacity = json.length * 3;
  const ptr = edit.reserve(capacity);
  const target = new Uint8Array(edit.memory.buffer, ptr, capacity);
  const { written } = encoder.encodeInto(json, target);
  const result = edit.dispatch(written);
  const bytes = new Uint8Array(edit.memory.buffer, result, edit.length());
  let response: unknown;
  try {
    response = JSON.parse(decoder.decode(bytes), dropNullFields);
  } finally {
    edit.release();
  }
  if (!isRecord(response)) throw invalidResult();
  if (typeof response.error === "string") {
    throw Object.assign(new Error(response.error), { code: "GenericFailure" });
  }
  if (!Object.hasOwn(response, "ok")) throw invalidResult();
  return response.ok;
}

function dropNullFields(key: string, value: unknown): unknown {
  // NAPI omits optional object fields; nullable API results use the ok slot.
  return value === null && key !== "ok" ? undefined : value;
}

export function invalidResult(): Error {
  return new Error("Invalid response from OMP edit Wasm");
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export type Guard<T> = (value: unknown) => value is T;

export function expect<T>(value: unknown, guard: Guard<T>): T {
  if (!guard(value)) throw invalidResult();
  return value;
}

export function string(value: unknown): value is string {
  return typeof value === "string";
}

export function number(value: unknown): value is number {
  return typeof value === "number";
}

export function boolean(value: unknown): value is boolean {
  return typeof value === "boolean";
}

export function nullable<T>(guard: Guard<T>): Guard<T | null> {
  return (value): value is T | null => value === null || guard(value);
}

export function optional<T>(guard: Guard<T>): Guard<T | undefined> {
  return (value): value is T | undefined => value === undefined || guard(value);
}

export function array<T>(guard: Guard<T>): Guard<T[]> {
  return (value): value is T[] => Array.isArray(value) && value.every(guard);
}
