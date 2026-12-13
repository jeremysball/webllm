// The contract between the WebLLM app and the Run Bun browser runtime.
// Run Bun runs the stock OMP CLI in an in-memory VFS. Every path below is a
// VFS key: relative, no leading slash. The CLI sees /workspace as its project.

// Injected by build.mjs from WEBLLM_PAGES_BASE (default /wllama/); builds
// without the define (direct Node imports in tests) keep the local base.
declare const __APP_BASE__: string | undefined;
export const ompCliBase =
  (typeof __APP_BASE__ === 'undefined' ? '/wllama/' : __APP_BASE__) +
  'runbun/omp-cli/';
export const ompCliMount = 'node_modules/@oh-my-pi/pi-coding-agent';
export const ompProjectMount = 'workspace';
export const ompProjectCwd = '/workspace';
export const ompAgentDirKey = 'home/user/.omp/agent';
export const ompAgentDir = `/${ompAgentDirKey}`;
export const ompHome = `/${ompAgentDirKey.split('/').slice(0, 2).join('/')}`;

// The stock CLI runs with its upstream defaults. Project isolation comes from
// the copied workspace (dotfiles and Bun executable config are excluded) and
// the Run Bun runtime's no-automatic-project-scripts mode, not from flags that
// remove upstream capabilities.

export type OmpFd = 1 | 2;
export type OmpFile = Uint8Array | string;
export type OmpFiles = ReadonlyMap<string, OmpFile>;
export type OmpModelFetch = (request: Request) => Promise<Response>;

export interface RunBunHostOptions {
  frameUrl?: string;
  onOutput?: (fd: OmpFd, bytes: Uint8Array) => void;
  onRawMode?: (on: boolean) => void;
  onInputReady?: (on: boolean) => void;
  onExit?: (code: number) => void;
  fetchModel?: (request: Request) => Promise<Response>;
}

export interface RunBunStartOptions {
  entry: string;
  files: OmpFiles;
  dirs?: readonly string[];
  args?: readonly string[];
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  cols?: number;
  rows?: number;
  // Must stay false: project files never run their own scripts or installs.
  allowProjectScripts?: boolean;
}

export interface RunBunSession {
  start(options: RunBunStartOptions): Promise<{exitCode: number | null}>;
  stdin(bytes: Uint8Array | null): void;
  resize(cols: number, rows: number): void;
  close(): Promise<void>;
}

export type ConnectRunBun =
  (options?: RunBunHostOptions) => Promise<RunBunSession>;

export interface OmpTerminalInput {
  write(data: string): void;
  resize(cols: number, rows: number): void;
}

export interface OmpTerminalScreen {
  output(data: string): void;
  connect(session: OmpTerminalInput): void;
  disconnect(): void;
}
