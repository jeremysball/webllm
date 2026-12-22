const badFile = 8;
const notSupported = 58;
const illegalSeek = 70;

export function createHighlightWasi(memory: () => WebAssembly.Memory):
  WebAssembly.ModuleImports {
  const open = new Set([0, 1, 2]);
  const data = (): DataView => new DataView(memory().buffer);
  return {
    random_get(ptr: number, length: number): number {
      const view = new Uint8Array(memory().buffer, ptr, length);
      for (let i = 0; i < length; i += 65536) {
        crypto.getRandomValues(view.subarray(i, i + 65536));
      }
      return 0;
    },
    // Grammar parsing does not need access to the CLI environment.
    environ_get(): number { return 0; },
    environ_sizes_get(count: number, size: number): number {
      const view = data();
      view.setUint32(count, 0, true);
      view.setUint32(size, 0, true);
      return 0;
    },
    clock_time_get(clock: number, _precision: bigint, time: number): number {
      if (clock !== 0 && clock !== 1) return notSupported;
      const ms = clock === 0 ? Date.now() : performance.now();
      data().setBigUint64(time, BigInt(Math.trunc(ms * 1e6)), true);
      return 0;
    },
    fd_close(fd: number): number { return open.delete(fd) ? 0 : badFile; },
    fd_seek(fd: number): number { return open.has(fd) ? illegalSeek : badFile; },
    fd_write(fd: number, iov: number, count: number, written: number): number {
      if (!open.has(fd) || fd === 0) return badFile;
      const view = data();
      const decoder = new TextDecoder();
      let bytes = 0;
      let text = "";
      for (let i = 0; i < count; i++) {
        const ptr = view.getUint32(iov + i * 8, true);
        const size = view.getUint32(iov + i * 8 + 4, true);
        text += decoder.decode(new Uint8Array(view.buffer, ptr, size),
          {stream: true});
        bytes += size;
      }
      text += decoder.decode();
      if (fd === 1) console.info(text);
      else console.error(text);
      view.setUint32(written, bytes, true);
      return 0;
    },
    proc_exit(code: number): never {
      throw new Error(`OMP syntax Wasm exited with status ${String(code)}`);
    },
  };
}
