import { statSync } from "node:fs";
import { clearInterval, setInterval } from "node:timers";

function sample(file: string) {
  try {
    return statSync(file, { throwIfNoEntry: false });
  } catch (error) {
    // A path under a replaced parent or temporarily inaccessible is absent
    // to a stat watcher; sample it again at the next tick.
    if (!(error instanceof Error) || !("code" in error) ||
      (error.code !== "ENOTDIR" && error.code !== "ELOOP" &&
       error.code !== "EACCES" && error.code !== "EPERM")) throw error;
  }
}

/** Poll a Run Bun VFS path, re-resolving it after replacement or removal. */
export function pollFile(
  file: string, onChange: () => void, intervalMs: number,
): () => void {
  let previous = sample(file);
  const timer = setInterval(() => {
    const current = sample(file);
    const changed = current?.mtimeMs !== previous?.mtimeMs ||
      current?.ino !== previous?.ino || current?.size !== previous?.size;
    previous = current;
    if (changed) onChange();
  }, intervalMs);
  timer.unref();
  return () => {
    clearInterval(timer);
  };
}
