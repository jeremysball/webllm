import {html, render} from 'lit';
import {material} from './reply-material.js';
import {newTrack, record, activeRange} from './reply-track.js';

const key = 'tabrun-reply-ink-v1';
const modes = material
  ? ['Edge', 'Cut', 'Vivid', 'Glow', 'Bloom', 'Core', 'Sweep', 'Off']
  : ['Edge', 'Cut', 'Vivid', 'Off'];
const pigments = ['Laser', 'Tide', 'Solar', 'Arc'];
const lenses = ['plate', 'slit', 'loupe', 'off'];
const colors = {
  Laser: ['#ff259c','#ab0057'], Tide: ['#00ebd4','#006d68'],
  Solar: ['#ffb326','#a14200'], Arc: ['#8892ff','#3a43b5'],
};

function preferences() {
  let saved;
  try { saved = JSON.parse(localStorage.getItem(key)); } catch {}
  return {
    mode: modes.includes(saved?.mode) ? saved.mode : 'Edge',
    pigment: pigments.includes(saved?.pigment) ? saved.pigment : 'Tide',
    lens: lenses.includes(saved?.lens) ? saved.lens : 'plate',
    trace: saved?.trace !== false,
  };
}

function sampleTrack() {
  const sample = newTrack();
  let now = 0;
  for (const part of 'The first run saves the weights. The next run reads them from disk.'.match(/\S+\s*/g)) {
    record(sample, sample.text + part, now);
    now += 95 + part.length * 27 + (part.includes('.') ? 410 : 0);
  }
  return sample;
}

export function bindReplyInk(output) {
  const toggle = document.querySelector('#ink-toggle');
  const panel = document.querySelector('#ink-panel');
  const live = document.querySelector('#ink-live');
  const quiet = matchMedia('(prefers-reduced-motion: reduce)');
  const contrast = matchMedia('(forced-colors: active), (prefers-contrast: more)');
  const paper = () => document.documentElement.dataset.lwSurface === 'paper';
  const prefs = preferences();
  const sample = sampleTrack();
  let latest = newTrack(), source = sample, time = 0;
  let animation = 0, streamFrame = 0, busy = false, start = 0;
  let preview, slider, clock, play;
  let previousPaint = -Infinity, previousTrace = -Infinity, inspected = null;
  toggle.hidden = false;

  function accent(pigment) {
    const palette = material?.palettes[pigment.toLowerCase()];
    return palette ? palette[paper() ? 2 : 1][1] : colors[pigment][paper() ? 1 : 0];
  }

  function styleSpan(span, age) {
    const hue = accent(prefs.pigment);
    if (prefs.mode === 'Edge') {
      span.style.textDecoration = 'underline 2px ' + hue;
      span.style.textUnderlineOffset = '.18em';
    } else if (prefs.mode === 'Cut') {
      span.style.background = hue;
      span.style.color = paper() ? '#fff' : '#000';
    } else if (material) {
      material.paintInk(span, age, {
        palette:prefs.pigment.toLowerCase(), mode:prefs.mode.toLowerCase(),
      }, {surface:paper() ? 'paper' : 'layered'});
    } else {
      span.style.color = hue;
    }
  }

  // Only the last 590 ms need styled nodes. Reuse the settled text node
  // so a large response doesn't become a tree of thousands of spans.
  function paint(node, track, t, replay) {
    const {first, end} = activeRange(track.events, t);
    const plain = prefs.mode === 'Off' || contrast.matches ||
      (quiet.matches && !replay);
    const last = track.events[end - 1]?.end ?? 0;
    let offset = plain ? last : track.events[first - 1]?.end ?? 0;
    let from = replay ? Math.max(0, last - 280) : 0;
    if (from && /[\uDC00-\uDFFF]/.test(track.text[from])) from++;
    const base = (from ? '…' : '') + track.text.slice(from, offset);
    if (node.firstChild?.nodeType !== Node.TEXT_NODE) {
      node.replaceChildren(document.createTextNode(''));
    }
    if (node.firstChild.data !== base) node.firstChild.data = base;
    if (plain) {
      while (node.lastChild !== node.firstChild) node.lastChild.remove();
      return false;
    }
    let cursor = node.firstChild;
    for (let i=first; i<end; i++) {
      const event = track.events[i];
      const span = cursor.nextSibling ?? document.createElement('span');
      const piece = track.text.slice(Math.max(from, offset), event.end);
      if (span.textContent !== piece) span.textContent = piece;
      if (span.dataset.effect !== prefs.mode) {
        span.removeAttribute('style');
        span.dataset.effect = prefs.mode;
      }
      styleSpan(span, t - event.at);
      if (!span.parentNode) node.append(span);
      cursor = span;
      offset = event.end;
    }
    while (cursor.nextSibling) cursor.nextSibling.remove();
    return first !== end;
  }

  function configure(trace, track, t, duration) {
    Object.assign(trace, {
      duration, time:t, lens:prefs.lens, paper:paper(),
      palette:prefs.pigment.toLowerCase(),
      effect:['Edge','Cut'].includes(prefs.mode) ? 'vivid' : prefs.mode.toLowerCase(),
    });
    if (trace.lastIndex !== track.events || trace.version !== track.text.length) {
      trace.events = track.events.slice();
      trace.lastIndex = track.events;
      trace.version = track.text.length;
    }
  }

  function drawPreview() {
    paint(preview, source, time, true);
    preview.scrollTop = preview.scrollHeight;
    clock.textContent = (time/1000).toFixed(2)+' / '+(source.duration/1000).toFixed(2)+' s';
    if (slider.localName === 'lw-ink-trace') configure(slider,source,time,source.duration);
    else {
      slider.max = source.duration;
      slider.value = time;
      slider.setAttribute('aria-valuetext',clock.textContent);
    }
    play.textContent = animation ? 'Pause' : time >= source.duration ? 'Replay' : 'Play';
  }

  function pause() {
    cancelAnimationFrame(animation);
    animation = 0;
    if (play) play.textContent = time >= source.duration ? 'Replay' : 'Play';
  }
  function tick(now) {
    time = Math.max(0,Math.min(now-start,source.duration));
    animation = time < source.duration ? requestAnimationFrame(tick) : 0;
    drawPreview();
  }
  function playback() {
    if (animation) return pause();
    if (time >= source.duration) time = 0;
    start = performance.now()-time;
    animation = requestAnimationFrame(tick);
    drawPreview();
  }
  function seek(value) {
    pause();
    time = value;
    drawPreview();
  }
  function choose(change) {
    Object.assign(prefs,change);
    try { localStorage.setItem(key, JSON.stringify(prefs)); } catch {}
    if (time >= source.duration) time = source.events.at(-1).at + 70;
    showOptions();
    paintLive();
  }
  function showOptions() {
    const withGlass = material && prefs.trace && prefs.mode !== 'Off';
    render(html`
      <div class="ink-toolbar">
        <small>${source === sample ? 'Sample reply' : 'Latest reply'}</small>
        <small class="ink-time"></small>
        <button type="button" @click=${playback}>Play</button>
      </div>
      <div class="ink-preview reading-prose"></div>
      ${withGlass ? html`<lw-ink-trace @lw-seek=${e=>seek(e.detail.time)}></lw-ink-trace>`
        : html`<input class="ink-range" type="range" aria-label="Scrub reply" min="0"
            @input=${e=>seek(e.target.valueAsNumber)}>`}
      <div class="ink-options">
        <span>Effect</span>
        <div class="ink-modes" role="group" aria-label="Ink effect">
          ${modes.map(mode=>html`<button type="button" aria-pressed=${prefs.mode===mode}
            @click=${()=>choose({mode})}>${mode}</button>`)}
        </div>
      </div>
      ${prefs.mode === 'Off' ? '' : html`
        <div class="ink-options">
          <span>Color</span>
          <div role="group" aria-label="Ink color">
            ${pigments.map(pigment=>html`<button type="button" aria-pressed=${prefs.pigment===pigment}
              @click=${()=>choose({pigment})}><i style=${'background:'+accent(pigment)}></i>${pigment}</button>`)}
          </div>
        </div>
        ${withGlass ? html`<div class="ink-options">
          <span>Glass</span>
          <lw-lens-picker .lens=${prefs.lens}
            @lw-lens=${e=>choose({lens:e.detail.lens})}></lw-lens-picker>
        </div>` : ''}
      `}
      <div class="ink-foot">
        ${material && prefs.mode !== 'Off' ? html`<label>
          <input type="checkbox" .checked=${prefs.trace}
            @change=${e=>choose({trace:e.target.checked})}>Show reply trace</label>` : ''}
        <span class="hint">${source===sample ? 'Sample only · No model needed' : 'Latest turn · This tab only'}</span>
        <button type="button" class="quiet" @click=${close}>Done</button>
      </div>`,panel);
    preview = panel.querySelector('.ink-preview');
    slider = panel.querySelector('lw-ink-trace, .ink-range');
    clock = panel.querySelector('.ink-time');
    play = panel.querySelector('.ink-toolbar button');
    drawPreview();
  }
  function close() {
    pause();
    if (source === latest && inspected !== null) inspected = time;
    if (panel.contains(document.activeElement)) toggle.focus();
    panel.hidden = true;
    toggle.setAttribute('aria-expanded','false');
    paintLive();
  }
  function open() {
    source = latest.text ? latest : sample;
    time = inspected ?? source.events[Math.floor(source.events.length * .55)].at + 55;
    panel.hidden = false;
    const fromTrace = document.activeElement === inspect;
    live.hidden = true;
    toggle.setAttribute('aria-expanded','true');
    showOptions();
    if (toggle.getBoundingClientRect().top < 0) toggle.scrollIntoView({block:'start'});
    if (fromTrace) play.focus({preventScroll:true});
    if (source === sample && !quiet.matches) playback();
  }
  toggle.onclick = ()=>panel.hidden ? open() : close();
  panel.onkeydown = e=>{if(e.key==='Escape')close()};
  const inspect = document.createElement('button');
  inspect.type = 'button';
  inspect.className = 'quiet';
  inspect.textContent = 'Inspect reply';
  inspect.onclick = open;
  const trace = document.createElement('lw-ink-trace');
  const caption = document.createElement('span');
  caption.className = 'ink-caption';
  const bar = document.createElement('div');
  bar.className = 'ink-toolbar';
  bar.append(caption,inspect);
  const excerpt = document.createElement('div');
  excerpt.className = 'ink-excerpt reading-prose';
  excerpt.hidden = true;
  live.append(trace,bar,excerpt);
  trace.addEventListener('lw-seek',e=>{
    if (busy || !latest.text) return;
    inspected = e.detail.time;
    excerpt.hidden = false;
    paint(excerpt, latest, inspected, true);
    excerpt.scrollTop = excerpt.scrollHeight;
    caption.textContent = (inspected / 1000).toFixed(2)+' / '+
      (latest.duration / 1000).toFixed(2)+' s';
  });

  function paintLive() {
    live.hidden = toggle.hidden || !material || !panel.hidden || !latest.text || !prefs.trace ||
      prefs.mode === 'Off' || (busy && quiet.matches);
    if (live.hidden) return;
    trace.inert = busy;
    inspect.hidden = busy;
    const last = latest.events.at(-1).at;
    const windowEnd = busy ? Math.max(1600, Math.ceil((last+350)/1000)*1000) : latest.duration;
    configure(trace, latest, inspected ?? last, windowEnd);
    if (inspected !== null) {
      caption.textContent = (inspected/1000).toFixed(2)+' / '+(windowEnd/1000).toFixed(2)+' s';
      paint(excerpt,latest,inspected,true);
      excerpt.scrollTop = excerpt.scrollHeight;
      return;
    }
    caption.textContent = (busy ? 'Receiving' : 'Latest reply')+' · '+(last/1000).toFixed(1)+' s';
  }

  function animate(now) {
    streamFrame = 0;
    if (!busy || !latest.text) return;
    if (now - previousPaint < 32) {streamFrame = requestAnimationFrame(animate);return}
    previousPaint = now;
    if (paint(output, latest, Math.max(now,performance.now())-latest.origin, false)) streamFrame = requestAnimationFrame(animate);
  }
  document.addEventListener('visibilitychange',()=>{if(document.hidden)pause()});
  new MutationObserver(()=>{
    if (!panel.hidden) showOptions();
    paintLive();
  }).observe(document.documentElement,{attributes:true,attributeFilter:['data-lw-surface']});
  function reset() {
    busy = false;
    cancelAnimationFrame(streamFrame);
    latest = newTrack();
    source = sample;
    previousTrace = -Infinity;
    inspected = null;
    excerpt.hidden = true;
    excerpt.replaceChildren();
    close();
    render(null,panel);
    preview = slider = play = clock = null;
    trace.events = [];
    trace.lastIndex = null;
  }
  return {
    reset,
    begin(){reset();busy=true;toggle.disabled=true;},
    get text() {return latest.text;},
    push(text) {
      const now = performance.now();
      record(latest,text,now);
      if (!text) { output.textContent=''; return; }
      cancelAnimationFrame(streamFrame);
      // Keep the app's synchronous snapshot exact even on a background tab.
      if (paint(output,latest,now-latest.origin,false)) streamFrame = requestAnimationFrame(animate);
      if (now - previousTrace >= 80) {
        previousTrace = now;
        paintLive();
      }
    },
    finish(){
      cancelAnimationFrame(streamFrame);
      busy=false;
      toggle.disabled=false;
      paintLive();
    },
    terminal(show){
      if(show)close();
      toggle.hidden=show;
      if(show)live.hidden=true;else paintLive();
    },
  };
}
