/** Localize the build instant or let the caller keep its UTC fallback. */
export function localBuildTime(iso: string): string | undefined {
  const built = new Date(iso);
  if (!Number.isFinite(built.getTime())) return undefined;
  try {
    return new Intl.DateTimeFormat(undefined, {
      year: 'numeric', month: 'short', day: 'numeric',
      hour: 'numeric', minute: '2-digit', second: '2-digit',
      timeZoneName: 'short',
    }).format(built);
  } catch {
    return undefined;
  }
}
