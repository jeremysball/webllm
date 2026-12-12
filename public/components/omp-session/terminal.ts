// Bridges the Run Bun byte streams to xterm without changing either side.
// xterm speaks strings; Run Bun speaks bytes with its own raw-mode semantics.

import type {
  OmpFd, OmpTerminalInput, OmpTerminalScreen,
} from './contract.ts';

const encoder = new TextEncoder();

export interface OmpTerminalChannel {
  readonly input: OmpTerminalInput;
  output(fd: OmpFd, bytes: Uint8Array): void;
  close(): void;
}

export function createOmpTerminalChannel(
  screen: OmpTerminalScreen,
  write: (bytes: Uint8Array) => void,
  resize: (cols: number, rows: number) => void,
): OmpTerminalChannel {
  const decoder = new TextDecoder();
  let closed = false;
  return {
    input: {
      write(data: string) {
        if (!closed) write(encoder.encode(data));
      },
      resize(cols: number, rows: number) {
        if (!closed) resize(cols, rows);
      },
    },
    output(_fd: OmpFd, bytes: Uint8Array) {
      if (closed) return;
      const text = decoder.decode(bytes, { stream: true });
      if (text) screen.output(text);
    },
    close() {
      if (closed) return;
      closed = true;
      const tail = decoder.decode();
      if (tail) screen.output(tail);
    },
  };
}
