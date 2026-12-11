// Wall-clock observations only. Never record prompt, outputs, or device guesses.
export function createDecodeTimings(windowSize = 16, warmup = 3) {
  const timings = [];
  function report() {
    if (!timings.length) return;
    const sorted = timings.slice().sort((a,b)=>a-b);
    const i = Math.floor(sorted.length / 2);
    const median = sorted.length % 2 ? sorted[i] : (sorted[i-1] + sorted[i]) / 2;
    return { medianMs: median, samples: sorted.length };
  }
  return {
    report,
    add(ms) {
      if (!Number.isFinite(ms) || ms <= 0) return;
      if (warmup > 0) { warmup--; return; }
      timings.push(ms);
      if (timings.length > windowSize) timings.shift();
      return report();
    },
  };
}
