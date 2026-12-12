export type Environment = Record<string, string | undefined>;
export type Access = "read" | "write" | "execute";

export interface ShellState {
  cwd: string;
  vars: Map<string, string>;
  exported: Map<string, string>;
}

export interface ShellCommands {
  names: readonly string[];
  handler(request: {name: string; argv: string[]; cwd: string; stdin: string}): Promise<{
    stdout: string; stderr: string; exitCode: number;
  }>;
}

export interface RunRequest {
  command: string;
  restrictions: readonly string[];
  state: ShellState;
  signal: AbortSignal;
  commands?: ShellCommands | undefined;
  access(kind: Access): void;
  output(text: string): void;
}

export interface RunBunShell {
  cwd(): string;
  env(): Environment;
  extensions: readonly string[];
  reserved: readonly string[];
  run(request: RunRequest): Promise<{exitCode: number; exited: boolean}>;
}
