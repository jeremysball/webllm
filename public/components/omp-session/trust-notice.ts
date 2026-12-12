import { LitElement, css, html } from 'lit';
import type { TemplateResult } from 'lit';

export class WebllmOmpTrust extends LitElement {
  static override styles = css`
    :host([hidden]) { display: none }
    .notice {
      max-width: 42rem;
      padding: .875rem;
      border: 1px solid var(--line);
      background: var(--surface);
      color: var(--text);
      font-size: .875rem;
      line-height: 1.5;
    }
    h3 { margin: 0 0 .5rem; font-size: 1rem; line-height: 1.3 }
    p { margin: 0 0 .625rem }
    p:last-of-type { margin-bottom: .75rem }
    label {
      display: flex;
      align-items: flex-start;
      gap: .5rem;
      margin-bottom: .75rem;
      color: var(--text);
      cursor: pointer;
    }
    input { flex: none; margin-block-start: .2rem }
    button {
      min-height: 2.75rem;
      padding-inline: .75rem;
      border: 1px solid var(--line);
      background: var(--control-fill, transparent);
      color: var(--text);
      font: inherit;
    }
    button:not(:disabled) { cursor: pointer }
    button:disabled { color: var(--muted) }
    button:focus-visible, input:focus-visible {
      outline: 2px solid var(--accent);
      outline-offset: 2px;
    }
  `;

  protected override render(): TemplateResult {
    return html`
      <section class="notice" aria-labelledby="omp-trust-title">
        <h3 id="omp-trust-title">
          Only open folders you trust
        </h3>
        <p>
          OMP can read, edit, and run commands in a temporary copy of your
          project. It can follow project instructions such as AGENTS.md.
          Nothing is written back to your folder. The copy and session are
          discarded when you stop OMP or reload this page.
        </p>
        <p>
          When online, code running in this session can contact the internet
          and services on this app’s origin. The shell is not full Bash.
          Check the folder for sensitive files before starting.
        </p>
        <label>
          <input id="omp-trust-accept" type="checkbox"
            aria-describedby="omp-trust-title">
          <span>I understand that OMP can run commands and access the
            network.</span>
        </label>
        <button id="omp-trust-start" type="button" disabled>Start OMP</button>
      </section>
    `;
  }

  reset(): void {
    if (!this.hasUpdated) return;
    const accept = this.renderRoot.querySelector<HTMLInputElement>(
      '#omp-trust-accept');
    if (!accept) return;
    accept.checked = false;
    const start = this.renderRoot.querySelector<HTMLButtonElement>(
      '#omp-trust-start');
    if (start) start.disabled = true;
  }

  protected override firstUpdated(): void {
    const accept = this.renderRoot.querySelector<HTMLInputElement>(
      '#omp-trust-accept');
    const start = this.renderRoot.querySelector<HTMLButtonElement>(
      '#omp-trust-start');
    if (!accept || !start) throw new Error('OMP trust controls are missing.');
    accept.addEventListener('change', () => {
      start.disabled = !accept.checked;
    });
    start.addEventListener('click', () => {
      if (accept.checked) this.dispatchEvent(new Event('omp-start'));
    });
  }
}

customElements.define('webllm-omp-trust', WebllmOmpTrust);
