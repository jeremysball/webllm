import { closeSync, constants, openSync } from "node:fs";
import { posix } from "node:path";

declare global {
  var ompNativeOwnsSqliteVfs: true | undefined;
  var ompNativeSqliteHoldsPath: ((path: string) => boolean) | undefined;
}

export enum HeldFileKind {
  Database = "database",
  WalIndex = "wal-index",
  Locked = "locked",
}

function requireOwner(): void {
  if (globalThis.ompNativeOwnsSqliteVfs !== true) {
    throw new Error("OMP requires an exclusive browser VFS for SQLite");
  }
}

/** The browser VFS coordinates SQLite locks itself; no OFD patch is needed. */
export function installSqliteLockShim(): boolean {
  requireOwner();
  return true;
}

const leases = new Set<string>();
const finalizers = new FinalizationRegistry<string>(path => {
  leases.delete(path);
});

/** Synchronous exclusive lease within the sole owner of a browser VFS. */
export class FileLock {
  #path: string | undefined;

  private constructor(path?: string) {
    this.#path = path;
    if (path === undefined) return;
    leases.add(path);
    finalizers.register(this, path, this);
  }

  static tryAcquire(path: string): FileLock {
    requireOwner();
    const canonical = posix.resolve(path);
    closeSync(openSync(canonical, constants.O_CREAT | constants.O_RDWR, 0o600));
    return new FileLock(leases.has(canonical) ? undefined : canonical);
  }

  static isHeld(path: string): boolean {
    requireOwner();
    return leases.has(posix.resolve(path));
  }

  get acquired(): boolean {
    return this.#path !== undefined;
  }

  release(): void {
    if (this.#path === undefined) return;
    finalizers.unregister(this);
    leases.delete(this.#path);
    this.#path = undefined;
  }
}

export function heldFileKind(path: string): HeldFileKind | null {
  requireOwner();
  const canonical = posix.resolve(path);
  if (leases.has(canonical)) return HeldFileKind.Locked;
  const holdsPath = globalThis.ompNativeSqliteHoldsPath;
  if (!holdsPath) {
    throw new Error("OMP browser SQLite host has no live-file guard");
  }
  if (!holdsPath(canonical)) return null;
  return canonical.endsWith("-shm") ? HeldFileKind.WalIndex : HeldFileKind.Database;
}
