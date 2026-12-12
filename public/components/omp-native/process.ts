import {basename} from "node:path";
import process from "node:process";
import {isMainThread} from "node:worker_threads";

declare global {
  var ompNativeProcessStartTime: number | undefined;
}

export enum ProcessStatus {
  Running = "running",
  Exited = "exited",
}

interface ProcessWaitOptions {
  timeoutMs?: number;
  signal?: AbortSignal;
}

function unsupported(operation: string): never {
  throw new Error(`${operation} requires an OS process registry; use Linux mode`);
}

function canSignal(pid: number, signal: number): boolean {
  try {
    return process.kill(pid, signal);
  } catch (error) {
    if (error instanceof Error && "code" in error &&
      (error.code === "ESRCH" || error.code === "EINVAL" || error.code === "ERR_UNKNOWN_SIGNAL")) return false;
    throw error;
  }
}

export class Process {
  static readonly #self = new Process();
  private constructor() {}

  static fromPid(pid: number): Process | null {
    if (pid === process.pid) return Process.#self;
    // Run Bun can signal its direct children by PID, but exposes no pinned
    // process handle for them. Never represent such a PID as a stable reference.
    if (pid > 0 && canSignal(pid, 0)) unsupported("Opening another process by PID");
    return null;
  }

  static fromPath(): never {
    return unsupported("Looking up processes by executable path");
  }

  static killGroup(): boolean { return false; }

  get pid(): number { return process.pid; }
  get ppid(): number | null { return process.ppid > 0 ? process.ppid : null; }

  args(): string[] { return process.argv.slice(); }
  executableName(): string { return basename(process.execPath); }
  signal(signal: number): boolean { return canSignal(this.pid, signal); }
  groupId(): null { return null; }
  status(): ProcessStatus { return ProcessStatus.Running; }
  startTime(): number | null {
    return globalThis.ompNativeProcessStartTime ?? (isMainThread ? performance.timeOrigin : null);
  }

  children(): never { return unsupported("Listing process children"); }
  killTree(): never { return unsupported("Signaling a process tree"); }
  async terminate(): Promise<never> {
    return Promise.reject(new Error("Terminating a process tree requires an OS process registry; use Linux mode"));
  }

  async waitForExit(options?: ProcessWaitOptions | null): Promise<boolean> {
    const {signal, timeoutMs} = options ?? {};
    signal?.throwIfAborted();
    // A JavaScript worker can observe its own process only while it runs. A
    // timeout or cancellation can therefore settle this wait, but not its exit.
    const {promise, resolve, reject} = Promise.withResolvers<boolean>();
    const timer = timeoutMs === undefined ? undefined : setTimeout(() => {
      signal?.removeEventListener("abort", abort);
      resolve(false);
    }, timeoutMs);
    const abort = (): void => {
      clearTimeout(timer);
      const reason: unknown = signal?.reason;
      reject(reason instanceof Error ? reason : new Error("Waiting for process exit was aborted", {cause: reason}));
    };
    signal?.addEventListener("abort", abort, {once: true});
    return promise;
  }
}
