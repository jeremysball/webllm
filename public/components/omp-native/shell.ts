import type {
  Environment, RunBunShell, ShellCommands, ShellState,
} from "../../../scripts/omp-native/shell/protocol.ts";

declare global {
  var ompNativeRunBunShell: RunBunShell | undefined;
  var ompNativeShellApprovalWasm: WebAssembly.Module | undefined;
}

type Callable = (...args: number[]) => number;
type ApprovalRequest = "bash" | "zsh" | "heredoc";
type ApprovalParser = (source: string, request: ApprovalRequest) => string | null;

interface ApprovalSimpleCommand {
  text: string;
  withoutAssignsText: string;
  assignNames: string[];
  argv: string[];
  globWordIndices: number[];
  expansionFree: boolean;
  strictlyLiteral: boolean;
}

interface ApprovalAndClause {
  text: string;
  simple?: ApprovalSimpleCommand;
  syntacticallyStateful: boolean;
  stageCommands: string[][];
  restrictionSegments: string[];
}

interface BashApprovalAnalysis {
  valid: boolean;
  hasControlChars: boolean;
  hasComment: boolean;
  single?: ApprovalSimpleCommand;
  andChain?: ApprovalAndClause[];
  restrictionSegments: string[];
  restrictionIncomplete: boolean;
}

function isStrings(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((item: unknown) => typeof item === "string");
}

function isSimple(value: unknown): value is ApprovalSimpleCommand {
  return typeof value === "object" && value !== null &&
    "text" in value && typeof value.text === "string" &&
    "withoutAssignsText" in value && typeof value.withoutAssignsText === "string" &&
    "assignNames" in value && isStrings(value.assignNames) && "argv" in value && isStrings(value.argv) &&
    "globWordIndices" in value && Array.isArray(value.globWordIndices) &&
    value.globWordIndices.every((item: unknown) => typeof item === "number") &&
    "expansionFree" in value && typeof value.expansionFree === "boolean" &&
    "strictlyLiteral" in value && typeof value.strictlyLiteral === "boolean";
}

function isAndClause(value: unknown): value is ApprovalAndClause {
  return typeof value === "object" && value !== null && "text" in value && typeof value.text === "string" &&
    (!("simple" in value) || isSimple(value.simple)) &&
    "syntacticallyStateful" in value && typeof value.syntacticallyStateful === "boolean" &&
    "stageCommands" in value && Array.isArray(value.stageCommands) && value.stageCommands.every(isStrings) &&
    "restrictionSegments" in value && isStrings(value.restrictionSegments);
}

function isApprovalAnalysis(value: unknown): value is BashApprovalAnalysis {
  return typeof value === "object" && value !== null && "valid" in value && typeof value.valid === "boolean" &&
    "hasControlChars" in value && typeof value.hasControlChars === "boolean" &&
    "hasComment" in value && typeof value.hasComment === "boolean" && (!("single" in value) || isSimple(value.single)) &&
    (!("andChain" in value) || (Array.isArray(value.andChain) && value.andChain.every(isAndClause))) &&
    "restrictionSegments" in value && isStrings(value.restrictionSegments) &&
    "restrictionIncomplete" in value && typeof value.restrictionIncomplete === "boolean";
}

function callable(value: unknown): value is Callable {
  return typeof value === "function";
}

function approvalParser(module: WebAssembly.Module): ApprovalParser {
  const {memory, input, analyze, repair_heredoc, output} = new WebAssembly.Instance(module).exports;
  if (!(memory instanceof WebAssembly.Memory) || !callable(input) || !callable(analyze) ||
    !callable(repair_heredoc) || !callable(output)) throw new Error("Invalid OMP shell approval Wasm exports");
  const encoder = new TextEncoder();
  const decoder = new TextDecoder("utf-8", {ignoreBOM: true});
  return (source, request) => {
    const bytes = encoder.encode(source);
    const start = input(bytes.length);
    new Uint8Array(memory.buffer, start, bytes.length).set(bytes);
    const size = request === "heredoc" ? repair_heredoc() : analyze(Number(request === "zsh"));
    return size === 0 ? null : decoder.decode(new Uint8Array(memory.buffer, output(), size));
  };
}

let parser: ApprovalParser | undefined;

function parse(source: string, request: ApprovalRequest): string | null {
  if (!parser) {
    const module = globalThis.ompNativeShellApprovalWasm;
    if (!module) throw new Error("OMP shell approval Wasm was not preloaded by the browser host");
    parser = approvalParser(module);
  }
  return parser(source, request);
}

export function analyzeBashApproval(command: string, dialect: "bash" | "zsh" = "bash"): BashApprovalAnalysis {
  const result = parse(command, dialect);
  if (result === null) throw new Error("OMP shell approval Wasm returned no analysis");
  const analysis: unknown = JSON.parse(result);
  if (!isApprovalAnalysis(analysis)) throw new Error("OMP shell approval Wasm returned an invalid analysis");
  return analysis;
}

export function repairHeredocContinuations(command: string): string | null {
  return parse(command, "heredoc");
}

function runtime(): RunBunShell {
  const shell = globalThis.ompNativeRunBunShell;
  if (!shell) throw new Error("OMP shell execution requires the Run Bun browser worker");
  return shell;
}

export enum ShellAccess { Read = "read", Write = "write", Execute = "execute" }

export function hasSeccompTracking(): false { return false; }

/** Run Bun provides its own shell builtins, but no OMP shell extensions. */
export function shellBuiltins(): string[] { return [...runtime().extensions]; }

export function shellReservedCommandNames(): string[] { return [...runtime().reserved]; }

type Chunk = (error: Error | null, text: string) => void;

interface Filesystem {
  nativeLocalPaths?: boolean | undefined;
  onAccess?: ((error: Error | null, access: ShellAccess) => void) | undefined;
}

interface ShellOptions {
  sessionEnv?: Environment | undefined;
  snapshotPath?: string | undefined;
  filesystem?: Filesystem | undefined;
  process?: boolean | undefined;
}

interface RunOptions {
  command: string;
  cwd?: string | undefined;
  env?: Environment | undefined;
  timeoutMs?: number | undefined;
  deadline?: Pick<ShellDeadline, "pause" | "resume" | "remainingMs"> | undefined;
  signal?: unknown;
  filesystem?: Filesystem | undefined;
  commands?: ShellCommands | undefined;
  streams?: unknown;
  trace?: unknown;
  observeJobs?: boolean | undefined;
}

interface RunResult {
  exitCode?: number;
  cancelled: boolean;
  timedOut: boolean;
  exited: boolean;
  workingDir?: string;
  movedCwd: boolean;
  errexit: false;
  outputIncomplete: boolean;
  jobs: [];
}

export class ShellDeadline {
  #until: number;
  #remaining = 0;
  #pauses = 0;
  readonly #listeners = new Set<() => void>();

  constructor(timeoutMs: number) { this.#until = performance.now() + timeoutMs; }

  pause(): void {
    if (this.#pauses++ !== 0) return;
    this.#remaining = Math.max(0, this.#until - performance.now());
    for (const listener of this.#listeners) listener();
  }

  resume(): void {
    if (this.#pauses === 0 || --this.#pauses !== 0) return;
    this.#until = performance.now() + this.#remaining;
    for (const listener of this.#listeners) listener();
  }

  remainingMs(): number | null {
    return this.#pauses === 0 ? Math.max(0, Math.ceil(this.#until - performance.now())) : null;
  }

  arm(expire: () => void): () => void {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const update = () => {
      clearTimeout(timer);
      const remaining = this.remainingMs();
      if (remaining === 0) expire();
      else if (remaining !== null) timer = setTimeout(update, Math.min(remaining, 2 ** 31 - 1));
    };
    this.#listeners.add(update);
    update();
    return () => { clearTimeout(timer); this.#listeners.delete(update); };
  }
}

function envMap(env: Environment): Map<string, string> {
  return new Map(Object.entries(env).filter((entry): entry is [string, string] => entry[1] !== undefined));
}

function applyChanges(target: Map<string, string>, before: Map<string, string>, after: Map<string, string>): void {
  for (const key of before.keys()) if (!after.has(key)) target.delete(key);
  for (const [key, value] of after) if (before.get(key) !== value) target.set(key, value);
}

// The interpreter or its external child can be aborted while it is awaited.
function wasAborted(signal: AbortSignal): boolean { return signal.aborted; }

export class Shell {
  readonly #options: ShellOptions;
  #state: ShellState | undefined;
  #forkedFrom: {shell: Shell; state: ShellState} | undefined;
  #active: AbortController | undefined;
  #cwdMoved = false;

  constructor(options?: ShellOptions | null) { this.#options = options ?? {}; }

  fork(): Shell {
    const fork = new Shell(this.#options);
    const state = this.#state;
    if (state) {
      fork.#state = {cwd: state.cwd, vars: new Map(state.vars), exported: new Map(state.exported)};
      fork.#forkedFrom = {shell: this, state: fork.#state};
      fork.#cwdMoved = this.#cwdMoved;
    }
    return fork;
  }

  adopt(fork: Shell): boolean {
    const from = fork.#forkedFrom;
    if (!this.#state || !fork.#state || fork.#active || from?.shell !== this) return false;
    const {cwd, vars, exported} = this.#state;
    const state = {cwd, vars: new Map(vars), exported: new Map(exported)};
    applyChanges(state.vars, from.state.vars, fork.#state.vars);
    applyChanges(state.exported, from.state.exported, fork.#state.exported);
    this.#state = state;
    fork.#forkedFrom = undefined;
    return true;
  }

  abort(): Promise<void> {
    this.#active?.abort();
    return Promise.resolve();
  }

  // Run Bun children have worker IDs, not OS PIDs. There are no detached shell jobs.
  pids(): number[] { return []; }
  heldProcesses(): [] { return []; }
  liveBackgroundJobCount(): Promise<0> { return Promise.resolve(0); }
  jobExit(): null { return null; }
  cancelJob(): false { return false; }
  jobStreams(): null { return null; }

  onJobEvent(callback?: unknown): void {
    if (callback != null) throw new Error("Tracking shell jobs requires Linux mode");
  }
  releaseJob(): never { throw new Error("Tracking shell jobs requires Linux mode"); }
  watchJobOutput(): never { throw new Error("Tracking shell jobs requires Linux mode"); }

  async run(options: RunOptions, onChunk?: Chunk | null): Promise<RunResult> {
    if (this.#active) throw new Error("Browser shell session is running; fork it to run concurrently");
    if (this.#options.snapshotPath !== undefined || this.#options.process) {
      throw new Error("Host shell profiles and OS shell sessions are unavailable in the browser");
    }
    if (options.observeJobs || options.streams || options.trace) {
      throw new Error("Tracking shell jobs, pipes, or traces requires Linux mode");
    }
    const deadline = options.deadline;
    if (deadline && !(deadline instanceof ShellDeadline)) {
      throw new Error("Browser shell requires a Run Bun ShellDeadline");
    }
    const fs = options.filesystem ?? this.#options.filesystem;
    if (fs && !fs.nativeLocalPaths) throw new Error("Injected filesystems are unavailable in the browser shell");
    const shell = runtime();
    const previous: ShellState = this.#state ?? {
      cwd: shell.cwd(), vars: new Map(), exported: envMap(this.#options.sessionEnv ?? shell.env()),
    };
    this.#state = previous;
    const startCwd = this.#cwdMoved ? previous.cwd : options.cwd ?? previous.cwd;
    const baseline = new Map(previous.exported);
    for (const [key, value] of envMap(options.env ?? {})) baseline.set(key, value);
    if (baseline.get("PI_GIT_GUARD") === "1" || previous.vars.get("PI_GIT_GUARD") === "1") {
      throw new Error("Git guard cannot be enforced by Run Bun; command not executed");
    }
    const state = {cwd: startCwd, vars: new Map(previous.vars), exported: new Map(baseline)};
    const controller = new AbortController();
    const signal = options.signal instanceof AbortSignal ? options.signal : undefined;
    const abort = () => { controller.abort(); };
    this.#active = controller;
    if (signal?.aborted) abort();
    else signal?.addEventListener("abort", abort, {once: true});
    const timeout = deadline ?? (options.timeoutMs && options.timeoutMs > 0 ? new ShellDeadline(options.timeoutMs) : undefined);
    let timedOut = false;
    const disarm = timeout?.arm(() => {
      if (!controller.signal.aborted) { timedOut = true; abort(); }
    });
    let access = 0;
    let outputIncomplete = false;
    const result: RunResult = {cancelled: false, timedOut: false, exited: false,
      movedCwd: false, errexit: false, outputIncomplete: false, jobs: []};
    try {
      if (!controller.signal.aborted) {
        const analysis = analyzeBashApproval(options.command);
        if (!analysis.valid || analysis.restrictionIncomplete) {
          throw new Error("Browser shell command could not be completely analyzed as Bash; not executed");
        }
        const outcome = await shell.run({
          command: options.command, restrictions: analysis.restrictionSegments, state,
          signal: controller.signal, commands: options.commands,
          access(kind) {
            const level = kind === "read" ? 1 : kind === "write" ? 2 : 3;
            if (level > access) {
              access = level;
              fs?.onAccess?.(null, kind === "read" ? ShellAccess.Read
                : kind === "write" ? ShellAccess.Write : ShellAccess.Execute);
            }
          },
          output(text) {
            if (!onChunk || outputIncomplete) return;
            try { onChunk(null, text); } catch { outputIncomplete = true; }
          },
        }).catch((error: unknown) => {
          if (wasAborted(controller.signal)) return null;
          throw error;
        });
        if (outcome && !wasAborted(controller.signal)) {
          result.exitCode = outcome.exitCode;
          result.exited = outcome.exited;
          result.workingDir = state.cwd;
          result.movedCwd = state.cwd !== startCwd;
          this.#cwdMoved ||= result.movedCwd;
          const adopted = this.#state;
          const {vars, exported} = adopted === previous
            ? {vars: state.vars, exported: new Map(previous.exported)}
            : adopted;
          if (adopted !== previous) applyChanges(vars, previous.vars, state.vars);
          applyChanges(exported, baseline, state.exported);
          this.#state = outcome.exited ? undefined : {cwd: state.cwd, vars, exported};
          if (outcome.exited) this.#cwdMoved = false;
        }
      }
      result.timedOut = timedOut;
      result.cancelled = controller.signal.aborted && !timedOut;
      result.outputIncomplete = outputIncomplete;
      return result;
    } finally {
      this.#active = undefined;
      disarm?.();
      signal?.removeEventListener("abort", abort);
    }
  }
}

interface ExecuteOptions extends ShellOptions {
  command: string;
  cwd?: string | undefined;
  env?: Environment | undefined;
  timeoutMs?: number | undefined;
  signal?: unknown;
}

export function executeShell(options: ExecuteOptions, onChunk?: Chunk | null): Promise<RunResult> {
  return new Shell(options).run(options, onChunk);
}
