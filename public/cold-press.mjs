// The host owns form submission, focus order and cancellation. No synthetic clicks.
const arrow = 'M-10 10L9 -9 M-7 -9H9V7'
const bands = Array.from({length:10},(_,i)=>
  '<path d="'+arrow+'" stroke-width="'+(43-i*4)+
  '" opacity="'+(.26+i*.072)+'"/>').join('')
const template = document.createElement('template')
template.innerHTML = `
<style>
:host {
  --ink:var(--press-ink,#fff6e7);
  --base:var(--press-base,#030405);
  --fire:var(--press-fire,#ff075c);
  --press-fire:#dedede;

  display:grid; position:relative; isolation:isolate;
  grid-template-columns:minmax(0,1fr) 60px;
  grid-template-rows:auto auto; min-width:0;
  color:var(--ink);
}
:host([hidden]){display:none}
.rim,.flash,.key {pointer-events:none;grid-area:1/1/2/3}
.rim {
  background:linear-gradient(110deg,#ffffff08,transparent 60%),var(--base);
  box-shadow:inset 0 1px #9996,inset 0 -1px #8884;
}
:host(:focus-within) .rim{box-shadow:inset 0 1px #aaa,inset 0 -1px #777}
:host([data-facet=ember]){--press-fire:#ffab42}
::slotted(textarea) {
  grid-area:1/1;position:relative;align-self:center;
  width:100%!important;min-width:0;box-sizing:border-box;
  font:inherit;line-height:1.45!important;color:inherit;
  min-height:60px!important;max-height:36dvh;
  padding:16px 0 16px 21px!important; border:0;outline:0;
  background:transparent;resize:none!important;
  scrollbar-width:thin;scrollbar-color:currentColor transparent;
}
::slotted([slot=details]){grid-area:2/1/3/3;min-width:0}
::slotted(button) {
  grid-area:1/2;position:relative;align-self:end;
  display:grid!important;place-items:center;
  margin:4px!important;padding:0!important;min-width:0!important;
  width:52px!important;height:52px!important;
  background:transparent!important;border:0!important;border-radius:0;
  color:transparent!important;font-size:0!important;box-shadow:none!important;
  cursor:pointer;
}
::slotted(button:focus-visible){outline:2px solid var(--ink)!important;outline-offset:-4px!important}
::slotted(button:disabled){display:none!important}
.key{position:relative;align-self:end;justify-self:end;width:60px;height:60px}
.key{transition:transform 380ms cubic-bezier(.2,1.65,.32,1)}
.key.loaded{
  transform:translate(var(--x,0px),var(--y,2px)) scale(var(--depth,.82));
  transition:transform 96ms cubic-bezier(.18,.6,.24,1);
}
.key svg{position:absolute;inset:0;width:100%;height:100%;overflow:visible;fill:none}
.mark{stroke:var(--ink);stroke-width:4.6;stroke-linecap:square;stroke-linejoin:miter;
  filter:drop-shadow(0 2px 1px #000) drop-shadow(0 -1px .5px #fff4)}
.stop{fill:var(--ink);display:none}
:host([busy]) .mark{display:none}
:host([busy]:not([stopping])) .stop{display:block}
.stress{opacity:0;transform-origin:center;transform:scale(.56);transition:opacity .3s,transform .32s}
.stress path{fill:none;stroke:var(--fire);stroke-linecap:round;stroke-linejoin:round}
.stress path:nth-child(even){stroke:var(--base)}
:host([data-state=pressure]) .stress,:host([data-state=waiting]) .stress {
  opacity:1;transform:scale(1);transition:transform .14s ease-out;
  filter:drop-shadow(0 0 3px var(--fire));
}
:host([data-state=waiting]) .stress{opacity:.36;transform:scale(.78)}
.flash{position:relative;align-self:start;margin:0 30px;height:1px;opacity:0;
  background:linear-gradient(90deg,transparent 45%,var(--fire) 52%,#aaaaaa55 74%,transparent)}
.flash svg {position:absolute;width:84px;height:15px;left:50%;top:0;
  transform:translate(-50%,-50%);overflow:visible;
  filter:drop-shadow(0 0 3px var(--fire)) drop-shadow(0 0 7px var(--fire))}
:host([data-state=streaming]) .flash{animation:conduct 1.3s ease-out both}
@keyframes conduct {
  0%{opacity:.7;transform:translateX(41%) scaleX(.12)}
  24%{opacity:1;transform:none}
  62%{opacity:1;transform:none}
  100%{opacity:0;transform:none}
}
@media(prefers-reduced-motion:reduce){
  .stress,.key{transition:none!important}
  .key.loaded{transform:none}
  :host([data-state=streaming]) .flash{animation:none;opacity:.85}
}
:host([still]) .flash{animation:none!important;opacity:0}
:host([still]) .stress,:host([still]) .key{transition:none!important;transform:none}
@supports(field-sizing:content){
  ::slotted(textarea){field-sizing:content;height:auto!important}
}
:host([still][data-state=streaming]) .flash{opacity:.85}
@media(forced-colors:active){
  .rim{outline:1px solid CanvasText}
  ::slotted(button){forced-color-adjust:none}
  .mark{stroke:ButtonText;filter:none}.stop{fill:ButtonText}
  .stress,.flash{display:none}
}
.channel{position:relative;grid-area:1/1/2/3;pointer-events:none;
  overflow:hidden;margin:0}
.current{position:absolute;bottom:0;left:0;width:100%;height:60px}
.facet {
  position:absolute;right:0;bottom:0;width:86px;height:60px;
  color:#eee;overflow:visible;
}
.heat{color:#ff850b;opacity:0;transition:opacity 220ms ease-out}
:host([data-facet=ember]) .heat{opacity:1}
:host([still]) .heat{transition:none}
@media(prefers-reduced-motion:reduce){.heat{transition:none}}
:host([flow][data-state=streaming]) .flash{display:none}
@media(forced-colors:active){.channel{display:none}}
</style>
<div aria-hidden="true" class="rim"></div>
<div class="channel" aria-hidden="true"><canvas class="current"></canvas>
<svg class="facet" viewBox="0 0 86 60">
  <defs>
    <linearGradient id="cut" x1="0" y1="0" x2="1" y2=".86">
      <stop stop-color="#fff" stop-opacity=".68"/>
      <stop offset=".42" stop-color="#fff" stop-opacity=".02"/>
      <stop offset=".8" stop-color="#fff" stop-opacity=".05"/>
      <stop offset="1" stop-color="#fff" stop-opacity=".14"/>
    </linearGradient>
    <g id="prism" fill="none" stroke="currentColor">
      <path d="M1 59.5L51 .5H85.5V59.5Z" fill="url(#cut)" stroke-opacity=".48"/>
      <path d="M1 59Q80 53 85 1" stroke-width="8" opacity=".13"/>
      <path d="M1 59Q80 53 85 1" stroke-width="3" opacity=".48"/>
      <path d="M1 59Q80 53 85 1M1 59Q84 50 85 25"/>
      <path d="M1 59Q84 55 85 40L85 59Z" fill="currentColor" opacity=".07"/>
    </g>
  </defs>
  <use href="#prism"/>
  <use class="heat" href="#prism"/>
  <path d="M1 59L51 1H70M2 59Q79 53 85 2" fill="none" stroke="#fff" opacity=".72"/>
</svg></div>
<div aria-hidden="true" class="key">
<svg viewBox="-30 -30 60 60">
  <g class="stress">${bands}</g>
  <path class="mark" d="${arrow}"/>
  <rect class="stop" x="-8" y="-8" width="16" height="16" rx="2"/>
</svg></div>
<div aria-hidden="true" class="flash">
<svg viewBox="-42 -7.5 84 15">
<path d="M-42 0 Q-18 0 -13 -4 T0 0 Q9 -8 15 -4 T42 0" stroke="white" fill="none"/>
<circle r="6" fill="var(--fire)" opacity=".6"/><circle r="3" fill="white"/></svg></div>
<slot name="field"></slot><slot name="details"></slot><slot></slot>`

export class ColdPress extends HTMLElement {
  constructor(){
    super()
    this.attachShadow({mode:'open'}).append(template.content.cloneNode(true))
    const key=this.shadowRoot.querySelector('.key')
    let contact
    const follow=e=>{
      if(!contact||e.pointerId!==contact.id)return
      const dx=e.clientX-contact.x,dy=e.clientY-contact.y
      if(Math.abs(dx)>26||Math.abs(dy)>26)return lift(e)
      const force=e.pointerType==='pen'?e.pressure:.65
      key.style.setProperty('--depth',1-.26*force)
      key.style.setProperty('--x',dx*.19+'px')
      key.style.setProperty('--y',dy*.19+force*3+'px')
    }
    const down=e=>{
      const target=e.target.closest('button:enabled')
      if(!target||contact||e.repeat||e.isPrimary===false||e.button>0)return
      if(e.type==='pointerdown'){
        const rect=target.getBoundingClientRect()
        contact={id:e.pointerId,x:rect.x+rect.width/2,y:rect.y+rect.height/2}
        follow(e)
      }
      key.classList.add('loaded')
      if(!this.hasAttribute('busy'))this.dataset.state='pressure'
    }
    const lift=e=>{
      if(e?.type==='focusout' && e.target===this.field)return
      if(contact && e?.pointerId!=null && e.pointerId!==contact.id)return
      contact=null
      key.classList.remove('loaded')
      key.removeAttribute('style')
      if(this.dataset.state==='pressure' && !this.hasAttribute('busy'))
        this.dataset.state='rest'
    }
    this.release=lift
    this.addEventListener('pointerdown',down)
    this.addEventListener('pointermove',follow)
    for(const type of ['pointerup','pointercancel','pointerleave','focusout','keyup'])
      this.addEventListener(type,lift)
    this.addEventListener('keydown',e=>{
      if(['Enter',' '].includes(e.key)) down(e)
    })
  }
  connectedCallback(){
    this.dataset.state='rest'
    this.field=this.querySelector('textarea')
    window.addEventListener('blur',this.release)
    this.autoSize=CSS.supports('field-sizing','content')
    if(this.autoSize)return
    this.field?.addEventListener('input',this.fit)
    let width=-1
    this.resize=new ResizeObserver(([entry])=>{
      if(width===entry.contentRect.width)return
      width=entry.contentRect.width
      this.fit()
    })
    this.resize.observe(this)
    this.fit()
  }
  disconnectedCallback(){
    this.release()
    window.removeEventListener('blur',this.release)
    this.resize?.disconnect()
    this.field?.removeEventListener('input',this.fit)
    clearTimeout(this.timer)
  }
  fit=()=>{
    const f=this.field
    if(this.autoSize || !f || !f.clientWidth) return
    const scroll=f.scrollTop
    f.style.height='auto'
    f.style.height=f.scrollHeight+'px'
    f.scrollTop=scroll
  }
  begin(){
    clearTimeout(this.timer)
    this.fit()
    this.dataset.state='pressure'
    this.timer=setTimeout(()=>{this.dataset.state='waiting'},190)
  }
  first(){
    if(this.dataset.state==='streaming') return
    clearTimeout(this.timer)
    this.dataset.state='streaming'
  }
  reset(){
    this.release()
    clearTimeout(this.timer)
    this.dataset.state='rest'
  }
}
if(!customElements.get('lw-press')) customElements.define('lw-press',ColdPress)
