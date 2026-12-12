import pin from "../../../scripts/omp-compat/upstream.json" with {
  type: "json",
};

export {
  Ellipsis, KeyEventType, setHangulCompatJamoWidthOverride, visibleWidth,
  sliceWithWidth, truncateToWidth, wrapTextWithAnsi, extractSegments,
  normalizePtyDimensions, parseKey, matchesKey, matchesLegacySequence,
  matchesKittySequence, parseKittySequence, diffWords, diffLines,
  diffLineRuns, diffLineRunsWithin, structuredPatchHunks, renderMermaidAscii,
  type ParsedKittyResult, type ExtractSegmentsResult, type DiffRun,
  type DiffChange, type PatchHunk, type MermaidRenderOptions,
} from "./terminal.ts";
export * from "./clipboard.ts";
export * from "./desktop.ts";
export * from "./edit.ts";
export * from "./credentials.ts";
export * from "./path.ts";
export * from "./sqlite-locks.ts";
export * from "./highlight.ts";
export {
  FileType, GrepOutputMode, glob, grep, hasMatch, search,
  type ContextLine, type GlobMatch, type GlobOptions, type GlobResult,
  type GrepMatch, type GrepOptions, type GrepResult, type Match,
  type SearchOptions, type SearchResult,
} from "./search.ts";
export * from "./workspace.ts";
export * from "./shell.ts";
export * from "./tokens.ts";
export * from "./vcs.ts";
export * from "./process.ts";

/** Upstream API release targeted by these browser bindings. */
export function __piNativesBuildVersion(): string {
  return pin.version;
}

/** Match upstream's classifier for the backend-unavailable error prefix. */
export function isoIsUnavailableError(message: string): boolean {
  return message.startsWith("ISO_UNAVAILABLE:") ||
    message.includes(" ISO_UNAVAILABLE:");
}

function windowsConsole(): never {
  throw new Error("Native Windows console is not available in browser OMP");
}

export const enableConsoleVtInput = windowsConsole;
export const restoreConsoleInputMode = windowsConsole;
export const startConsoleInputReader = windowsConsole;
export const isolateThreadStartsFromConsole = windowsConsole;
