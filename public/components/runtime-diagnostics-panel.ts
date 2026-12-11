import { LitElement, css, html, nothing } from 'lit';
import type { TemplateResult } from 'lit';
import '@awesome.me/webawesome/dist/components/button/button.js';
import { copyDiagnostics, owners } from './runtime-diagnostics.js';
import type {
  RuntimeDiagnostics, RuntimeOwner,
} from './runtime-diagnostics.js';

type Copy = 'idle' | 'copied' | 'failed';

class RuntimeDiagnosticsPanel extends LitElement {
  static override styles = css`
    :host { display: block; font-size: .875rem; color: var(--text) }
    ul { margin: 0 0 .5rem; padding: 0; list-style: none; display: grid;
      gap: .25rem }
    li small { display: block; color: var(--muted) }
    textarea { box-sizing: border-box; inline-size: 100%;
      margin-block-start: .5rem; font: .75rem/1.4 var(--mono) }
    p { margin: .375rem 0 0; color: var(--muted) }
  `;

  private source: RuntimeDiagnostics | undefined;
  private stop: (() => void) | undefined;
  private copy: Copy = 'idle';
  private manual = '';

  get diagnostics(): RuntimeDiagnostics | undefined {
    return this.source;
  }

  set diagnostics(value: RuntimeDiagnostics | undefined) {
    this.stop?.();
    this.source = value;
    this.stop = value?.subscribe(() => { this.requestUpdate(); });
    this.requestUpdate();
  }

  override disconnectedCallback(): void {
    super.disconnectedCallback();
    this.stop?.();
    this.stop = undefined;
  }

  private async onCopy(): Promise<void> {
    const source = this.source;
    if (!source) return;
    const result = await copyDiagnostics(source, navigator.clipboard,
      navigator.storage);
    this.copy = result.ok ? 'copied' : 'failed';
    this.manual = result.ok ? '' : result.text;
    this.requestUpdate();
  }

  private line(source: RuntimeDiagnostics, owner: RuntimeOwner):
  TemplateResult {
    const view = source.snapshot().owners[owner];
    return html`<li>${source.label(owner)}${view.errorClass
      ? html` · ${view.errorClass}` : nothing}${view.explanation
      ? html`<small>${view.explanation}</small>` : nothing}</li>`;
  }

  protected override render(): TemplateResult | typeof nothing {
    const source = this.source;
    if (!source) return nothing;
    return html`
      <ul aria-label="Runtime phase by owner">
        ${owners.map(owner => this.line(source, owner))}
      </ul>
      <wa-button size="small" @click=${() => { void this.onCopy(); }}>
        Copy diagnostics</wa-button>
      <p role="status">${this.copy === 'copied'
        ? 'Diagnostics copied. They contain no prompts, paths or URLs.'
        : this.copy === 'failed'
          ? 'Could not copy. Select the text below and copy it by hand.'
          : ''}</p>
      ${this.manual ? html`<textarea readonly rows="8"
        aria-label="Diagnostics text" .value=${this.manual}
        @focus=${(event: FocusEvent) => {
          if (event.target instanceof HTMLTextAreaElement) {
            event.target.select();
          }
        }}></textarea>` : nothing}`;
  }
}

customElements.define('webllm-runtime-diagnostics', RuntimeDiagnosticsPanel);

declare global {
  interface HTMLElementTagNameMap {
    'webllm-runtime-diagnostics': RuntimeDiagnosticsPanel;
  }
}
