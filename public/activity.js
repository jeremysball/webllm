import {modelLens} from './model-lens.js';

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

// A token can arrive after the start timestamp of the pending frame.
export function pulseEnergy(frameTime, pulseTime) {
  return Math.min(1, Math.max(0, 1 - (frameTime - pulseTime) / 480));
}

export function attachActivity(canvas) {
  const g = canvas?.getContext('2d');
  if (!g) return activity();
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  const contrast = matchMedia('(forced-colors: active)');
  const paint = modelLens(g);
  const prompt = document.getElementById('prompt');
  const root = document.documentElement;
  let tilt = 0, target = 0;
  function lean(value) {
    if (reduced.matches || state.phase !== 'idle') return;
    target = Number.isFinite(value) ? Math.min(1, Math.max(-1, value)) : 0;
    schedule();
  }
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
    const moving = !still && Math.abs(target - tilt) > .008;
    const animated = !still && (phase !== 'idle' || moving);
    if (animated && time - last < 50) {
      frame = requestAnimationFrame(draw);
      return;
    }
    last = time;
    const energy = pulseEnergy(time, pulse);
    try {
      tilt = moving ? tilt + (target - tilt)*.28 : target;
      paint({
        phase, tilt: still ? 0 : tilt, paper: root.dataset.lwSurface === 'paper',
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
      target = 0;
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
      canvas.setAttribute('aria-label', 'Model activity: ' + labels[phase]);
    }
    schedule();
  });
  new ResizeObserver(([entry]) => {
    const {width,height} = entry.contentRect;
    if (!width || !height) return;
    const scale = Math.min(2, devicePixelRatio || 1, 1280/width);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    schedule();
  }).observe(canvas);
  new MutationObserver(schedule).observe(root, {attributeFilter:['data-lw-surface']});
  canvas.addEventListener('pointermove', event =>
    lean(event.offsetX / canvas.clientWidth * 2 - 1));
  canvas.addEventListener('pointerleave', () => lean(0));
  prompt?.addEventListener('focus', () => lean(.37));
  prompt?.addEventListener('blur', () => lean(0));
  prompt?.addEventListener('input', () => lean(Math.sin(prompt.value.length*.42)*.53));
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', schedule);
  contrast.addEventListener('change', schedule);
  state.reset();
  return state;
}
