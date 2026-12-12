const chunkSize = 4096;

export function createTerminalOutput(onData: (text: string) => void): {
  push(byte: number): void;
  close(): void;
} {
  const buffer = new Uint8Array(chunkSize);
  const decoder = new TextDecoder();
  let used = 0;
  let scheduled = false;
  let closed = false;

  function flush(stream: boolean) {
    if (stream && used === 0) return;
    const bytes = used === chunkSize ? buffer : buffer.subarray(0, used);
    used = 0;
    const text = decoder.decode(bytes, {stream});
    if (text) onData(text);
  }

  function drain() {
    scheduled = false;
    if (!closed) flush(true);
  }

  return {
    push(byte: number) {
      if (closed) return;
      buffer[used++] = byte;
      if (used === chunkSize) {
        flush(true);
      } else if (!scheduled) {
        scheduled = true;
        queueMicrotask(drain);
      }
    },
    close() {
      if (closed) return;
      closed = true;
      flush(false);
    },
  };
}
