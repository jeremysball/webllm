import { css, html, LitElement, nothing } from 'lit';
import type { PropertyValues, TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { repeat } from 'lit/directives/repeat.js';
import '@awesome.me/webawesome/dist/components/option/option.js';
import WaSelect from
  '@awesome.me/webawesome/dist/components/select/select.js';
import { RuntimePickerOptions } from './runtime-picker-options.js';
import type {
  RuntimeCapabilities, RuntimeCatalogEntry, RuntimeSelection,
} from './runtime-picker-options.js';
import type { ThinkingMode } from './thinking-options.ts';
import type { VerifiedEvidence } from './verified-options.ts';
import './verified-badge.ts';

const thinkingLabels: Record<ThinkingMode, string> = {
  default: 'Model default',
  on: 'On',
  off: 'Off',
};

export class WebllmRuntimePicker extends LitElement {
  static override properties = {
    catalog: { attribute: false },
    preference: { attribute: false },
    capabilities: { attribute: false },
    disabled: { type: Boolean },
    thinking: { attribute: false },
    verifiedEvidence: { attribute: false },
  };

  static override styles = css`
    :host {
      display: grid;
      gap: .75rem;
      min-inline-size: 0;
      color: var(--text, CanvasText);
      --wa-font-family-body: var(--reading, system-ui);
      --wa-form-control-height: 2.75rem;
      --wa-form-control-padding-inline: 12px;
      --wa-form-control-border-width: 1px;
      --wa-form-control-border-style: solid;
      --wa-form-control-border-color: var(--control-edge, GrayText);
      --wa-form-control-border-radius: 0;
      --wa-form-control-background-color: var(--control-fill, Canvas);
      --wa-form-control-value-color: var(--text, CanvasText);
      --wa-form-control-hint-color: var(--text, CanvasText);
      --wa-focus-ring-width: var(--lw-outline, 2px);
      --wa-focus-ring-style: solid;
      --wa-color-focus: var(--lw-focus, Highlight);
      --wa-focus-ring-offset: var(--lw-outline-offset, 3px);
    }
    wa-select {
      min-inline-size: 0;
      box-shadow: var(--control-inset, none);
    }
    wa-select::part(listbox) {
      background: var(--surface, Canvas);
      border: 1px solid var(--control-edge, GrayText);
      border-radius: 0;
    }
    wa-option {
      --wa-border-radius-s: 0;
    }
    wa-option::part(label) {
      padding-inline-start: 12px;
    }
    wa-option:focus-visible {
      outline: 2px solid currentColor;
      outline-offset: -4px;
    }
    @media (forced-colors: none) {
      wa-option {
        background-color: var(--selection-plate, Canvas);
        color: var(--text, CanvasText);
        transition: none;
      }
      wa-option::part(checked-icon) { color: currentColor; }
      wa-option:not(:state(disabled)):hover {
        background: var(--runtime-picker-edge, none)
          var(--selection-plate, Canvas);
        animation: var(--runtime-picker-sweep, none);
      }
    }
    /* Animation names must resolve in the option's shadow scope. */
    @keyframes selection-spectrum-sweep {
      from { background-position: center, right center }
      to { background-position: center, left center }
    }
  `;

  declare catalog: readonly RuntimeCatalogEntry[] | undefined;
  declare preference: RuntimeSelection | undefined;
  declare capabilities: RuntimeCapabilities | undefined;
  declare disabled: boolean | undefined;
  declare thinking: ThinkingMode | undefined;
  declare verifiedEvidence: VerifiedEvidence | undefined;

  private readonly options = new RuntimePickerOptions();

  protected override willUpdate(changes: PropertyValues<this>): void {
    if (changes.has('catalog')) this.options.setCatalog(this.catalog ?? []);
    if (changes.has('preference')) this.options.setPreference(this.preference);
  }

  private change(
    event: Event,
    control: 'model' | 'backend' | 'precision',
  ): void {
    event.stopPropagation();
    this.requestUpdate();
    if (this.disabled || !this.capabilities) return;
    const select = event.currentTarget;
    if (!(select instanceof WaSelect) || typeof select.value !== 'string') {
      return;
    }
    const detail = this.options.select(
      control, select.value, this.capabilities,
    );
    if (detail) {
      this.dispatchEvent(new CustomEvent<RuntimeSelection>(
        'runtime-picker-change', { detail, bubbles: true, composed: true },
      ));
    }
  }

  private thinkingChange(event: Event): void {
    event.stopPropagation();
    this.requestUpdate();
    if (this.disabled || !this.capabilities) return;
    const view = this.options.project(this.capabilities);
    if (!view.thinkingSupported) return;
    const select = event.currentTarget;
    if (!(select instanceof WaSelect) || typeof select.value !== 'string') {
      return;
    }
    const raw = select.value;
    const mode: ThinkingMode | undefined = raw === 'on' ? 'on'
      : raw === 'off' ? 'off'
      : raw === 'default' ? 'default' : undefined;
    if (!mode || !view.thinkingModes.includes(mode)) return;
    this.dispatchEvent(new CustomEvent<ThinkingMode>(
      'thinking-change', { detail: mode, bubbles: true, composed: true },
    ));
  }

  protected override render(): TemplateResult {
    if (!this.capabilities) return html``;
    const view = this.options.project(this.capabilities);
    const backendHint = view.backends.flatMap(({ unavailable }) =>
      unavailable === null ? [] : [unavailable]).join(' ');
    return html`
      <wa-select label="Model" .value=${live(view.model)}
        ?disabled=${this.disabled || view.models.length === 0}
        @change=${(event: Event) => { this.change(event, 'model'); }}>
        ${repeat(view.models, ({ id }) => id, ({ id, name }) => html`
          <wa-option value=${id}>${name}</wa-option>
        `)}
      </wa-select>
      <wa-select label="Backend" .value=${live(view.selection?.backend ?? null)}
        hint=${backendHint}
        ?disabled=${this.disabled ||
          !view.backends.some(row => row.unavailable === null)}
        @change=${(event: Event) => { this.change(event, 'backend'); }}>
        ${repeat(view.backends, ({ id }) => id, ({ id, name, unavailable }) =>
          html`<wa-option value=${id} ?disabled=${unavailable !== null}
            >${name}</wa-option>`)}
      </wa-select>
      ${view.precisions.length > 1 ? html`
        <wa-select label="Numeric format" ?disabled=${this.disabled}
          .value=${live(view.selection?.model ?? null)}
          @change=${(event: Event) => { this.change(event, 'precision'); }}>
          ${repeat(view.precisions, ({ id }) => id, ({ id, name }) => html`
            <wa-option value=${id}>${name}</wa-option>
          `)}
        </wa-select>
      ` : nothing}
      <wa-select label="Thinking"
        .value=${live(view.thinkingSupported
          ? this.thinking ?? 'default' : 'default')}
        hint=${view.thinkingSupported
          ? '' : 'Thinking mode is not available for this configuration.'}
        ?disabled=${this.disabled || !view.thinkingSupported}
        @change=${(event: Event) => { this.thinkingChange(event); }}>
        ${repeat(view.thinkingModes, mode => mode, mode => html`
          <wa-option value=${mode}>${thinkingLabels[mode]}</wa-option>
        `)}
      </wa-select>
      <verified-badge .evidence=${this.verifiedEvidence}
        .details=${true}></verified-badge>
    `;
  }
}

customElements.define('webllm-runtime-picker', WebllmRuntimePicker);

declare global {
  interface HTMLElementTagNameMap {
    'webllm-runtime-picker': WebllmRuntimePicker;
  }
  interface HTMLElementEventMap {
    'runtime-picker-change': CustomEvent<RuntimeSelection>;
    'thinking-change': CustomEvent<ThinkingMode>;
  }
}
