// Wall-clock observations only. Never record prompt, outputs, or device guesses.
export function summarizeTimings(samples) {
  const values = (samples ?? []).filter((ms) => Number.isFinite(ms) && ms >= 0)
    .sort((a, b) => a - b);
  if (!values.length) {
    return {count: 0, medianMs: null, p95Ms: null, minMs: null, maxMs: null, meanMs: null};
  }
  const mid = Math.floor(values.length / 2);
  const medianMs = values.length % 2 ? values[mid] : (values[mid - 1] + values[mid]) / 2;
  const p95Index = Math.min(values.length - 1, Math.ceil(0.95 * values.length) - 1);
  const meanMs = values.reduce((sum, ms) => sum + ms, 0) / values.length;
  return {
    count: values.length, medianMs, p95Ms: values[p95Index],
    minMs: values[0], maxMs: values[values.length - 1], meanMs,
  };
}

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
