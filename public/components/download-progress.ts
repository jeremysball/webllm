/**
 * Import './download-progress.js' to register <webllm-download-progress>.
 * Assign a new DownloadProgressState to its .state property for each update.
 * Listen for 'download-cancel' (bubbling, composed, no payload); the owner
 * performs cancellation and supplies the next state. No work is started here.
 */
import { LitElement, css, html, nothing } from 'lit';
import type { TemplateResult } from 'lit';
import '@awesome.me/webawesome/dist/components/button/button.js';

export type DownloadProgressState =
  | { phase: 'idle' }
  | { phase: 'waiting'; label: string; cancellable?: boolean }
  | { phase: 'downloading'; label: string; received: number;
      total?: number; cancellable?: boolean }
  | { phase: 'done' | 'error'; label: string };

type Downloading = Extract<DownloadProgressState, { phase: 'downloading' }>;

const stages = {
  waiting: 'Waiting', downloading: 'Downloading', done: 'Done', error: 'Error',
};

export function downloadStage(state: DownloadProgressState): string {
  if (state.phase === 'idle') return 'Idle';
  const stage = stages[state.phase];
  return state.label ? `${stage}: ${state.label}` : stage;
}

const units = ['KiB', 'MiB', 'GiB', 'TiB'];

function bytes(value: number): string {
  if (value < 1024) return `${String(Math.floor(value))} B`;
  let unit = '';
  for (unit of units) {
    value /= 1024;
    if (value < 1024) break;
  }
  return `${value.toFixed(1)} ${unit}`;
}

export function downloadMeasurement({ received, total }: Downloading): {
  percent?: number; text: string;
} {
  const count = Number.isFinite(received) ? Math.max(0, received) : 0;
  if (total === undefined || !Number.isFinite(total) || total <= 0) {
    return { text: `${bytes(count)} received` };
  }
  const percent = count >= total ? 100
    : Math.min(99, Math.round(100 * (count / total)));
  const text = `${bytes(count)} of ${bytes(total)} · ${String(percent)}%`;
  return { percent, text };
}

export class WebllmDownloadProgress extends LitElement {
  static override properties = { state: { attribute: false } };
  declare state: DownloadProgressState;

  constructor() {
    super();
    this.state = { phase: 'idle' };
  }

  static override styles = css`
    :host { display: block; min-inline-size: 0; color: var(--text, inherit) }
    .row { display: flex; flex-wrap: wrap; align-items: baseline; gap: .5rem }
    [role=status] { flex: 1 1 12rem; overflow-wrap: anywhere }
    .idle {
      position: absolute; width: 1px; height: 1px; overflow: hidden;
      clip-path: inset(50%);
    }
    .amount {
      color: var(--muted, currentColor); font: .875rem/20px var(--mono,
        monospace); font-variant-numeric: tabular-nums;
    }
    [role=progressbar] {
      height: .25rem; margin-block-start: .375rem; overflow: hidden;
      background: var(--line, GrayText);
    }
    .fill {
      height: 100%; background-image: var(--transfer-spectrum,
        linear-gradient(currentColor, currentColor));
    }
    .unknown {
      width: 100%; background-size: 25% 100%; background-repeat: no-repeat;
      animation: travel 2s ease-in-out infinite alternate;
    }
    @keyframes travel { to { background-position: 100% 0 } }
    @media (prefers-reduced-motion: reduce) {
      .unknown { animation: none; background-position: center }
    }
    wa-button::part(button) {
      min-height: 2.75rem; padding-inline: .75rem; border-radius: 0;
      border: 1px solid var(--line, currentColor); font: inherit;
      background: var(--control-fill, ButtonFace); color: inherit;
    }
    wa-button:focus-within::part(button) {
      outline: 2px solid var(--text, currentColor); outline-offset: 2px;
    }
    @media (forced-colors: active) {
      [role=progressbar] { background: Canvas; outline: 1px solid CanvasText }
      .fill { forced-color-adjust: none; background: Highlight }
      .unknown { width: 25%; margin-inline: auto; animation: none }
    }
  `;

  private cancel(event: Event, rendered: DownloadProgressState): void {
    const current = this.state;
    if (rendered !== current || !(event.currentTarget instanceof Element) ||
      event.currentTarget.getRootNode() !== this.shadowRoot) return;
    if ((current.phase === 'waiting' || current.phase === 'downloading') &&
      current.cancellable) {
      this.dispatchEvent(new Event('download-cancel', {
        bubbles: true, composed: true,
      }));
    }
  }

  protected override render(): TemplateResult {
    const state = this.state;
    const stage = downloadStage(state);
    const active = state.phase === 'waiting' || state.phase === 'downloading';
    const measure = state.phase === 'downloading'
      ? downloadMeasurement(state) : undefined;
    const percent = measure?.percent;
    return html`
      <div class="row">
        <span role="status" aria-atomic="true"
          class=${state.phase === 'idle' ? 'idle' : ''}>${stage}</span>
        ${measure ? html`<span class="amount">${measure.text}</span>` : nothing}
        ${active && state.cancellable ? html`
          <wa-button size="small"
            @click=${(event: Event) => { this.cancel(event, state); }}>
            Cancel
          </wa-button>` : nothing}
      </div>
      ${active ? html`
        <div role="progressbar" aria-label=${stage}
          aria-valuenow=${percent ?? nothing}
          aria-valuetext=${measure?.text ?? nothing}>
          <div class=${percent === undefined ? 'fill unknown' : 'fill'}
            style=${percent === undefined ? nothing
              : `width:${String(percent)}%`}>
          </div>
        </div>` : nothing}
    `;
  }
}

declare global {
  interface HTMLElementTagNameMap {
    'webllm-download-progress': WebllmDownloadProgress;
  }
}

customElements.define('webllm-download-progress', WebllmDownloadProgress);
