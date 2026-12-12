export interface StartOptions {
  entry: string;
  files?: ReadonlyMap<string, Uint8Array | string>;
  dirs?: readonly string[];
  args?: readonly string[];
  cwd?: string;
  env?: Readonly<Record<string, string>>;
  cols?: number;
  rows?: number;
  allowProjectScripts?: boolean;
}

export interface ConnectOptions {
  frameUrl?: string | URL;
  onOutput?(fd: 1 | 2, bytes: Uint8Array): void;
  onRawMode?(on: boolean): void;
  onInputReady?(on: boolean): void;
  onExit?(code: number): void;
  fetchModel?(request: Request): Promise<Response>;
  onFileChange?(path: string, data: Uint8Array | string | null): void;
}

export interface RunBunSession {
  start(options: StartOptions): Promise<{ exitCode: number | null }>;
  install(options: {
    files: ReadonlyMap<string, Uint8Array | string>;
    dirs?: readonly string[];
    allowRegistryConfig?: boolean;
  }): Promise<Map<string, Uint8Array | string>>;
  stdin(bytes: Uint8Array | null): void;
  resize(cols: number, rows: number): void;
  stop(): Promise<void>;
  close(): Promise<void>;
}

export function connectRunBun(options?: ConnectOptions): Promise<RunBunSession>;
