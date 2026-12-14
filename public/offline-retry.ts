// Silent background recovery policy for offline setup (brief §7).
// After the first failure shows one stable notice, automatic retries
// must not touch the DOM at all; they are bounded so a permanently
// missing runtime does not retry (or disturb the page) forever.
// Manual retry via the stable Retry link remains available always.
export const MAX_SILENT_RETRIES = 3;

const delays = [60_000, 180_000, 300_000];

export function silentRetryDelayMs(attempt: number): number | null {
  return attempt >= 0 && attempt < delays.length
    ? delays[attempt] ?? null : null;
}
