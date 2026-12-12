import { unavailableNativeCapability } from "./native-capability";

function unavailable(operation: string): never {
  return unavailableNativeCapability(operation, "Run OMP on a compatible desktop host with desktop-control permission.");
}

export function createDesktopSession(): never {
  return unavailable("Desktop control");
}

export function desktopEscapeStops(): never {
  return unavailable("Physical Escape monitoring");
}

export function forgetDesktopEscapeStops(): never {
  return unavailable("Physical Escape monitoring");
}

export function closeDesktopEventTaps(): never {
  return unavailable("Desktop event taps");
}

export function desktopWindowRoster(): never {
  return unavailable("Desktop window enumeration");
}
