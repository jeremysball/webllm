import { isProjectEntry } from './project-entry.ts';

export const ompLimits = Object.freeze({
  files: 128, entries: 2048, depth: 16, fileBytes: 32768,
  totalBytes: 2 * 1024 * 1024, promptBytes: 4096,
});

const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });

export function encodeOmpPrompt(prompt: string): Uint8Array<ArrayBuffer> {
  const task = encoder.encode(prompt);
  if (!task.length || task.length > ompLimits.promptBytes ||
      prompt.includes('\0')) {
    throw new Error('OMP requires a nonempty prompt of at most 4 KiB.');
  }
  return task;
}

interface OmpProject {
  files: ReadonlyMap<string, Uint8Array<ArrayBuffer>>;
  copied: number;
  skipped: number;
}

export function decodeOmpText(data: Uint8Array<ArrayBuffer>): string {
  return decoder.decode(data);
}

export async function captureScopedOmpProject(
  handle: FileSystemDirectoryHandle,
  signal?: AbortSignal,
  onDirectory?: (path: string) => void,
): Promise<OmpProject> {
  const files = new Map<string, Uint8Array<ArrayBuffer>>();
  let entries = 0, copied = 0, skipped = 0;

  async function walk(folder: FileSystemDirectoryHandle, prefix: string,
    depth: number): Promise<void> {
    if (depth > ompLimits.depth) {
      throw new Error('OMP text snapshot has more than 16 directory levels.');
    }
    signal?.throwIfAborted();
    for await (const item of folder.values()) {
      signal?.throwIfAborted();
      if (++entries > ompLimits.entries) {
        throw new Error('OMP text snapshot exceeds 2,048 folder entries.');
      }
      // With /u, only an unpaired surrogate matches this character range.
      if (!isProjectEntry(item.name) || /[\uD800-\uDFFF]/u.test(item.name) ||
          encoder.encode(item.name).byteLength > 255) {
        skipped++;
        continue;
      }
      const path = prefix ? prefix + '/' + item.name : item.name;
      if (encoder.encode(path).byteLength > 1024 || /[\r\n\t]/.test(path)) {
        skipped++;
        continue;
      }
      if (item.kind === 'directory') {
        onDirectory?.(path);
        await walk(item, path, depth + 1);
      } else {
        const file = await item.getFile();
        if (file.size > ompLimits.fileBytes || files.size >= ompLimits.files ||
            copied + file.size > ompLimits.totalBytes) {
          skipped++;
          continue;
        }
        const data = new Uint8Array(await file.arrayBuffer());
        signal?.throwIfAborted();
        if (data.length !== file.size) {
          throw new Error('A project file changed while being copied.');
        }
        if (data.includes(0)) {
          skipped++;
          continue;
        }
        try {
          decodeOmpText(data);
        } catch (error) {
          if (!(error instanceof TypeError)) throw error;
          skipped++;
          continue;
        }
        files.set(path, data);
        copied += data.length;
      }
    }
  }

  await walk(handle, '', 1);
  signal?.throwIfAborted();
  if (!files.size) {
    throw new Error('No readable text files fit in this OMP project snapshot.');
  }
  return { files, copied, skipped };
}
