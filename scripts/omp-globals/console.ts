import stringWidth from "string-width";

type InspectOptions = Readonly<Record<string, unknown>>;
type Inspect = (value: unknown, options: InspectOptions) => string;
type Format = (options: InspectOptions, ...args: unknown[]) => string;
type ColorMode = boolean | "auto";
type WriteCallback = (error?: Error | null) => void;

type Output = {
  write(text: string, callback?: WriteCallback): unknown;
  isTTY?: boolean;
  getColorDepth?(): number;
  listenerCount?(event: "error"): number;
  once?(event: "error", handler: WriteCallback): unknown;
  removeListener?(event: "error", handler: WriteCallback): unknown;
};

type Options = {
  stdout: Output;
  stderr?: Output;
  ignoreErrors?: boolean;
  colorMode?: ColorMode;
  groupIndentation?: number;
  inspectOptions?: InspectOptions | ReadonlyMap<Output, InspectOptions>;
};

const colorOptions = { colors: true };
const plainOptions = { colors: false };
const stackError: ErrorConstructor & {
  captureStackTrace?(target: Error, skip?: unknown): void;
} = Error;

let formatting: { format: Format; inspect: Inspect } | undefined;

/** Use the same util.formatWithOptions and util.inspect as node:util. */
export function configureConsole(format: Format, inspect: Inspect): void {
  formatting = { format, inspect };
}

function isObject(value: unknown): value is object {
  return (typeof value === "object" && value !== null) ||
    typeof value === "function";
}

function isOutput(value: unknown): value is Output {
  return isObject(value) && "write" in value &&
    typeof value.write === "function";
}

const getProperty: (object: object, key: PropertyKey) => unknown = Reflect.get;

function isMap(value: unknown): value is Map<unknown, unknown> {
  return value instanceof Map;
}

function isSet(value: unknown): value is Set<unknown> {
  return value instanceof Set;
}

function isInspectMap(
  value: Options["inspectOptions"],
): value is ReadonlyMap<Output, InspectOptions> {
  return isMap(value);
}

function isList(value: unknown): value is readonly unknown[] {
  return Array.isArray(value);
}

function absorbStreamError(): void {
  // A console write may emit an error before returning or after its callback.
}

type Cell = { text: string; width: number };

function cell(text: string): Cell {
  return { text, width: stringWidth(text) };
}

class Column {
  readonly #head: Cell;
  readonly #cells: (Cell | undefined)[] = [];
  #width: number;

  constructor(head: string) {
    this.#head = cell(head);
    this.#width = this.#head.width;
  }

  set(index: number, text: string): void {
    const value = cell(text);
    this.#cells[index] = value;
    this.#width = Math.max(this.#width, value.width);
  }

  rule(): string {
    return "─".repeat(this.#width + 2);
  }

  render(index: number): string {
    const value = index === -1 ? this.#head : this.#cells[index];
    const pad = this.#width - (value?.width ?? 0);
    const left = Math.floor(pad / 2);
    return " ".repeat(left + 1) + (value?.text ?? "") +
      " ".repeat(pad - left + 1);
  }
}

function drawTable(columns: Column[], rowCount: number): string {
  const rules = columns.map(column => column.rule());
  const row = (i: number): string =>
    `│${columns.map(column => column.render(i)).join("│")}│`;
  let result = `┌${rules.join("┬")}┐\n${row(-1)}\n├${rules.join("┼")}┤\n`;
  for (let i = 0; i < rowCount; i++) {
    result += `${row(i)}\n`;
  }
  return `${result}└${rules.join("┴")}┘`;
}

type FormatCell = (value: unknown) => string;

function drawMap(
  data: ReadonlyMap<unknown, unknown>,
  show: FormatCell,
): string {
  const index = new Column("(iteration index)");
  const keys = new Column("Key");
  const values = new Column("Values");
  let i = 0;
  for (const [key, value] of data) {
    index.set(i, show(i));
    keys.set(i, show(key));
    values.set(i++, show(value));
  }
  return drawTable([index, keys, values], i);
}

function drawSet(data: ReadonlySet<unknown>, show: FormatCell): string {
  const index = new Column("(iteration index)");
  const values = new Column("Values");
  let i = 0;
  for (const value of data) {
    index.set(i, show(i));
    values.set(i++, show(value));
  }
  return drawTable([index, values], i);
}

function drawRecords(
  data: object,
  show: FormatCell,
  properties?: readonly unknown[],
): string {
  const index = new Column("(index)");
  const keys = Object.keys(data);
  const columns = new Map<string, Column>();
  const selected = properties?.map(String);
  let scalars: Column | undefined;
  keys.forEach((key, i) => {
    index.set(i, key);
    const value = getProperty(data, key);
    const record = isObject(value) ? value : undefined;
    if (!selected && !record) {
      scalars ??= new Column("Values");
      scalars.set(i, show(value));
      return;
    }
    const names = selected ?? (record ? Object.keys(record) : []);
    for (const name of names) {
      let column = columns.get(name);
      if (!column) {
        column = new Column(name);
        columns.set(name, column);
      }
      if (record && Object.hasOwn(record, name)) {
        column.set(i, show(getProperty(record, name)));
      }
    }
  });
  const all = [index, ...columns.values()];
  if (scalars) all.push(scalars);
  return drawTable(all, keys.length);
}

const boundMethods = [
  "log", "info", "debug", "warn", "error", "dir", "dirxml", "time",
  "timeEnd", "timeLog", "trace", "assert", "clear", "count", "countReset",
  "group", "groupEnd", "groupCollapsed", "table",
] as const satisfies readonly (keyof Console)[];

/** A node:console Console writing to browser-compatible Node streams. */
export class Console {
  readonly #stdout: Output;
  readonly #stderr: Output;
  readonly #ignoreErrors: boolean;
  readonly #colorMode: ColorMode;
  readonly #inspectOptions: Options["inspectOptions"];
  readonly #groupIndentation: string;
  readonly #format: Format;
  readonly #inspect: Inspect;
  #counts?: Map<string, number>;
  #times?: Map<string, number>;
  #indent = "";

  constructor(stdout: Output, stderr?: Output, ignoreErrors?: boolean);
  constructor(options: Options);
  constructor(
    input?: Output | Options,
    stderr?: Output,
    ignoreErrors?: boolean,
  ) {
    const options: Options | undefined = isOutput(input)
      ? {
        stdout: input,
        stderr: stderr ?? input,
        ignoreErrors: ignoreErrors ?? true,
      }
      : input;
    if (!isOutput(options?.stdout)) {
      throw new TypeError("Console stdout must be a writable stream");
    }
    const outputError = options.stderr ?? options.stdout;
    if (!isOutput(outputError)) {
      throw new TypeError("Console stderr must be a writable stream");
    }
    const color = options.colorMode ?? "auto";
    if (color !== "auto" && typeof color !== "boolean") {
      throw new TypeError('Console colorMode must be a boolean or "auto"');
    }
    const spaces = options.groupIndentation ?? 2;
    if (!Number.isInteger(spaces) || spaces < 0 || spaces > 1000) {
      throw new RangeError("Console groupIndentation must be from 0 to 1000");
    }
    if (!formatting) throw new Error("Console util formatting is not set up");
    this.#stdout = options.stdout;
    this.#stderr = outputError;
    this.#ignoreErrors = options.ignoreErrors ?? true;
    this.#colorMode = color;
    this.#inspectOptions = options.inspectOptions;
    this.#groupIndentation = " ".repeat(spaces);
    this.#format = formatting.format;
    this.#inspect = formatting.inspect;
    for (const name of boundMethods) {
      Object.defineProperty(this, name, {
        value: this[name].bind(this),
        enumerable: true,
        configurable: true,
        writable: true,
      });
    }
  }

  #options(stream: Output): InspectOptions {
    const options = isInspectMap(this.#inspectOptions)
      ? this.#inspectOptions.get(stream)
      : this.#inspectOptions;
    const colors = this.#colorMode === "auto"
      ? stream.isTTY === true && (stream.getColorDepth?.() ?? 4) > 2
      : this.#colorMode;
    return options ? { colors, ...options }
      : colors ? colorOptions : plainOptions;
  }

  #write(stream: Output, text: string): void {
    const indent = this.#indent;
    const line = indent
      ? `${indent}${text.replaceAll("\n", `\n${indent}`)}\n`
      : `${text}\n`;
    if (!this.#ignoreErrors) {
      stream.write(line);
      return;
    }
    const listen = typeof stream.listenerCount === "function" &&
      typeof stream.once === "function" &&
      typeof stream.removeListener === "function";
    const guard = listen && stream.listenerCount?.("error") === 0;
    if (guard) stream.once?.("error", absorbStreamError);
    try {
      stream.write(line, error => {
        if (error && listen && stream.listenerCount?.("error") === 0) {
          stream.once?.("error", absorbStreamError);
        }
      });
    } catch {
      // Ignore write failures when requested (Node's Console default).
    } finally {
      if (guard) stream.removeListener?.("error", absorbStreamError);
    }
  }

  log(...args: unknown[]): void {
    const text = this.#format(this.#options(this.#stdout), ...args);
    this.#write(this.#stdout, text);
  }

  info(...args: unknown[]): void {
    this.log(...args);
  }

  debug(...args: unknown[]): void {
    this.log(...args);
  }

  warn(...args: unknown[]): void {
    const text = this.#format(this.#options(this.#stderr), ...args);
    this.#write(this.#stderr, text);
  }

  error(...args: unknown[]): void {
    this.warn(...args);
  }

  dir(value: unknown, options?: InspectOptions): void {
    this.#write(this.#stdout, this.#inspect(value, {
      customInspect: false,
      ...this.#options(this.#stdout),
      ...options,
    }));
  }

  dirxml(...args: unknown[]): void {
    this.log(...args);
  }

  assert(expression?: unknown, ...args: unknown[]): void {
    if (expression) return;
    if (typeof args[0] === "string") {
      args[0] = `Assertion failed: ${args[0]}`;
    } else {
      args.unshift("Assertion failed");
    }
    this.warn(...args);
  }

  trace(...args: unknown[]): void {
    const error = new Error(this.#format(this.#options(this.#stderr), ...args));
    error.name = "Trace";
    stackError.captureStackTrace?.(
      error, getProperty(Console.prototype, "trace"),
    );
    this.error(error.stack ?? error.toString());
  }

  clear(): void {
    if (this.#stdout.isTTY) this.#stdout.write("\x1b[1;1H\x1b[0J");
  }

  group(...args: unknown[]): void {
    if (args.length) this.log(...args);
    this.#indent += this.#groupIndentation;
  }

  groupCollapsed(...args: unknown[]): void {
    this.group(...args);
  }

  groupEnd(): void {
    this.#indent = this.#indent.slice(
      0, Math.max(0, this.#indent.length - this.#groupIndentation.length),
    );
  }

  count(label: unknown = "default"): void {
    const key = String(label);
    this.#counts ??= new Map<string, number>();
    const count = (this.#counts.get(key) ?? 0) + 1;
    this.#counts.set(key, count);
    this.log("%s: %d", key, count);
  }

  countReset(label: unknown = "default"): void {
    const key = String(label);
    if (!this.#counts?.delete(key)) {
      this.warn("Count for '%s' does not exist", key);
    }
  }

  time(label: unknown = "default"): void {
    const key = String(label);
    this.#times ??= new Map<string, number>();
    if (this.#times.has(key)) {
      this.warn("Label '%s' already exists for console.time()", key);
    } else {
      this.#times.set(key, performance.now());
    }
  }

  #logTime(label: string, end: boolean, data: unknown[]): void {
    const start = this.#times?.get(label);
    if (start === undefined) {
      const method = end ? "timeEnd" : "timeLog";
      this.warn("No such label '%s' for console.%s()", label, method);
      return;
    }
    const milliseconds = performance.now() - start;
    const elapsed = milliseconds < 1000
      ? `${Number(milliseconds.toFixed(3)).toString()}ms`
      : `${(milliseconds / 1000).toFixed(3)}s`;
    if (end) this.#times?.delete(label);
    this.log("%s: %s", label, elapsed, ...data);
  }

  timeLog(label: unknown = "default", ...data: unknown[]): void {
    this.#logTime(String(label), false, data);
  }

  timeEnd(label: unknown = "default"): void {
    this.#logTime(String(label), true, []);
  }

  table(data?: unknown, properties?: readonly unknown[]): void {
    if (properties !== undefined && !isList(properties)) {
      throw new TypeError("Console table properties must be an array");
    }
    if (data === null || typeof data !== "object") {
      this.log(data);
      return;
    }
    const options = this.#options(this.#stdout);
    const show = (value: unknown): string => this.#inspect(value, {
      depth: typeof value === "object" && value !== null &&
          !Array.isArray(value) && !ArrayBuffer.isView(value) &&
          Object.keys(value).length > 2 ? -1 : 0,
      maxArrayLength: 3,
      breakLength: Infinity,
      ...options,
    });
    const output = isMap(data) ? drawMap(data, show)
      : isSet(data) ? drawSet(data, show)
      : drawRecords(data, show, properties);
    this.#write(this.#stdout, output);
  }
}
