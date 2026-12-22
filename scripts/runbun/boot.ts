import type { VFS } from '@runbun/vfs';
import { CryptoHasher } from './node/crypto';
import path from './node/path';
import { holdsPath } from './node/sqliteEngine';
import { fileURLToPath, pathToFileURL } from './node/url';
import { installOmpBunGlobals } from './omp-globals/install';

const nativeModules = {
  terminal: 'ompNativeTerminalWasm',
  tokenizer: 'ompNativeTokenizerWasm',
  edit: 'ompNativeEditWasm',
  highlight: 'ompNativeHighlightWasm',
  'shell-approval': 'ompNativeShellApprovalWasm',
} as const;

// Called after Run Bun installs its own Bun object and initial VFS, before
// reading project settings or importing the CLI. No project code runs here.
export async function bootOmpRuntime(
  vfs: Pick<VFS, 'readBytes'>,
  bun: Parameters<typeof installOmpBunGlobals>[0],
  mainThread: boolean,
  mainProcess: boolean,
  startTime: number,
  installShell: () => Promise<void>,
) {
  Object.assign(globalThis, { ompNativeProcessStartTime: startTime });
  installOmpBunGlobals(bun, mainThread, { CryptoHasher, pathToFileURL, fileURLToPath });
  for (const [file, key] of Object.entries(nativeModules)) {
    const bytes = vfs.readBytes(`omp/native/${file}.wasm`);
    if (!bytes) continue;
    // VFS.readBytes clones shared buffers before returning them.
    const module = await WebAssembly.compile(bytes as Uint8Array<ArrayBuffer>);
    Object.assign(globalThis, { [key]: module });
  }
  if (mainProcess) Object.assign(globalThis, {
    ompNativeOwnsSqliteVfs: true,
    ompNativeSqliteHoldsPath: (file: string) => holdsPath(path.resolve(file)),
  });
  if (vfs.readBytes('omp/native/shell-approval.wasm')) await installShell();
}
