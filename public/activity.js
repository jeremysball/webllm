import {createActivityGlass} from './activity-glass.mjs';

// Keep only counters. Some backends send cumulative counts, others deltas.
export function activity(changed = () => {}) {
  let previous = 0;
  let length = 0;
  let open = false;
  const state = {
    phase: 'idle', pulses: 0, fraction: null,
    begin() {
      open = true;
      previous = length = state.pulses = 0;
      state.fraction = null;
      state.phase = 'loading';
      changed(state);
    },
    transfer({loaded, total}) {
      if (!open || state.phase !== 'loading') return;
      state.fraction = total > 0 && Number.isFinite(loaded)
        ? Math.max(0, Math.min(1, loaded / total)) : null;
      changed(state);
    },
    process() {
      if (!open || state.phase !== 'loading') return;
      state.phase = 'processing';
      state.fraction = null;
      changed(state);
    },
    update(data) {
      if (!open) return;
      const count = Number.isFinite(data.tokens) ? data.tokens : 0;
      const text = data.text?.length ?? length;
      const newText = text > length || Boolean(data.reasoningDelta);
      length = text;
      const delta = Math.max(0, count - previous);
      previous = Math.max(previous, count);
      if (delta || newText) {
        state.phase = 'generating';
        state.pulses += delta || 1;
        state.fraction = null;
        changed(state);
      } else if (data.prompt || data.phase) state.process();
    },
    end(success) {
      open = false;
      state.phase = success ? 'complete' : 'idle';
      state.fraction = null;
      changed(state);
    },
    reset() { state.end(false); },
  };
  return state;
}

export function attachActivity(canvas) {
  const g = canvas?.getContext('2d');
  if (!g) return activity();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const contrast = matchMedia('(forced-colors: active)');
  const paint = createActivityGlass();
  const labels = {
    idle: 'Idle', loading: 'Loading', processing: 'Processing',
    generating: 'Generating', complete: 'Complete',
  };
  let frame = 0, delay, last = -Infinity, pulse = 0, seen = 0;
  let rest = 0, broken = false;
  function draw(time) {
    frame = 0;
    if (broken || document.hidden || contrast.matches) return;
    const still = reduced.matches;
    const phase = state.phase;
    const animated = !still && phase !== 'idle';
    if (animated && time - last < 50) {
      frame = requestAnimationFrame(draw);
      return;
    }
    last = time;
    const energy = Math.max(0, 1 - (time - pulse) / 480);
    try {
      g.clearRect(0, 0, 96, 96);
      paint(g, {
        x: 48, y: 48, radius: 42, phase,
        time: still ? 0 : phase === 'generating' ? rest : time / 1000,
        progress: state.fraction, energy: still ? 0 : energy,
      });
    } catch {
      // A graphics failure must never interrupt inference or hide status.
      broken = true;
      canvas.hidden = true;
      return;
    }
    if (animated && (phase !== 'generating' || energy > 0)) schedule();
  }
  function schedule() {
    if (!frame && !document.hidden && !broken && !contrast.matches)
      frame = requestAnimationFrame(draw);
  }
  const state = activity(({phase, pulses}) => {
    if (phase === 'loading' || phase === 'idle') {
      clearTimeout(delay);
      rest = seen = 0;
    }
    if (phase === 'complete') {
      pulse = performance.now();
      delay = setTimeout(() => state.reset(), 600);
    }
    if (pulses > seen && phase === 'generating') {
      rest += Math.min(5, pulses - seen) * 0.19;
      seen = pulses;
      pulse = performance.now();
    }
    if (canvas.dataset.phase !== phase) {
      canvas.dataset.phase = phase;
      canvas.title = labels[phase];
      canvas.setAttribute('aria-label', 'Model activity: ' + labels[phase]);
    }
    schedule();
  });
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', schedule);
  contrast.addEventListener('change', schedule);
  state.reset();
  return state;
}
