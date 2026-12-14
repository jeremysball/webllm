import {arrivalTrace,createStandingWave,paintCurrent,paintTrace,spectrum} from './standing-wave.mjs';
import {bindGlass,previewFrame} from './glass-settings.js';
import {MOTION} from './overdrive.mjs';
import {modelLens} from './model-lens.js';
import {bindOrbFullscreen} from './orb-fullscreen.js';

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
  const fullscreen = bindOrbFullscreen(canvas, schedule);
  const fullCanvas = fullscreen.dialog.querySelector('canvas');
  const fullContext = fullCanvas.getContext('2d');
  const fullPaint = fullContext && modelLens(fullContext);
  new ResizeObserver(schedule).observe(fullCanvas);
  function watchDpr() {
    matchMedia(`(resolution: ${devicePixelRatio}dppx)`).addEventListener('change', () => {
      watchDpr();
      sizeInline();
      schedule();
    }, {once: true});
  }
  watchDpr();
  const wave = createStandingWave();
  const arrivals = arrivalTrace();
  const trace = document.querySelector('#arrival-trace')?.getContext('2d');
  let bins, lastTrace;
  const press = document.querySelector('lw-press');
  const edge = press?.shadowRoot?.querySelector('.current');
  const current = edge?.getContext('2d');
  let seal, signature;
  function paintSeal(options) {
    const {width:w,height:h}=canvas;
    const key=[w,h,options.finish,options.bloom,options.intensity,
      options.paper,options.drive].join();
    if(options.phase!=='generating'||options.drive||options.still){
      paint(options);
      return;
    }
    if(key!==signature){
      seal??=document.createElement('canvas');
      seal.width=w;
      seal.height=h;
      paint({...options,phase:'idle',time:0,energy:0,ages:[],tilt:0});
      seal.getContext('2d').drawImage(canvas,0,0);
      signature=key;
    }
    g.clearRect(0,0,w,h);
    g.drawImage(seal,0,0);
    g.save();
    g.globalCompositeOperation='lighter';
    const pair=spectrum(options.finish);
    for(const age of options.ages){
      if(age>.46)continue;
      const d=age/.46;
      g.strokeStyle=pair[1];
      g.globalAlpha=(1-d)**2*.72;
      g.lineWidth=w*.023;
      g.beginPath();
      g.arc(w/2,h/2,w*(.09+.32*Math.sqrt(d)),0,Math.PI*2);
      g.stroke();
    }
    g.restore();
  }
  let applied, draftAt = -Infinity;
  if (current) {
    press.setAttribute('flow','');
    new MutationObserver(schedule).observe(press, {
      attributeFilter:['data-facet'],
    });
    new ResizeObserver(([entry])=>{
      const {width,height} = entry.contentRect;
      if (!width || !height) return;
      const scale = Math.min(2,devicePixelRatio || 1,1280/width);
      edge.width = Math.round(width*scale);
      edge.height = Math.round(height*scale);
      schedule();
    }).observe(edge);
  }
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
  const observed = new Set();
  const pulsesAt = [];
  const settings = bindGlass(picker,schedule);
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
    const expanded = fullscreen.dialog.open;
    if ((!visible && !expanded) || broken || document.hidden || (contrast.matches && !expanded)) return;
    const motion = reduced.matches ? 0 : settings.motion/100;
    const still = !motion;
    const sample = preview===null ? null : previewFrame(Math.max(0,time-preview));
    const phase = sample?.phase ?? state.phase;
    if (sample && phase==='generating') signal();
    const moving = !still && Math.abs(target - tilt) > .008;
    const racing = !still && (settings.drive & MOTION)!==0;
    const inkAge = Math.max(0,time-draftAt)/1000;
    const writing = phase==='idle' && inkAge<.52;
    const animated = !still && (racing || phase !== 'idle' || moving || writing);
    if (applied!==settings.finish) {
      applied = settings.finish;
      const [cool,hot]=spectrum(applied);
      root.style.setProperty('--lw-cool',cool);
      root.style.setProperty('--lw-hot',hot);
    }
    if (press && press.hasAttribute('still')!==still)
      press.toggleAttribute('still',still);
    if (racing) spin += Math.min(80,Math.max(0,time-last))*.001*motion;
    last = time;
    const energy = sample?.energy ?? (phase==='idle'
      ? Math.max(0,1-inkAge/.52) : pulseEnergy(time,pulse));
    const ages = sample?.ages ?? pulsesAt.map(at=>Math.max(0,time-at)/1000);
    const clock = sample?.time ?? (phase==='generating' ? rest : time/1000);
    try {
      tilt = moving ? tilt + (target - tilt)*.28 : target;
      const options={
        still,
        drive:settings.drive, spin:racing?spin:0,
        phase, tilt: motion*tilt, paper: root.dataset.lwSurface === 'paper',
        time: clock*motion, ages: still ? [] : ages,
        finish:settings.finish, bloom:settings.bloom/100,
        intensity:settings.intensity/100,
        progress: state.fraction, energy: still ? 0 : energy,
      };
      if (expanded && fullPaint) {
        const {clientWidth, clientHeight} = fullCanvas;
        const dpr = devicePixelRatio || 1;
        const w = Math.round(clientWidth * dpr);
        const h = Math.round(clientHeight * dpr);
        if (fullCanvas.width !== w) fullCanvas.width = w;
        if (fullCanvas.height !== h) fullCanvas.height = h;
        const start = fullscreen.origin();
        const elapsed = Math.max(0, time - start.time);
        const amount = still || contrast.matches ? 1 : 1 - (1 - Math.min(1, elapsed / 360)) ** 3;
        const radius = Math.min(w,h) * .29;
        if (radius > 0) {
          fullPaint({...options, paper:false, stage:{
            x: start.x * dpr * (1 - amount) + w / 2 * amount,
            y: start.y * dpr * (1 - amount) + h / 2 * amount,
            radius: start.radius * dpr * (1 - amount) + radius * amount,
          }});
        }
        if (amount < 1) schedule();
      } else if (observed.has(canvas)) {
        if (g.canvas.width>1.45*g.canvas.height) wave(g,options);
        else paintSeal(options);
      }
      if (trace && bins && lastTrace!==bins && (phase!=='generating'||!still)) {
        paintTrace(trace,bins,options.finish,options.paper);
        lastTrace=bins;
      }
      if (current && !expanded) {
        if (edge.dataset.phase!==phase) edge.dataset.phase=phase;
        paintCurrent(current,{...options,
          ember:press.dataset.facet==='ember',
          time:phase==='processing'?time*motion/1000:0,
          ages:writing&&!still?[inkAge*1.57]:options.ages});
      }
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
    else if (animated && (racing || sample || phase!=='generating' || energy>0 || echo || ages.some(a=>a<.82)))
      schedule();
  }
  function schedule() {
    if ((fullscreen.dialog.open || (visible && !contrast.matches)) &&
        !frame && !document.hidden && !broken)
      frame = requestAnimationFrame(draw);
  }
  const state = activity(({phase, pulses}) => {
    if (phase==='idle') press?.reset();
    if (phase==='loading' && bins) {
      arrivals.clear();
      bins=undefined;
      trace?.clearRect(0,0,trace.canvas.width,trace.canvas.height);
    }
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
      bins = arrivals.sample(performance.now());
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
  const observer = new IntersectionObserver(entries=>{
    for (const entry of entries) {
      if (entry.isIntersecting) observed.add(entry.target);
      else observed.delete(entry.target);
    }
    visible = observed.size>0;
    if (visible) schedule();
    else if (preview!==null) stopPreview();
  });
  observer.observe(canvas);
  if (edge) observer.observe(edge);
  function sizeInline() {
    const {clientWidth: width, clientHeight: height} = canvas;
    if (!width || !height) return;
    const scale = Math.min(2, devicePixelRatio || 1, 1280/width);
    canvas.width = Math.round(width * scale);
    canvas.height = Math.round(height * scale);
    schedule();
  }
  new ResizeObserver(sizeInline).observe(canvas);
  new MutationObserver(schedule).observe(root, {attributeFilter:['data-lw-surface']});
  canvas.addEventListener('pointermove', event =>
    lean(event.offsetX / canvas.clientWidth * 2 - 1));
  canvas.addEventListener('pointerleave', () => lean(0));
  prompt?.addEventListener('focus', () => lean(.37));
  prompt?.addEventListener('blur', () => lean(0));
  prompt?.addEventListener('input', () => {
    draftAt = performance.now();
    lean(Math.sin(prompt.value.length*.42)*.53);
  });
  document.addEventListener('visibilitychange', schedule);
  reduced.addEventListener('change', schedule);
  contrast.addEventListener('change', schedule);
  state.printTrace = target => {
    if (!bins || broken || reduced.matches || contrast.matches) return false;
    try {
      const context = target.getContext('2d');
      if (!context) return false;
      paintTrace(context, bins, settings.finish, root.dataset.lwSurface === 'paper');
      return true;
    } catch {
      return false;
    }
  };
  state.reset();
  return state;
}
