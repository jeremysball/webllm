import { LitElement, css, html, nothing } from 'lit';
import type { TemplateResult } from 'lit';
import type { PreparationSnapshot } from './model-preparation.js';

const number = new Intl.NumberFormat();
const seconds = new Intl.NumberFormat(undefined, { maximumFractionDigits: 2 });
const clock = new Intl.DateTimeFormat(undefined, {
  hour: 'numeric', minute: '2-digit', second: '2-digit',
  fractionalSecondDigits: 3,
});

function duration(ms: number): string {
  return ms < 1_000 ? `${number.format(Math.round(ms))} ms`
    : `${seconds.format(ms / 1e3)} s`;
}

class ModelPrepareDetails extends LitElement {
  static override styles = css`
    :host {
      display: block;
      font-size: .875rem;
      color: var(--text);
      overflow-wrap: anywhere;
    }
    dl { margin: 0; display: grid; gap: .25rem }
    dl > div { display: flex; flex-wrap: wrap; gap: 0 .5rem }
    dt { color: var(--muted) }
    dt::after { content: ':' }
    dd { margin: 0; font-variant-numeric: tabular-nums }
    ol { margin: .625rem 0 0; padding-inline-start: 1.25rem }
    li + li { margin-block-start: .25rem }
    small { display: block; color: var(--muted); font-family: var(--mono) }
    p { margin: .625rem 0 0; color: var(--muted) }
  `;

  private view: PreparationSnapshot | undefined;

  show(view: PreparationSnapshot): void {
    this.view = view;
    this.requestUpdate();
  }

  protected override render(): TemplateResult | typeof nothing {
    const view = this.view;
    if (!view) return nothing;
    const { selection, origin, measures, phases, file, startedAt } = view;
    return html`
      <dl>
        <div><dt>Model</dt><dd>${selection.model}</dd></div>
        <div><dt>Selected runtime</dt><dd>${selection.runtime}</dd></div>
        <div><dt>Selected source</dt><dd>${selection.source}</dd></div>
        ${origin ? html`<div><dt>Source evidence</dt><dd>${origin}</dd></div>`
          : nothing}
        ${file ? html`<div><dt>Current file</dt><dd>${file}</dd></div>`
          : nothing}
        ${Array.from(measures, ([label, { value, unit, total }]) => html`
          <div><dt>${label}</dt><dd>${number.format(value)}${total === undefined
            ? '' : ` / ${number.format(total)}`} ${unit}</dd></div>`)}
      </dl>
      <ol aria-label="Preparation phases">
        ${phases.map(({ label, started, ended }) => {
          const date = new Date(startedAt + started);
          return html`<li>${label}<small>
            <time datetime=${date.toISOString()}>${clock.format(date)}</time>
            · ${duration((ended ?? view.elapsed) - started)}
          </small></li>`;
        })}
      </ol>
      <p>Preparation saves model files. It does not start inference.</p>
    `;
  }
}

customElements.define('webllm-model-prepare-details', ModelPrepareDetails);

declare global {
  interface HTMLElementTagNameMap {
    'webllm-model-prepare-details': ModelPrepareDetails;
  }
}
