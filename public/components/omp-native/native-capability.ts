export class BrowserNativeUnavailableError extends Error {
  readonly code = "ERR_BROWSER_NATIVE_UNAVAILABLE";

  constructor(feature: string, action = "Use Linux mode.") {
    super(`${feature} is unavailable in browser OMP. ${action}`);
    this.name = "BrowserNativeUnavailableError";
  }
}

export function unavailableNativeCapability(feature: string, action?: string): never {
  throw new BrowserNativeUnavailableError(feature, action);
}

/** Keep optional exports absent; require them only at the affected operation. */
export function requireNativeCapability<T>(binding: T, feature: string, action?: string): T {
  if (typeof binding !== "function") unavailableNativeCapability(feature, action);
  return binding;
}
