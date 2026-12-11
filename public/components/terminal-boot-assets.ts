import {openTerminalPackages} from './terminal-packages.js';
import type {TerminalAsset} from './terminal-packages.js';

export interface TerminalBootAssets {
  readonly libv86: Blob;
  readonly wasm: Blob;
  readonly bios: Blob;
  readonly vgaBios: Blob;
  readonly kernel: Blob;
  readonly baseInitrd: Blob;
  readonly terminalInitrd: Blob;
}

export async function loadTerminalBootAssets(
  signal: AbortSignal,
): Promise<TerminalBootAssets> {
  signal.throwIfAborted();
  const store = await openTerminalPackages();
  try {
    signal.throwIfAborted();
    const active = await store.status();
    signal.throwIfAborted();
    if (!active) {
      throw new Error('Install a Terminal package before starting Terminal.');
    }
    const {version} = active;
    async function read(name: TerminalAsset): Promise<Blob> {
      const blob = await store.read(version, name);
      if (!blob) {
        throw new Error(
          `Terminal package ${version} is missing ${name}. Reinstall it.`,
        );
      }
      return blob;
    }
    const [libv86, wasm, bios, vgaBios, kernel, baseInitrd, terminalInitrd] =
      await Promise.all([
        read('libv86.mjs'), read('v86.wasm'), read('seabios.bin'),
        read('vgabios.bin'), read('linux'), read('omp-private.initrd.gz'),
        read('terminal-layer.gz'),
      ]);
    signal.throwIfAborted();
    return {libv86, wasm, bios, vgaBios, kernel, baseInitrd, terminalInitrd};
  } finally {
    store.close();
  }
}
