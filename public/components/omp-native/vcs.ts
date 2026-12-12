import {readFileSync, statSync} from "node:fs";
import {posix} from "node:path";

type RepositoryKind = "git" | "jj";

function metadata(path: string) {
  return statSync(path, {throwIfNoEntry: false});
}

function gitMarker(directory: string): boolean {
  const marker = posix.join(directory, ".git");
  const entry = metadata(marker);
  if (entry?.isDirectory()) return metadata(posix.join(marker, "HEAD"))?.isFile() ?? false;
  if (!entry?.isFile()) return false;
  const pointer = readFileSync(marker, "utf8").trim();
  if (!pointer.startsWith("gitdir:")) return false;
  const target = pointer.slice("gitdir:".length).trim();
  return target !== "" && (metadata(posix.resolve(directory, target, "HEAD"))?.isFile() ?? false);
}

function bareGitMarker(directory: string): boolean {
  if (!metadata(posix.join(directory, "HEAD"))?.isFile()) return false;
  const marker = posix.join(directory, "commondir");
  const target = metadata(marker)?.isFile() ? readFileSync(marker, "utf8").trim() : "";
  const common = posix.resolve(directory, target);
  return metadata(posix.join(common, "objects"))?.isDirectory() === true &&
    metadata(posix.join(common, "refs"))?.isDirectory() === true;
}

function jjMarker(directory: string): boolean {
  const marker = posix.join(directory, ".jj", "repo");
  const entry = metadata(marker);
  return entry?.isDirectory() === true || (entry?.isFile() === true &&
    readFileSync(marker, "utf8").trim() !== "");
}

function findRepository(dir: string, kind?: RepositoryKind, bare = false): RepositoryKind | null {
  for (let directory = posix.resolve(dir);;) {
    if (kind !== "jj" && (gitMarker(directory) || (bare && bareGitMarker(directory)))) return "git";
    if (kind !== "git" && jjMarker(directory)) return "jj";
    const parent = posix.dirname(directory);
    if (parent === directory) return null;
    directory = parent;
  }
}

function unsupported(): never {
  const message = "Repository-backed operations require Linux mode; browser projects are read-only text snapshots";
  throw Object.assign(new Error(message), {
    name: "VcsError", code: "Unsupported", exitCode: 1, stdout: "", stderr: message,
  });
}

// The project snapshot excludes Git metadata. Keep normal upstream null/false
// discovery when no repository is visible, even for commands that require a repo.
// If visible metadata is added in the virtual FS, don't claim it isn't a repo.
function discover(dir: string, kind?: RepositoryKind, bare?: boolean): null {
  if (findRepository(dir, kind, bare)) unsupported();
  return null;
}

export const vcsDiscover = (dir: string): null => discover(dir);
export const vcsDiscoverForDisplay = vcsDiscover;
export const vcsGitDiscover = (dir: string, options?: {gitDirs?: boolean} | null): null =>
  discover(dir, "git", options?.gitDirs);
export const vcsGitRepoInfo = (dir: string): null => discover(dir, "git");
export const vcsJjDiscover = (dir: string): null => discover(dir, "jj");
export const vcsIsPureJj = (dir: string): boolean => findRepository(dir) === "jj";
export const vcsGitClone = unsupported;
export const vcsDetachGitDir = unsupported;

export function vcsJoinPatches(parts: string[]): string {
  let joined = "";
  for (const part of parts) {
    joined += part;
    if (!part.endsWith("\n")) joined += "\n";
  }
  return joined;
}
