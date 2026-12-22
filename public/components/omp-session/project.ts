// Copies the user-chosen project into the Run Bun VFS exactly once.
// The folder handle stays read-only here: this module never writes back to
// the picked directory. Writes the CLI makes are ephemeral and private.

import { captureScopedOmpProject } from '../omp-project.ts';
import { ompProjectMount } from './contract.ts';

export interface OmpProjectStage {
  files: Map<string, Uint8Array<ArrayBuffer>>;
  copied: number;
  skipped: number;
}

export async function stageOmpProject(
  directory: FileSystemDirectoryHandle,
  signal?: AbortSignal,
): Promise<OmpProjectStage> {
  const snapshot = await captureScopedOmpProject(directory, signal);
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  for (const [path, data] of snapshot.files) {
    files.set(`${ompProjectMount}/${path}`, data);
  }
  return { files, copied: snapshot.copied, skipped: snapshot.skipped };
}
