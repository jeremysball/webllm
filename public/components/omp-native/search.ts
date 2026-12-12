import { lstat, open, readdir, realpath, stat } from "node:fs/promises";
import { basename, dirname, posix } from "node:path";

interface BunMatcher {
  match(path: string): boolean;
}

declare const Bun: {
  version: string;
  Glob: new (pattern: string) => BunMatcher;
} | undefined;

export enum FileType {
  File = 1,
  Dir = 2,
  Symlink = 3,
}

export enum GrepOutputMode {
  Content = "content",
  Count = "count",
  FilesWithMatches = "filesWithMatches",
}

// These read-only protocol values are the subset of the pinned native enums
// used by search. Keeping their enum names makes provider handlers compatible.
enum ShellFsOp {
  Metadata = "metadata",
  SymlinkMetadata = "symlinkMetadata",
  ReadDir = "readDir",
  Canonicalize = "canonicalize",
  Open = "open",
  Read = "read",
  Close = "close",
}

enum ShellFsMissing {
  Existing = "existing",
}

enum ShellFsResolve {
  Physical = "physical",
}

type WireRequest =
  | {
    op: ShellFsOp.Metadata | ShellFsOp.SymlinkMetadata | ShellFsOp.ReadDir;
    path: string;
  }
  | {
    op: ShellFsOp.Canonicalize;
    path: string;
    missing: ShellFsMissing.Existing;
    resolve: ShellFsResolve.Physical;
  }
  | {
    op: ShellFsOp.Open;
    path: string;
    open: { read: true; write: false; append: false; truncate: false;
      create: false; createNew: false };
  }
  | { op: ShellFsOp.Read; handle: number; offset: bigint; length: number }
  | { op: ShellFsOp.Close; handle: number };

export interface SearchFilesystem {
  nativeLocalPaths?: boolean;
  handler: (error: Error | null, request: WireRequest) => Promise<unknown>;
}

interface PathOptions {
  path: string;
  recursive?: boolean;
  hidden?: boolean;
  gitignore?: boolean;
  followLinks?: boolean;
  filesystem?: SearchFilesystem;
  signal?: unknown;
  timeoutMs?: number;
}

export interface GlobOptions extends PathOptions {
  pattern: string;
  fileType?: FileType;
  maxResults?: number;
  cache?: boolean;
  sortByMtime?: boolean;
  includeNodeModules?: boolean;
}

export interface GlobMatch {
  path: string;
  fileType: FileType;
  size?: number;
  mtime?: number;
}

export interface GlobResult {
  matches: GlobMatch[];
  totalMatches: number;
}

export interface SearchOptions {
  pattern: string;
  ignoreCase?: boolean;
  multiline?: boolean;
  maxCount?: number;
  offset?: number;
  contextBefore?: number;
  contextAfter?: number;
  context?: number;
  maxColumns?: number;
  mode?: `${GrepOutputMode}`;
}

export interface GrepOptions extends SearchOptions, PathOptions {
  glob?: string;
  exclude?: string[];
  type?: string;
  maxCountPerFile?: number;
  onMatches?: (matches: GrepMatch[]) => void;
}

export interface ContextLine {
  lineNumber: number;
  line: string;
}

export interface Match extends ContextLine {
  contextBefore?: ContextLine[];
  contextAfter?: ContextLine[];
  truncated?: true;
  column?: number;
}

export interface GrepMatch extends Match {
  path: string;
  matchCount?: number;
}

export interface GrepResult {
  matches: GrepMatch[];
  totalMatches: number;
  filesWithMatches: number;
  filesSearched: number;
  limitReached?: true;
  skippedOversized?: number;
  binaryMatches?: string[];
}

export interface SearchResult {
  matches: Match[];
  matchCount: number;
  limitReached: boolean;
}

const utf8 = new TextDecoder("utf-8", { ignoreBOM: true });
const maxWindow = 4 * 1024 * 1024;
const virtualPath = /^[\w+.-]+:\/\//;
// Match the native walker's UTF-8 path order, including supplementary Unicode.
export function order(a: string, b: string): number {
  const length = Math.min(a.length, b.length);
  for (let i = 0; i < length; i++) {
    const left = a.charCodeAt(i);
    const right = b.charCodeAt(i);
    if (left !== right) {
      return (a.codePointAt(i) ?? left) - (b.codePointAt(i) ?? right);
    }
  }
  return a.length - b.length;
}
const limit = (n: number | undefined): number =>
  n === undefined ? Infinity : Math.max(0, Math.trunc(n));

export class SearchControl {
  #lastYield = performance.now();
  #deadline: number;
  #signal: AbortSignal | undefined;
  #alreadyAborted: boolean;

  constructor(options: PathOptions) {
    const signal = options.signal;
    this.#signal = signal instanceof AbortSignal ? signal : undefined;
    this.#alreadyAborted = typeof signal === "object" && signal !== null &&
      "aborted" in signal && signal.aborted === true;
    this.#deadline = performance.now() + limit(options.timeoutMs);
  }

  #interruption(): Error | undefined {
    if (this.#alreadyAborted || this.#signal?.aborted) {
      return Object.assign(Error("Aborted: Signal"), {
        name: "AbortError", code: "Cancelled",
      });
    }
    if (performance.now() >= this.#deadline) {
      return Object.assign(Error("Aborted: Timeout"), {
        code: "GenericFailure",
      });
    }
  }

  check(): void {
    const error = this.#interruption();
    if (error) throw error;
  }

  async pulse(): Promise<void> {
    if (performance.now() - this.#lastYield >= 8) {
      await new Promise<void>(resolve => setTimeout(resolve, 0));
      this.#lastYield = performance.now();
    }
    this.check();
  }

  async run<T>(work: () => Promise<T>): Promise<T> {
    this.check();
    let rejectInterrupt: (error: Error) => void = () => {};
    const interrupted = new Promise<never>((_, reject) => {
      rejectInterrupt = reject;
    });
    const stop = (): void => {
      const error = this.#interruption();
      if (error) rejectInterrupt(error);
    };
    this.#signal?.addEventListener("abort", stop, { once: true });
    const delay = this.#deadline - performance.now();
    const timer = delay <= 2_147_483_647
      ? setTimeout(stop, Math.ceil(delay)) : undefined;
    try {
      const result = await Promise.race([work(), interrupted]);
      this.check();
      return result;
    } finally {
      this.#signal?.removeEventListener("abort", stop);
      clearTimeout(timer);
    }
  }
}

interface Metadata {
  kind: FileType | undefined;
  size?: number;
  mtime?: number;
}

interface Entry extends Metadata {
  name: string;
}

interface LocalEntry {
  isFile(): boolean;
  isDirectory(): boolean;
  isSymbolicLink(): boolean;
}

function localKind(entry: LocalEntry): FileType | undefined {
  if (entry.isFile()) return FileType.File;
  if (entry.isDirectory()) return FileType.Dir;
  if (entry.isSymbolicLink()) return FileType.Symlink;
}

function wireKind(value: unknown): FileType | undefined {
  if (value === "file") return FileType.File;
  if (value === "dir") return FileType.Dir;
  if (value === "symlink") return FileType.Symlink;
}

function wireMetadata(value: unknown): Metadata {
  if (!value || typeof value !== "object" || !("fileType" in value)) {
    throw Error("Invalid search provider metadata");
  }
  const metadata: Metadata = { kind: wireKind(value.fileType) };
  if ("size" in value) {
    const size = value.size;
    if (typeof size === "number" || typeof size === "bigint") {
      metadata.size = Number(size);
    }
  }
  if ("mtimeNs" in value) {
    const ns = value.mtimeNs;
    if (typeof ns === "number" || typeof ns === "bigint") {
      metadata.mtime = Number(ns) / 1_000_000;
    }
  }
  return metadata;
}

function isEntries(value: unknown): value is unknown[] {
  return Array.isArray(value);
}

function wireEntries(value: unknown): Entry[] {
  if (!isEntries(value)) throw Error("Invalid search provider listing");
  const entries: Entry[] = [];
  for (const entry of value) {
    if (!entry || typeof entry !== "object" || !("name" in entry) ||
        typeof entry.name !== "string" || !("fileType" in entry)) {
      throw Error("Invalid search provider directory entry");
    }
    if (!entry.name || entry.name === "." || entry.name === ".." ||
        /[/\u0000]/u.test(entry.name)) {
      throw Error("Invalid search provider directory entry name");
    }
    const info = "metadata" in entry && entry.metadata
      ? wireMetadata(entry.metadata) : { kind: wireKind(entry.fileType) };
    entries.push({ name: entry.name, ...info });
  }
  return entries;
}

function searchError(error: unknown): error is Error {
  return error instanceof Error && "code" in error &&
    ["ENOENT", "EACCES", "EPERM", "ENOTDIR", "EISDIR", "ELOOP"].some(
      code => code === error.code,
    );
}

function localPath(path: string): boolean {
  return path.startsWith("/") && !path.includes("\0") &&
    !path.includes("://");
}

export function childPath(path: string, child: string): string {
  return path.endsWith("/") ? path + child : `${path}/${child}`;
}

export function pathRoot(path: string): string {
  if (path.includes("\0")) throw Error("Invalid NUL in search path");
  if (virtualPath.test(path)) return path;
  if (path.includes("://")) {
    throw Error(`Invalid search path: ${path}`);
  }
  return posix.resolve(path);
}

export class SearchVfs {
  #provider: SearchFilesystem | undefined;
  #buffer: Uint8Array<ArrayBuffer> | undefined;

  constructor(options: PathOptions) {
    if (typeof Bun === "undefined" || !Bun.version.endsWith("-browser")) {
      throw Error("Search requires the Run Bun browser filesystem");
    }
    this.#provider = options.filesystem;
  }

  #routed(path: string): boolean {
    return virtualPath.test(path) ||
      (this.#provider !== undefined && !this.#provider.nativeLocalPaths);
  }

  async #request(request: WireRequest): Promise<object> {
    if (!this.#provider) throw Error("No filesystem mounted for search URL");
    const reply = await this.#provider.handler(null, request);
    if (!reply || typeof reply !== "object") {
      throw Error("Invalid search provider response");
    }
    if ("error" in reply && reply.error) {
      const error = reply.error;
      if (typeof error === "object" && "code" in error) {
        const message = "message" in error && typeof error.message === "string"
          ? error.message : String(error.code);
        throw Object.assign(Error(message), { code: error.code });
      }
      throw Error("Invalid search provider error");
    }
    return reply;
  }

  #redirect(reply: object): string | undefined {
    if (!("local" in reply) || reply.local === undefined) return;
    if (typeof reply.local !== "string" || !localPath(reply.local)) {
      throw Error("Invalid Run Bun filesystem redirect");
    }
    // `node:fs/promises` is Run Bun's worker VFS, never a server-side fs.
    return reply.local;
  }

  async info(path: string, follow = true): Promise<Metadata> {
    if (this.#routed(path)) {
      const op = follow ? ShellFsOp.Metadata : ShellFsOp.SymlinkMetadata;
      const reply = await this.#request({ op, path });
      const local = this.#redirect(reply);
      if (!local) return wireMetadata("metadata" in reply && reply.metadata);
      path = local;
    }
    const info = await (follow ? stat(path) : lstat(path));
    return { kind: localKind(info), size: info.size, mtime: info.mtimeMs };
  }

  async list(path: string): Promise<Entry[]> {
    if (this.#routed(path)) {
      const reply = await this.#request({ op: ShellFsOp.ReadDir, path });
      const local = this.#redirect(reply);
      if (!local) return wireEntries("entries" in reply && reply.entries);
      path = local;
    }
    const entries = await readdir(path, { withFileTypes: true });
    return entries.map(entry => ({
      name: entry.name, kind: localKind(entry),
    }));
  }

  async canonical(path: string): Promise<string> {
    if (!this.#routed(path)) return realpath(path);
    const reply = await this.#request({
      op: ShellFsOp.Canonicalize, path,
      missing: ShellFsMissing.Existing, resolve: ShellFsResolve.Physical,
    });
    const authority = /^[\w+.-]+:\/\/[^/]*/u;
    if ("path" in reply && typeof reply.path === "string" &&
        !reply.path.includes("\0") &&
        reply.path.match(authority)?.[0] === path.match(authority)?.[0] &&
        (virtualPath.test(path) || localPath(reply.path))) {
      return reply.path;
    }
    // Mount roots keep their URL spellings, even when backed by local VFS.
    return path;
  }

  async read(
    path: string, cap: number, control: SearchControl, deferOnOverflow = false,
  ): Promise<string | null> {
    if (this.#routed(path)) {
      const reply = await this.#request({ op: ShellFsOp.Open, path, open: {
        read: true, write: false, append: false, truncate: false,
        create: false, createNew: false,
      } });
      const local = this.#redirect(reply);
      if (!local) {
        if (!("handle" in reply) || typeof reply.handle !== "number") {
          throw Error("Invalid search provider read handle");
        }
        const handle = reply.handle;
        const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
        let text = "";
        try {
          const end = cap + Number(deferOnOverflow);
          let offset = 0;
          while (offset < end) {
            await control.pulse();
            const length = Math.min(maxWindow, end - offset);
            const part = await this.#request({
              op: ShellFsOp.Read, handle, offset: BigInt(offset), length,
            });
            if (!("data" in part) || !(part.data instanceof Uint8Array) ||
                part.data.length > length) {
              throw Error("Invalid search provider read response");
            }
            if (!part.data.length) break;
            offset += part.data.length;
            if (offset > cap) return null;
            text += decoder.decode(part.data, { stream: true });
          }
          return text + decoder.decode();
        } finally {
          await this.#request({ op: ShellFsOp.Close, handle });
        }
      }
      path = local;
    }
    control.check();
    const file = await open(path, "r");
    try {
      if (cap === Infinity) return utf8.decode(await file.readFile());
      if (deferOnOverflow && (await file.stat()).size > cap) return null;
      const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
      const buffer = this.#buffer ??= new Uint8Array(64 * 1024);
      let text = "";
      for (let offset = 0; offset < cap;) {
        await control.pulse();
        const { bytesRead } = await file.read(
          buffer, 0, Math.min(buffer.length, cap - offset), offset,
        );
        if (!bytesRead) break;
        text += decoder.decode(buffer.subarray(0, bytesRead), { stream: true });
        offset += bytesRead;
      }
      return text + decoder.decode();
    } finally {
      await file.close();
    }
  }
}

function makeMatcher(pattern: string): BunMatcher {
  if (typeof Bun === "undefined") {
    throw Error("Run Bun glob matcher is not installed");
  }
  return new Bun.Glob(pattern.startsWith("!") ? `\\${pattern}` : pattern);
}

// Bun treats even a one-alternative brace group as special. OMP only treats
// closed groups with a comma as unions, and repairs unclosed groups.
function normalizePattern(pattern: string): string {
  const escaped = new Set<number>();
  const braces: { index: number; union: boolean }[] = [];
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "[") {
      let start = i + 1;
      if (pattern[start] === "!" || pattern[start] === "^") start++;
      if (pattern[start] === "]") start++;
      const end = pattern.indexOf("]", start);
      if (end < 0) throw Error(`Invalid glob pattern: ${pattern}`);
      i = end;
    } else if (c === "{") {
      braces.push({ index: i, union: false });
    } else if (c === ",") {
      const brace = braces.at(-1);
      if (brace) brace.union = true;
    } else if (c === "}") {
      const brace = braces.pop();
      if (!brace) throw Error(`Invalid glob pattern: ${pattern}`);
      if (!brace.union) {
        escaped.add(brace.index);
        escaped.add(i);
      }
    }
  }
  if (escaped.size) {
    pattern = pattern.replace(/[{}]/gu, (brace: string, index: number) =>
      escaped.has(index) ? `\\${brace}` : brace);
  }
  return pattern + "}".repeat(braces.length);
}

function select(raw: string, recursive: boolean): BunMatcher {
  let pattern = raw.replaceAll("\\", "/").replace(/\/$/u, "");
  if (recursive && !pattern.includes("/") && !pattern.startsWith("**") &&
      !/^\{[^*?\[\]{}]+,[^*?\[\]{}]+\}$/u.test(pattern)) {
    pattern = `**/${pattern}`;
  }
  return makeMatcher(normalizePattern(pattern));
}

interface Rule {
  matcher: BunMatcher;
  dir: boolean;
  unignore: boolean;
}

type IgnoreFiles = [Rule[], Rule[], Rule[]];
interface IgnoreFrame {
  prefix: string;
  rules: IgnoreFiles;
}

function ignoreRules(contents: string): Rule[] {
  const rules: Rule[] = [];
  for (let text of contents.replace(/^\uFEFF/u, "").split(/\r?\n/u)) {
    text = text.replace(/(?<!\\) +$/u, "");
    if (!text || text.startsWith("#")) continue;
    const unignore = text.startsWith("!");
    if (unignore) text = text.slice(1);
    const anchored = text.startsWith("/");
    if (anchored) text = text.slice(1);
    const dir = text.endsWith("/");
    if (dir) text = text.slice(0, -1);
    if (!text) continue;
    // Gitignore braces are literal, unlike OMP search globs.
    text = text.replace(/(?<!\\)[{}]/gu, "\\$&");
    if (!anchored && !text.includes("/")) text = `**/${text}`;
    rules.push({ matcher: makeMatcher(text), dir, unignore });
  }
  return rules;
}

function ignored(path: string, dir: boolean, frames: IgnoreFrame[]): boolean {
  for (const source of [0, 1, 2]) {
    for (let i = frames.length - 1; i >= 0; i--) {
      const frame = frames[i];
      if (!frame) continue;
      const local = path.slice(frame.prefix.length);
      const rules = frame.rules[source] ?? [];
      for (let j = rules.length - 1; j >= 0; j--) {
        const rule = rules[j];
        if (rule && (!rule.dir || dir) && rule.matcher.match(local)) {
          return !rule.unignore;
        }
      }
    }
  }
  return false;
}

export async function attempt<T>(
  work: Promise<T>, onError?: (error: Error) => void,
): Promise<T | undefined> {
  try {
    return await work;
  } catch (error) {
    if (!searchError(error)) throw error;
    onError?.(error);
  }
}

async function readIgnores(
  fs: SearchVfs, path: string, entries: Entry[], control: SearchControl,
): Promise<IgnoreFiles> {
  const rules: IgnoreFiles = [[], [], []];
  for (const [index, file] of [".ignore", ".gitignore", ".git/info/exclude"]
    .entries()) {
    const entry = entries.find(e => e.name === (index === 2 ? ".git" : file));
    if (!entry || entry.kind !== (index === 2 ? FileType.Dir : FileType.File)) {
      continue;
    }
    const text = await attempt(fs.read(childPath(path, file), maxWindow,
      control));
    if (text) rules[index] = ignoreRules(text);
  }
  return rules;
}

async function parentIgnores(
  fs: SearchVfs, root: string, control: SearchControl,
): Promise<IgnoreFrame[]> {
  if (virtualPath.test(root)) return [];
  const frames: IgnoreFrame[] = [];
  for (let path = dirname(root); path !== root; path = dirname(path)) {
    await control.pulse();
    const entries = await attempt(fs.list(path));
    if (entries) {
      const prefix = path.endsWith("/") ? path : `${path}/`;
      const rules = await readIgnores(fs, path, entries, control);
      const pathToRoot = root.slice(prefix.length);
      for (const list of rules) {
        // A rule excluding the explicit search root never hides that root.
        for (let i = list.length - 1; i >= 0; i--) {
          if (list[i]?.matcher.match(pathToRoot)) list.splice(i, 1);
        }
      }
      frames.push({ prefix, rules });
      if (entries.some(e => e.name === ".git" || e.name === ".jj")) break;
    }
    if (path === "/") break;
  }
  return frames.reverse();
}

export interface WalkEntry extends Entry {
  path: string;
  relative: string;
  link: boolean;
  depth: number;
}

export interface WalkOptions {
  hidden: boolean;
  gitignore: boolean;
  followLinks: boolean;
  includeGit: boolean;
  includeNodeModules: boolean;
  maxDepth: number;
  excludes: BunMatcher[];
  scope?: BunMatcher;
  prune?(name: string, kind: FileType): boolean;
  unignoredName?: string;
  ordered?: boolean;
  onDirectoryError?: (relative: string, error: Error) => void;
}

export async function* walk(
  fs: SearchVfs, root: string, control: SearchControl, options: WalkOptions,
): AsyncGenerator<WalkEntry, void, unknown> {
  const onDirectoryError = options.onDirectoryError;
  const rootEntries = onDirectoryError
    ? await attempt(fs.list(root), error => { onDirectoryError("", error); })
    : await fs.list(root);
  if (!rootEntries) return;
  const repository = rootEntries.some(
    e => e.name === ".git" || e.name === ".jj",
  );
  const inherited = options.gitignore && !repository
    ? await parentIgnores(fs, root, control) : [];
  const seen = new Set<string>([root]);
  yield* descend(root, "", rootEntries, inherited, false, 1);

  async function* descend(
    dir: string, prefix: string, entries: Entry[], inherited: IgnoreFrame[],
    scoped: boolean, depth: number,
  ): AsyncGenerator<WalkEntry, void, unknown> {
    const frames = options.gitignore ? [...inherited, {
      prefix: childPath(dir, ""),
      rules: await readIgnores(fs, dir, entries, control),
    }] : inherited;
    const pending: { key: string; entry: WalkEntry; sub?: true;
      canonical?: string | undefined }[] = [];
    for (const entry of entries) {
      await control.pulse();
      if ((!options.hidden && entry.name.startsWith(".")) ||
          (!options.includeGit && entry.name === ".git") ||
          (!options.includeNodeModules && entry.name === "node_modules")) {
        continue;
      }
      const relative = prefix + entry.name;
      if (options.excludes.some(exclude => exclude.match(relative))) continue;
      const path = childPath(dir, entry.name);
      const link = entry.kind === FileType.Symlink;
      const info = link && options.followLinks
        ? await attempt(fs.info(path)) : entry;
      if (info?.kind === undefined || options.prune?.(entry.name, info.kind)) {
        continue;
      }
      const directory = info.kind === FileType.Dir;
      if ((directory || entry.name !== options.unignoredName) &&
          ignored(path, directory, frames)) continue;
      let canonical: string | undefined;
      if (directory && link) {
        canonical = await attempt(fs.canonical(path));
        if (canonical === undefined || seen.has(canonical)) continue;
      }
      const walkEntry = {
        ...info, name: entry.name, path, relative, link, depth,
      };
      if (!options.scope || scoped || options.scope.match(relative)) {
        pending.push({ key: entry.name, entry: walkEntry });
      }
      if (directory && depth < options.maxDepth) {
        pending.push({
          key: `${entry.name}/`, entry: walkEntry, sub: true, canonical,
        });
      }
    }
    if (options.ordered !== false) pending.sort((a, b) => order(a.key, b.key));
    for (const { entry, sub, canonical } of pending) {
      await control.pulse();
      if (!sub) {
        yield entry;
        continue;
      }
      const target = canonical ?? (options.followLinks
        ? await attempt(fs.canonical(entry.path)) : entry.path);
      if (target === undefined || seen.has(target)) continue;
      const children = await attempt(fs.list(entry.path), onDirectoryError &&
        (error => { onDirectoryError(entry.relative, error); }));
      if (!children) continue;
      seen.add(target);
      const childScoped = scoped || !!options.scope?.match(entry.relative);
      yield* descend(entry.path, `${entry.relative}/`, children, frames,
        childScoped, depth + 1);
      seen.delete(target);
    }
  }
}

export async function glob(
  options: GlobOptions,
  onMatch?: ((error: Error | null, match: GlobMatch) => void) | null,
): Promise<GlobResult> {
  const control = new SearchControl(options);
  return control.run(async () => {
    const fs = new SearchVfs(options);
    let root = pathRoot(options.path);
    if ((await fs.info(root)).kind !== FileType.Dir) {
      throw Object.assign(Error(`Search path must be a directory: ${root}`),
        { code: "ENOTDIR" });
    }
    root = await attempt(fs.canonical(root)) ?? root;
    const pattern = options.pattern.trim() || "*";
    const recursive = options.recursive ?? true;
    const matcher = select(pattern, recursive);
    const filter = options.fileType;
    const sorted = options.sortByMtime ?? false;
    const max = limit(options.maxResults);
    const matches: GlobMatch[] = [];
    if (max === 0) return { matches, totalMatches: 0 };
    const segments = pattern.replaceAll("\\", "/").split("/");
    const nested = recursive && segments.length === 1;
    const maxDepth = pattern.includes("**") || nested
      ? Infinity : segments.length;
    for await (const entry of walk(fs, root, control, {
      hidden: options.hidden ?? false, gitignore: options.gitignore ?? true,
      followLinks: options.followLinks ?? false,
      includeGit: segments.includes(".git"),
      includeNodeModules: options.includeNodeModules ??
        pattern.includes("node_modules"), maxDepth, excludes: [],
    })) {
      if (!matcher.match(entry.relative)) continue;
      let info: Metadata = entry;
      const resolve = info.kind === FileType.Symlink && filter !== undefined &&
        filter !== FileType.Symlink;
      if (filter !== undefined && filter !== info.kind && !resolve) continue;
      if (resolve || (sorted && (info.mtime === undefined ||
          (info.kind === FileType.File && info.size === undefined)))) {
        const follow = resolve ||
          (entry.link && info.kind !== FileType.Symlink);
        const metadata = await attempt(fs.info(entry.path, follow));
        if (!metadata) continue;
        info = metadata;
      }
      if (info.kind === undefined ||
          (filter !== undefined && filter !== info.kind)) {
        continue;
      }
      const found: GlobMatch = { path: entry.relative, fileType: info.kind };
      // Minimal listings only include metadata from resolving a symlink.
      if (sorted ||
          (entry.link && filter !== undefined &&
            info.kind !== FileType.Symlink)) {
        if (info.kind === FileType.File && info.size !== undefined) {
          found.size = info.size;
        }
        if (info.mtime !== undefined) found.mtime = Math.floor(info.mtime);
      }
      matches.push(found);
      if (!sorted && matches.length === max) break;
    }
    if (sorted) {
      matches.sort((a, b) => (b.mtime ?? 0) - (a.mtime ?? 0) ||
        order(a.path, b.path));
      if (matches.length > max) matches.length = max;
    }
    if (onMatch) for (const match of matches) {
      control.check();
      onMatch(null, match);
    }
    return { matches, totalMatches: matches.length };
  });
}

const types = new Map<string, string[]>();
for (const [aliases, extensions] of [
  ["js javascript", "js jsx mjs cjs"], ["ts typescript", "ts tsx mts cts"],
  ["json", "json jsonc json5"], ["yaml yml", "yaml yml"],
  ["toml", "toml"], ["md markdown", "md markdown mdx"],
  ["py python", "py pyi"], ["rs rust", "rs"], ["go", "go"], ["java", "java"],
  ["kt kotlin", "kt kts"], ["c", "c h"], ["cpp cxx", "cpp cc cxx hpp hxx hh"],
  ["cs csharp", "cs csx"], ["php", "php phtml"], ["rb ruby", "rb rake gemspec"],
  ["sh bash", "sh bash zsh"], ["zsh", "zsh"], ["fish", "fish"],
  ["html", "html htm"], ["css", "css"], ["scss", "scss"], ["sass", "sass"],
  ["less", "less"], ["xml", "xml"],
]) {
  for (const alias of aliases?.split(" ") ?? []) {
    types.set(alias, extensions?.split(" ") ?? []);
  }
}

function fileFilter(type: string | undefined): (name: string) => boolean {
  const filter = type?.trim().replace(/^\.+/u, "").toLowerCase();
  if (!filter) return () => true;
  if (filter === "docker" || filter === "dockerfile") {
    return name => name.toLowerCase() === "dockerfile";
  }
  if (filter === "make" || filter === "makefile") {
    return name => name.toLowerCase() === "makefile";
  }
  const known = types.get(filter);
  return name => {
    const lower = name.toLowerCase();
    const dot = lower.lastIndexOf(".");
    const ext = dot < 0 ? "" : lower.slice(dot + 1);
    return known ? known.includes(ext) : ext === filter || lower === filter;
  };
}

interface Pattern {
  regex: RegExp;
  spans: boolean;
}

const literal = (text: string): string =>
  text.replace(/[\\^$.*+?()[\]{}|]/gu, "\\$&");

function compile(pattern: string, ignoreCase: boolean): Pattern {
  const leading = /^\(\?([ims]+)\)/u.exec(pattern);
  const modifiers = leading?.[1] ?? "";
  const flags = `gmu${ignoreCase || modifiers.includes("i") ? "i" : ""}` +
    (modifiers.includes("s") ? "s" : "");
  const tokens =
    /\\(?:[pPu]\{[^}]*\}|x\{[\dA-Fa-f]+\}|.|$)|\{\d+(?:,\d*)?\}|[{}]/gsu;
  const source = pattern.slice(leading?.[0].length ?? 0)
    .replace(tokens, token => {
      if (token === "\\A") return "(?<![\\s\\S])";
      if (token === "\\z") return "(?![\\s\\S])";
      if (token === "\\R") return "(?:\\r\\n|[\\r\\n\\u0085\\u2028\\u2029])";
      if (token.startsWith("\\x{")) return `\\u${token.slice(2)}`;
      // JFind quotes these punctuation characters in keyword alternatives.
      if (token.length === 2 && /[&#~-]/u.test(token)) {
        return `\\x${token.charCodeAt(1).toString(16)}`;
      }
      return token === "{" || token === "}" ? `\\${token}` : token;
    });
  const spans = modifiers.includes("s") || /\n|\\[nsDWSRv]|\[\^/u.test(pattern);
  try {
    return { regex: new RegExp(source, flags), spans };
  } catch (error) {
    if (!(error instanceof SyntaxError)) throw error;
    if (/parenthes|unterminated group/iu.test(error.message)) {
      try {
        return {
          regex: new RegExp(source.replace(/(?<!\\)[()]/gu, "\\$&"), flags),
          spans,
        };
      } catch (escaped) {
        if (!(escaped instanceof SyntaxError)) throw escaped;
      }
    }
    return { regex: new RegExp(literal(pattern), flags), spans: false };
  }
}

interface Block {
  start: number;
  end: number;
  first: number;
  last: number;
  index: number;
  edge: number;
}

function lineEnd(text: string, start: number): number {
  const end = text.indexOf("\n", start);
  return end === -1 ? text.length : end;
}

function* blocks(
  text: string, pattern: Pattern, multiline: boolean,
): Generator<Block | undefined, void, unknown> {
  const { regex } = pattern;
  regex.lastIndex = 0;
  if (!multiline || !pattern.spans) {
    for (let start = 0, first = 1; start < text.length; first++) {
      const end = lineEnd(text, start);
      const line = text.slice(start, end).replace(/\r$/u, "");
      regex.lastIndex = 0;
      const match = regex.exec(line);
      yield match ? { start, end, first, last: first,
        index: match.index, edge: match.index + match[0].length } : undefined;
      start = end + 1;
    }
    return;
  }
  let start = 0;
  let end = lineEnd(text, 0);
  let number = 1;
  let block: Block | undefined;
  for (let match = regex.exec(text); match; match = regex.exec(text)) {
    if (match.index === text.length && text.endsWith("\n")) break;
    if (!match[0].length) {
      const cp = text.codePointAt(regex.lastIndex) ?? 0;
      regex.lastIndex += cp > 0xffff ? 2 : 1;
    }
    while (end < match.index) {
      start = end + 1;
      end = lineEnd(text, start);
      number++;
    }
    const first = number;
    const from = start;
    const right = match.index + match[0].length;
    while (end < right - 1) {
      start = end + 1;
      end = lineEnd(text, start);
      number++;
    }
    if (block && first <= block.last + 1) {
      block.end = end;
      block.last = number;
      yield undefined;
    } else {
      if (block) yield block;
      block = { start: from, end, first, last: number,
        index: match.index - from, edge: right - from };
    }
  }
  if (block) yield block;
}

function width(text: string): number {
  let bytes = 0;
  for (const char of text) bytes += byteWidth(char);
  return bytes;
}

function byteWidth(char: string): number {
  const cp = char.codePointAt(0) ?? 0;
  return cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4;
}

function cut(text: string, bytes: number, from = 0): string {
  let start = 0;
  let end = 0;
  let at = 0;
  for (const char of text) {
    const next = at + byteWidth(char);
    if (next > from + bytes) break;
    end += char.length;
    if (at < from) start = end;
    at = next;
  }
  return text.slice(start, end);
}

function render(block: Block, text: string, options: SearchOptions): Match {
  const line = text.slice(block.start, block.end).trimEnd();
  const max = limit(options.maxColumns);
  const found: Match = { lineNumber: block.first, line };
  if (max !== Infinity && line.length * 3 > max && width(line) > max) {
    const start = line.slice(0, block.index);
    let column = 1;
    for (let i = 0; i < start.length; i++, column++) {
      if ((start.codePointAt(i) ?? 0) > 0xffff) i++;
    }
    found.column = column;
    found.truncated = true;
    const left = width(start);
    const right = width(line.slice(0, block.edge));
    const head = Math.max(0, max - 3);
    const body = Math.max(0, max - 6);
    if (right <= head || !body) found.line = `${cut(line, head)}...`;
    else {
      const margin = Math.max(0, Math.floor((body - right + left) / 2));
      const at = Math.max(0, left - margin);
      const length = width(line);
      found.line = at + body >= length
        ? `...${cut(line, head, length - head)}`
        : `${at ? "..." : ""}${cut(line, body, at)}...`;
    }
  }
  return found;
}

function contextLine(
  text: string, number: number, start: number, end: number, max: number,
): ContextLine {
  let line = text.slice(start, end).trimEnd();
  if (max !== Infinity && line.length * 3 > max && width(line) > max) {
    line = `${cut(line, Math.max(0, max - 3))}...`;
  }
  return { lineNumber: number, line };
}

function addContext(
  text: string, found: Match, current: Block, previous: Block | undefined,
  next: Block | undefined, options: SearchOptions,
): void {
  const legacy = options.contextBefore === undefined &&
    options.contextAfter === undefined ? options.context ?? 0 : 0;
  const before = options.contextBefore ?? legacy;
  const after = options.contextAfter ?? legacy;
  const max = limit(options.maxColumns);
  const prior = Math.max(previous ? previous.last + after + 1 : 1,
    current.first - before);
  for (let n = current.first - 1, end = current.start - 1; n >= prior; n--) {
    const start = end <= 0 ? 0 : text.lastIndexOf("\n", end - 1) + 1;
    (found.contextBefore ??= []).push(contextLine(text, n, start, end, max));
    end = start - 1;
  }
  found.contextBefore?.reverse();
  const stop = Math.min(current.last + after, (next?.first ?? Infinity) - 1);
  let start = current.end + 1;
  for (let n = current.last + 1; n <= stop && start < text.length; n++) {
    const end = lineEnd(text, start);
    (found.contextAfter ??= []).push(contextLine(text, n, start, end, max));
    start = end + 1;
  }
}

interface Scan {
  matches: Match[];
  count: number;
  limited: boolean;
  binary: boolean;
}

function* scan(
  text: string, pattern: Pattern, options: SearchOptions, binary: boolean,
  offset: number, max: number, probe: boolean,
): Generator<void, Scan, unknown> {
  const result: Scan = { matches: [], count: 0, limited: false, binary: false };
  let nul = binary ? text.indexOf("\0") : -1;
  const earlyNul = nul >= 0 && nul < 64 * 1024;
  const content = !options.mode || options.mode === "content";
  let previous: Block | undefined;
  let pending: Block | undefined;
  let found: Match | undefined;
  for (const block of blocks(text, pattern, options.multiline ?? false)) {
    yield;
    if (!block) continue;
    if (earlyNul) {
      result.binary = true;
      break;
    }
    if (found && pending) {
      addContext(text, found, pending, previous, block, options);
      previous = pending;
      found = undefined;
    }
    if (nul >= 0 && nul < block.start) nul = text.indexOf("\0", block.start);
    if (nul >= 0 && nul < block.end) {
      result.binary = true;
      break;
    }
    if (result.count >= offset + max) {
      result.limited = true;
      if (probe) result.count++;
      break;
    }
    result.count++;
    if (result.count <= offset || !content) continue;
    found = render(block, text, options);
    pending = block;
    result.matches.push(found);
  }
  if (found && pending) addContext(text, found, pending, previous, undefined,
    options);
  return result;
}

export function search(
  content: string | Uint8Array, options: SearchOptions,
): SearchResult {
  const text = typeof content === "string" ? content : utf8.decode(content);
  const pattern = compile(options.pattern, options.ignoreCase ?? false);
  const offset = options.offset ?? 0;
  const max = limit(options.maxCount);
  const matches = scan(text, pattern, options, false, offset, max, true);
  let next = matches.next();
  while (!next.done) next = matches.next();
  return {
    matches: next.value.matches, matchCount: next.value.count,
    limitReached: next.value.limited ||
      (next.value.count > offset && next.value.count - offset >= max),
  };
}

export function hasMatch(
  content: string | Uint8Array, pattern: string | Uint8Array,
  ignoreCase?: boolean | null, multiline?: boolean | null,
): boolean {
  const query = typeof pattern === "string" ? pattern
    : new TextDecoder("utf-8", { fatal: true, ignoreBOM: true })
      .decode(pattern);
  const matcher = compile(query, ignoreCase ?? false);
  const text = typeof content === "string" ? content : utf8.decode(content);
  if (!text || multiline) return matcher.regex.test(text);
  for (const block of blocks(text, matcher, multiline ?? false)) {
    if (block) return true;
  }
  return false;
}

export async function grep(
  options: GrepOptions,
  onMatch?: ((error: Error | null, match: GrepMatch) => void) | null,
): Promise<GrepResult> {
  if (options.onMatches && (options.maxCount !== undefined || options.offset)) {
    throw Error("Streaming grep does not support maxCount or offset");
  }
  const control = new SearchControl(options);
  return control.run(async () => {
    const fs = new SearchVfs(options);
    let root = pathRoot(options.path);
    const rootInfo = await fs.info(root);
    const single = rootInfo.kind === FileType.File;
    const pattern = compile(options.pattern, options.ignoreCase ?? false);
    const filter = fileFilter(options.type);
    const scope = options.glob?.trim();
    const excludes = (options.exclude ?? []).flatMap(exclusion => {
      const value = exclusion.trim().replaceAll("\\", "/").replace(/\/$/u, "");
      if (!value) return [];
      const relative = value.replace(/^\//u, "");
      return [makeMatcher(normalizePattern(
        value.includes("/") || value.startsWith("/")
          ? relative : `**/${relative}`,
      ))];
    });
    const mode = options.mode ?? "content";
    const walkOptions: WalkOptions = {
      hidden: options.hidden ?? true, gitignore: options.gitignore ?? true,
      followLinks: options.followLinks ?? false, includeGit: false,
      includeNodeModules: scope?.includes("node_modules") ?? false,
      maxDepth: Infinity, excludes,
    };
    if (scope) walkOptions.scope = select(scope, options.recursive ?? true);
    const result: GrepResult = {
      matches: [], totalMatches: 0, filesWithMatches: 0, filesSearched: 0,
    };
    if (rootInfo.kind === FileType.Dir) {
      root = await attempt(fs.canonical(root)) ?? root;
    }
    const deferred = new Set<WalkEntry>();
    async function* candidates(): AsyncGenerator<WalkEntry, void, unknown> {
      if (single) {
        yield { ...rootInfo, name: basename(root), path: root, relative: root,
          link: false, depth: 0 };
      } else if (rootInfo.kind === FileType.Dir) {
        yield* walk(fs, root, control, walkOptions);
        yield* deferred;
      }
    }
    let skip = options.offset ?? 0;
    let room = limit(options.maxCount);
    for await (const entry of candidates()) {
      if (entry.kind !== FileType.File || !filter(entry.name)) continue;
      await control.pulse();
      const cap = single && !options.multiline ? Infinity : maxWindow;
      const prefix = deferred.has(entry);
      const text = await attempt(fs.read(entry.path, cap, control,
        !single && !prefix));
      if (text === null) {
        deferred.add(entry);
        continue;
      }
      if (text === undefined) {
        if (prefix) {
          result.skippedOversized = (result.skippedOversized ?? 0) + 1;
        }
        continue;
      }
      result.filesSearched++;
      const available = mode === "content"
        ? Math.min(room, limit(options.maxCountPerFile))
        : mode === "filesWithMatches" ? 1
        : single ? Infinity : room;
      const scanner = scan(text, pattern, options, !single,
        mode === "filesWithMatches" ? 0 : skip, available, mode === "content");
      let next = scanner.next();
      for (let steps = 0; !next.done; steps++) {
        if ((steps & 255) === 0) await control.pulse();
        next = scanner.next();
      }
      const scanned = next.value;
      const count = scanned.count;
      if (scanned.binary) (result.binaryMatches ??= []).push(entry.relative);
      if (!count && !scanned.limited) continue;
      result.filesWithMatches++;
      const units = mode === "filesWithMatches" ? 1 : count;
      result.totalMatches += units;
      const selected = Math.max(0, units - skip);
      skip = Math.max(0, skip - units);
      const matches: GrepMatch[] = [];
      if (mode === "content") {
        for (const match of scanned.matches) {
          matches.push({ path: entry.relative, ...match });
        }
        room -= matches.length;
        if (scanned.limited) result.limitReached = true;
      } else if (selected && room > 0) {
        const match: GrepMatch = {
          path: entry.relative, lineNumber: 0, line: "",
        };
        if (mode === "count") {
          match.matchCount = single ? count : Math.min(selected, room);
        }
        matches.push(match);
        room = Math.max(0, room - selected);
        if (!room) result.limitReached = true;
      }
      if (options.onMatches) {
        for (let i = 0; i < matches.length; i += 1024) {
          await control.pulse();
          options.onMatches(matches.slice(i, i + 1024));
        }
      } else {
        for (const match of matches) result.matches.push(match);
      }
      if (room === 0 && (scanned.limited || mode !== "content" ||
          matches.length > 0)) {
        result.limitReached = true;
        break;
      }
    }
    if (onMatch && !options.onMatches) for (const match of result.matches) {
      control.check();
      onMatch(null, match);
    }
    return result;
  });
}
