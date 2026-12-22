import {openTerminalPackages, terminalRelease} from './terminal-packages.js';
import type {TerminalAsset} from './terminal-packages.js';
import {terminalModule} from './terminal-runtime.js';

export interface TerminalBootAssets {
  readonly libv86: Blob;
  readonly wasmModule: WebAssembly.Module;
  readonly omp: Blob;
  readonly bios: Blob;
  readonly vgaBios: Blob;
  readonly kernel: Blob;
  readonly baseInitrd: Blob;
  readonly terminalInitrd: Blob;
}

export async function terminalInstalled(): Promise<boolean> {
  const store = await openTerminalPackages();
  try {
    return (await store.status())?.version === terminalRelease.version;
  } finally {
    store.close();
  }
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
    if (active?.version !== terminalRelease.version) {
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
    const [libv86, wasmModule, bios, vgaBios, kernel, image, terminalInitrd] =
      await Promise.all([
        read('libv86.mjs'), read('v86.wasm').then(terminalModule),
        read('seabios.bin'), read('vgabios.bin'), read('linux'),
        store.image(version), read('terminal-layer.gz'),
      ]);
    signal.throwIfAborted();
    return {
      libv86, wasmModule, bios, vgaBios, kernel, ...image, terminalInitrd,
    };
  } finally {
    store.close();
  }
}
