import {
  attempt, childPath, FileType, order, pathRoot, SearchControl, SearchVfs, walk,
  type GlobMatch, type SearchFilesystem,
} from "./search.ts";
import { createFuzzyRanker, type FuzzyRanker } from "./terminal.ts";

interface DiscoveryOptions {
  path: string;
  hidden?: boolean;
  gitignore?: boolean;
  signal?: unknown;
  timeoutMs?: number;
  filesystem?: SearchFilesystem;
}

export interface ListWorkspaceOptions extends DiscoveryOptions {
  maxDepth: number;
  pruneExcludedDirs?: boolean;
  collectAgentsMd?: boolean;
  reportDirectoryErrors?: boolean;
}

export interface WorkspaceDirectoryError {
  path: string;
  message: string;
}

export interface ListWorkspaceResult {
  entries: GlobMatch[];
  agentsMdFiles: string[];
  truncated: boolean;
  unreadableDirectories: WorkspaceDirectoryError[];
}

export interface FuzzyFindOptions extends DiscoveryOptions {
  query: string;
  cache?: boolean;
  maxResults?: number;
}

export interface FuzzyFindMatch {
  path: string;
  isDirectory: boolean;
  score: number;
}

export interface FuzzyFindResult {
  matches: FuzzyFindMatch[];
  totalMatches: number;
}

// Workspace discovery limits and directory names from upstream workspace.rs.
const agentsName = "AGENTS.md";
const agentsMaxDepth = 4;
const agentsLimit = 200;
const entriesLimit = 100_000;
const excluded: Record<string, true> = {
  ".next": true, dist: true, build: true, target: true, ".venv": true,
  ".cache": true, ".turbo": true, ".parcel-cache": true, coverage: true,
};

function directoryFailure(path: string, cause: unknown): Error {
  const message = cause instanceof Error ? cause.message : String(cause);
  const failure = Error(`Native directory scan failed for ${path}: ${message}`,
    { cause });
  return Object.assign(failure, { code: "GenericFailure" });
}

async function resolveRoot(fs: SearchVfs, path: string): Promise<string> {
  try {
    const root = pathRoot(path);
    if ((await fs.info(root)).kind !== FileType.Dir) {
      throw Error("search path must be a directory");
    }
    return await attempt(fs.canonical(root)) ?? root;
  } catch (error) {
    throw directoryFailure(path, error);
  }
}

function insertAgent(files: string[], path: string): boolean {
  const index = files.findIndex(file => order(file, path) >= 0);
  if (index === -1) {
    if (files.length === agentsLimit) return true;
    files.push(path);
    return false;
  }
  if (files[index] === path) return false;
  files.splice(index, 0, path);
  if (files.length <= agentsLimit) return false;
  files.pop();
  return true;
}

export function listWorkspace(
  options: ListWorkspaceOptions,
): Promise<ListWorkspaceResult> {
  const control = new SearchControl(options);
  return control.run(async () => {
    const fs = new SearchVfs(options);
    const root = await resolveRoot(fs, options.path);
    const maxDepth = options.maxDepth >>> 0;
    const prune = options.pruneExcludedDirs ?? true;
    const minimumDepth = options.collectAgentsMd ? agentsMaxDepth :
      Number(options.reportDirectoryErrors ?? false);
    const walkDepth = Math.max(maxDepth, minimumDepth);
    const result: ListWorkspaceResult = {
      entries: [], agentsMdFiles: [], truncated: false,
      unreadableDirectories: [],
    };
    if (walkDepth === 0) return result;

    for await (const entry of walk(fs, root, control, {
      hidden: options.hidden ?? false, gitignore: options.gitignore ?? true,
      followLinks: false, includeGit: !prune, includeNodeModules: !prune,
      maxDepth: walkDepth, excludes: [],
      ...(options.collectAgentsMd ? { unignoredName: agentsName } : {}),
      prune: (name, kind) => name === ".DS_Store" ||
        (prune && kind === FileType.Dir && Object.hasOwn(excluded, name)),
      onDirectoryError(relative, error) {
        if (!options.reportDirectoryErrors) return;
        if (!relative) throw directoryFailure(root, error);
        result.unreadableDirectories.push({
          path: relative, message: error.message,
        });
      },
    })) {
      const kind = entry.kind;
      if (kind === undefined) continue;
      if (options.collectAgentsMd) {
        let candidate: string | undefined;
        if (kind === FileType.Dir && entry.depth === walkDepth &&
            entry.depth <= agentsMaxDepth) {
          // The walk emits but does not list directories at the depth limit.
          const path = childPath(entry.path, agentsName);
          const info = await attempt(fs.info(path));
          if (info?.kind === FileType.File) {
            candidate = childPath(entry.relative, agentsName);
          }
        } else if (entry.name === agentsName && entry.depth > 1 &&
            entry.depth <= agentsMaxDepth + 1 &&
            (kind === FileType.File || (kind === FileType.Symlink &&
              (await attempt(fs.info(entry.path)))?.kind === FileType.File))) {
          candidate = entry.relative;
        }
        if (candidate && insertAgent(result.agentsMdFiles, candidate)) {
          result.truncated = true;
        }
      }
      if (entry.depth > maxDepth) continue;
      if (result.entries.length === entriesLimit) {
        result.truncated = true;
        continue;
      }
      // The shared walker emits paths in byte order, so the first cap entries
      // are the lexical winners. Mounted listings can already carry metadata.
      const match: GlobMatch = { path: entry.relative, fileType: kind };
      const needsMetadata = entry.mtime === undefined ||
        (kind === FileType.File && entry.size === undefined);
      const metadata = needsMetadata ?
        await attempt(fs.info(entry.path, false)) : entry;
      const mtime = entry.mtime ?? metadata?.mtime;
      const size = entry.size ?? metadata?.size;
      if (mtime !== undefined) match.mtime = mtime;
      if (kind === FileType.File && size !== undefined) match.size = size;
      result.entries.push(match);
    }
    return result;
  });
}

export async function fuzzyFind(
  options: FuzzyFindOptions,
): Promise<FuzzyFindResult> {
  const control = new SearchControl(options);
  let ranker: FuzzyRanker | undefined;
  try {
    return await control.run(async () => {
      const fs = new SearchVfs(options);
      const root = await resolveRoot(fs, options.path);
      control.check();
      const max = (options.maxResults ?? 100) >>> 0;
      if (!max) return { matches: [], totalMatches: 0 };
      const scoring = createFuzzyRanker(options.query, max);
      if (!scoring) return { matches: [], totalMatches: 0 };
      ranker = scoring;

      // Always read the browser VFS afresh; the optional native listing cache
      // is not needed for correctness and cannot track arbitrary providers.
      for await (const entry of walk(fs, root, control, {
        hidden: options.hidden ?? false, gitignore: options.gitignore ?? true,
        followLinks: true, includeGit: false, includeNodeModules: false,
        maxDepth: Infinity, excludes: [], ordered: false,
        onDirectoryError(relative, error) {
          if (!relative) throw directoryFailure(root, error);
        },
      })) {
        control.check();
        if (entry.kind === FileType.File || entry.kind === FileType.Dir) {
          scoring.add(entry.relative, entry.kind === FileType.Dir);
        }
      }
      control.check();
      return scoring.result();
    });
  } finally {
    ranker?.close();
  }
}
