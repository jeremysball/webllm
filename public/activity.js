import {bindGlass,previewFrame} from './glass-settings.js';
import {MOTION} from './overdrive.mjs';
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
  const picker = document.querySelector('lw-model-glass');
  const g = canvas?.getContext('2d');
  if (!g) {
    if (picker) picker.hidden = true;
    return activity();
  }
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
  let spin = 0;
  let visible = true, preview = null, stopTimer;
  const pulsesAt = [];
  const settings = bindGlass(picker,schedule);
  const press = document.querySelector('lw-press');
  function signal() {
    press?.toggleAttribute('still', !settings.motion);
    press?.first();
  }
  function stopPreview() {
    clearTimeout(stopTimer);
    preview = null;
    press?.reset();
    if (picker) picker.preview = false;
    schedule();
  }
  picker?.addEventListener('lw-glass-preview',()=>{
    if (state.phase!=='idle') return;
    if (preview!==null) return stopPreview();
    preview = performance.now();
    picker.preview = true;
    press?.begin();
    stopTimer = setTimeout(stopPreview,4100);
    schedule();
  });
  function draw(time) {
    frame = 0;
    if (!visible || broken || document.hidden || contrast.matches) return;
    const motion = reduced.matches ? 0 : settings.motion/100;
    const still = !motion;
    const sample = preview===null ? null : previewFrame(Math.max(0,time-preview));
    const phase = sample?.phase ?? state.phase;
    if (sample && phase==='generating') signal();
    const moving = !still && Math.abs(target - tilt) > .008;
    const racing = !still && (settings.drive & MOTION)!==0;
    const animated = !still && (racing || phase !== 'idle' || moving);
    if (animated && time - last < (racing ? 31 : 50)) {
      frame = requestAnimationFrame(draw);
      return;
    }
    if (racing) spin += Math.min(80,Math.max(0,time-last))*.001*motion;
    last = time;
    const energy = sample?.energy ?? pulseEnergy(time, pulse);
    const ages = sample?.ages ?? pulsesAt.map(at=>Math.max(0,time-at)/1000);
    const clock = sample?.time ?? (phase==='generating' ? rest : time/1000);
    try {
      tilt = moving ? tilt + (target - tilt)*.28 : target;
      paint({
        drive:settings.drive, spin:racing?spin:0,
        phase, tilt: motion*tilt, paper: root.dataset.lwSurface === 'paper',
        time: clock*motion, ages: still ? [] : ages,
        finish:settings.finish, bloom:settings.bloom/100,
        intensity:settings.intensity/100,
        progress: state.fraction, energy: still ? 0 : energy,
      });
    } catch {
      // A graphics failure must never interrupt inference or hide status.
      broken = true;
      canvas.hidden = true;
      if (picker) picker.hidden = true;
      return;
    }
    const echo = settings.finish==='echo' && ages.some(age=>age<1);
    if (preview!==null && still) {
      clearTimeout(stopTimer);
      const ms = performance.now()-preview;
      if (ms>=4100) return stopPreview();
      const next = ms<1100 ? 1100 : ms<3500 ? 3500 : 4100;
      stopTimer = setTimeout(schedule,next-ms+20);
    } else if (preview!==null && time-preview>=4100) stopPreview();
    else if (animated && (racing || sample || phase!=='generating' || energy>0 || echo))
      schedule();
  }
  function schedule() {
    if (visible && !frame && !document.hidden && !broken && !contrast.matches)
      frame = requestAnimationFrame(draw);
  }
  const state = activity(({phase, pulses}) => {
    if (phase==='idle') press?.reset();
    if (phase==='generating' && seen===0) signal();
    if (picker) picker.busy = phase!=='idle';
    if (phase === 'loading' || phase === 'idle') {
      if (preview!==null) stopPreview();
      pulsesAt.length=0;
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
      pulsesAt.push(pulse);
      if (pulsesAt.length>8) pulsesAt.shift();
    }
    if (canvas.dataset.phase !== phase) {
      canvas.dataset.phase = phase;
      canvas.setAttribute('aria-label', 'Model activity: ' + labels[phase]);
    }
    schedule();
  });
  new IntersectionObserver(([entry])=>{
    visible = entry.isIntersecting;
    if (visible) schedule();
    else if (preview!==null) stopPreview();
  }).observe(canvas);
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
