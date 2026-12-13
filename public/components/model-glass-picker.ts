import { LitElement, css, html } from 'lit';
import type { TemplateResult } from 'lit';
import '@awesome.me/webawesome/dist/components/button/button.js';

const finishes = ['original', 'undertow', 'eclipse', 'echo'];
const levels = ['bloom', 'motion', 'intensity'] as const;
type Level = typeof levels[number];
const boosts = ['Motion', 'Color', 'Glass', 'All'];
const defaults = { drive: 0, bloom: 100, motion: 100, intensity: 100 };

export class ModelGlassPicker extends LitElement {
  static override properties = {
    finish: { type: String }, preview: { type: Boolean },
    busy: { type: Boolean }, expanded: { state: true },
    tuning: { state: true },
  };
  declare finish: string;
  declare preview: boolean;
  declare busy: boolean;
  declare expanded: boolean;
  declare tuning: Record<Level | 'drive', number>;

  constructor() {
    super();
    this.finish = 'original';
    this.preview = this.busy = this.expanded = false;
    this.tuning = defaults;
  }

  static override styles = css`
    :host {display:block; color:var(--muted, #bababa); margin:auto;
      position:relative;width:100%;
      font: .875rem/1.3 var(--reading, sans-serif)}
    .switch {position:absolute;right:0;top:-52px;
      width:auto;min-width:44px; margin-left:auto;
      display:flex;align-items:center;gap:.625rem;justify-content:center;
      text-transform:capitalize}
    @media(max-width:640px){.switch span{display:none}}
    #tune {max-width:26rem;margin:auto;padding:.5rem 0}
    .row, .actions, label {display:flex; align-items:center;
      justify-content:space-between}
    label, button {cursor:pointer; min-height:44px; position:relative}
    label {padding:0 .26rem; text-transform:capitalize}
    label:has(:checked) {color:var(--text,#fff); font-weight:bold}
    label:has(:checked)::after {content:''; position:absolute;
      bottom:5px; left:35%; right:35%; height:2px; background:currentColor}
    input[type=radio] {position:absolute; inset:0; margin:0; width:100%;
      height:100%; cursor:pointer; opacity:0}
    button, wa-button::part(button) {color:inherit; border:0;
      padding:0; background:none; font:inherit; box-shadow:none}
    button {display:grid; place-items:center; width:2.5rem}
    button:hover, label:hover, wa-button:hover, [aria-expanded=true] {
      color:var(--text,#fff)}
    button:focus-visible, label:has(:focus-visible),
    wa-button:focus-within {outline:2px solid currentColor}
    .row {margin-bottom:.5rem}
    .row label {min-width:44px;justify-content:center}
    .level {display:grid; grid-template-columns:5rem 1fr 3.2rem}
    output {text-align:right; font: .8rem var(--mono, monospace)}
    input[type=range] {width:95%; min-width:0; accent-color:var(--text,#fff)}
    .actions {padding:0 .26rem}
    .boost {display:flex; align-items:center; gap:2px; padding:.2rem 0}
    .boost span {margin-right:auto; padding-left:.2rem}
    .boost button {width:auto; flex:auto; padding:0 .3rem}
    .boost [aria-pressed=true] {background:var(--text,#fff);
      color:var(--page,#080808)}
    .boost [aria-pressed=true]:focus-visible {outline-color:var(--text,#fff)}
    .boost button:focus-visible {outline-offset:2px}
    .still {display:none; margin:.4rem 0}
    @media(prefers-reduced-motion:reduce) {.still {display:block}}
    @media(max-width:360px) {
      :host {font-size:.8125rem}
      label {padding-inline:.18rem}
      button {width:2rem}
    }
  `;

  private signal(): void {
    this.dispatchEvent(new CustomEvent('lw-glass-change', {
      bubbles: true, composed: true,
      detail: { finish: this.finish, ...this.tuning },
    }));
  }

  private slider(key: Level): TemplateResult {
    const level = this.tuning[key];
    return html`<label class="level">${key}
      <input type="range" aria-label=${key} min=${key==='intensity'?25:0}
        max=${key==='motion'?100:150} step="5" .value=${String(level)}
        aria-valuetext=${String(level)+'%'} @input=${(e: Event) => {
          if (!(e.target instanceof HTMLInputElement)) return;
          this.tuning = {...this.tuning, [key]: e.target.valueAsNumber};
          this.signal();
        }}>
      <output>${level}%</output>
    </label>`;
  }

  protected override render(): TemplateResult {
    return html`
      <button class="switch" type="button" aria-label="Tune glass"
          title="Tune glass"
          aria-expanded=${String(this.expanded)} aria-controls="tune"
          @click=${() => {
            if (this.preview) this.dispatchEvent(
              new CustomEvent('lw-glass-preview', {bubbles:true}),
            );
            this.expanded = !this.expanded;
          }}>
          <span>${this.finish}</span>
          <svg width="19" height="19" viewBox="0 0 20 20"
            stroke="currentColor" stroke-width="1.5" fill="none"
            aria-hidden="true">
            <path d="M1 6h4m4 0h10M1 14h10m4 0h4"/>
            <circle cx="7" cy="6" r="2"/><circle cx="13" cy="14" r="2"/>
          </svg>
      </button>
      <div id="tune" ?hidden=${!this.expanded}>
      <div class="row" role="radiogroup" aria-label="Glass finish">
        ${finishes.map(value => html`<label>
          <input type="radio" name="finish" value=${value}
            .checked=${value===this.finish} @change=${() => {
              this.finish = value;
              this.signal();
            }}>${value}</label>`)}
      </div>
        <div class="boost" role="group" aria-label="Overdrive">
          <span>Overdrive</span>
          ${boosts.map((name,i) => {
            const bit = name === 'All' ? 7 : 1 << i;
            const active = (this.tuning.drive & bit) === bit;
            return html`<button type="button"
              aria-pressed=${String(active)}
              @click=${() => {
                const drive = bit === 7 ? (active ? 0 : 7)
                  : this.tuning.drive ^ bit;
                this.tuning = {...this.tuning, drive};
                this.signal();
              }}>${name}</button>`;
          })}
        </div>
        ${this.tuning.drive & 1 ? html`<div class="still">
          Reduced motion keeps the trails still.
        </div>` : ''}
        ${levels.map(key=>this.slider(key))}
        <div class="actions">
          <wa-button type="button" appearance="plain" .disabled=${this.busy}
            @click=${() => this.dispatchEvent(new CustomEvent(
              'lw-glass-preview', {bubbles:true, composed:true},
            ))}>${this.preview?'Stop preview':'Preview reply'}</wa-button>
          <wa-button type="button" appearance="plain" @click=${() => {
            this.tuning = defaults;
            this.signal();
          }}>Reset</wa-button>
        </div>
      </div>`;
  }
}

if (!customElements.get('lw-model-glass')) {
  customElements.define('lw-model-glass', ModelGlassPicker);
}
