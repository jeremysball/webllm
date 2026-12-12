export interface Throttled {
  trigger(): void;
  cancel(): void;
}

// Runs `run` at most once per `ms` window, however many triggers arrive.
// The timer functions are passed in so tests can drive the clock.
export function throttled(run: () => void, ms: number,
  schedule: (fn: () => void, ms: number) => number,
  cancel: (id: number) => void): Throttled {
  let pending: number | undefined;
  return {
    trigger(): void {
      if (pending !== undefined) return;
      pending = schedule(() => {
        pending = undefined;
        run();
      }, ms);
    },
    cancel(): void {
      if (pending !== undefined) cancel(pending);
      pending = undefined;
    },
  };
}
