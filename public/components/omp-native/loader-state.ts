import * as bindings from "./index.ts";

export function loadNative(): typeof bindings {
  return bindings;
}

export function missingNativeExportMessage(symbol: string): string {
  return `Browser OMP has no registered native adapter for ${symbol}`;
}

// Match the upstream current-addon path: absent capabilities stay absent.
// An exported fake function/class would pass the CLI's availability probes.
export function missingNativeExport(): undefined {
  return undefined;
}

export function missingNativeClass(): undefined {
  return undefined;
}
