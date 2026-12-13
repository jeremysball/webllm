import { LitElement, css, html } from 'lit';
import type { TemplateResult } from 'lit';
import '@awesome.me/webawesome/dist/components/button/button.js';

const finishes = ['original', 'undertow', 'eclipse', 'echo'];
const levels = ['bloom', 'motion', 'intensity'] as const;
type Level = typeof levels[number];
const defaults = { bloom: 100, motion: 100, intensity: 100 };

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
  declare tuning: Record<Level, number>;

  constructor() {
    super();
    this.finish = 'original';
    this.preview = this.busy = this.expanded = false;
    this.tuning = defaults;
  }

  static override styles = css`
    :host {display:block; color:var(--muted, #bababa); margin:auto;
      max-width:24rem; font: .875rem/1.3 var(--reading, sans-serif)}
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
    .level {display:grid; grid-template-columns:5rem 1fr 3.2rem}
    output {text-align:right; font: .8rem var(--mono, monospace)}
    input[type=range] {width:95%; min-width:0; accent-color:var(--text,#fff)}
    .actions {padding:0 .26rem}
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
      <div class="row" role="radiogroup" aria-label="Glass finish">
        ${finishes.map(value => html`<label>
          <input type="radio" name="finish" value=${value}
            .checked=${value===this.finish} @change=${() => {
              this.finish = value;
              this.signal();
            }}>${value}</label>`)}
        <button type="button" aria-label="Tune glass" title="Tune glass"
          aria-expanded=${String(this.expanded)} aria-controls="tune"
          @click=${() => {
            if (this.preview) this.dispatchEvent(
              new CustomEvent('lw-glass-preview', {bubbles:true}),
            );
            this.expanded = !this.expanded;
          }}>
          <svg width="19" height="19" viewBox="0 0 20 20"
            stroke="currentColor" stroke-width="1.5" fill="none"
            aria-hidden="true">
            <path d="M1 6h4m4 0h10M1 14h10m4 0h4"/>
            <circle cx="7" cy="6" r="2"/><circle cx="13" cy="14" r="2"/>
          </svg>
        </button>
      </div>
      <div id="tune" ?hidden=${!this.expanded}>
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
