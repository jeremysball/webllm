// The browser worker VFS uses POSIX paths. As in the upstream path wrapper
// on non-Windows hosts, neither operation rewrites them.
export function expandWindowsLongPath(path: string): string {
  return path;
}

export function getWindowsShortPath(path: string): string {
  return path;
}
