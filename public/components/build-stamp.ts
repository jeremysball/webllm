import { LitElement, css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { localBuildTime } from './build-time';
import '@awesome.me/webawesome/dist/components/tooltip/tooltip.js';

class BuildStamp extends LitElement {
  static override styles = css`
    time:focus-visible {
      outline: 2px solid var(--text, currentColor);
      outline-offset: 3px;
    }
    wa-tooltip {
      --wa-tooltip-background-color: var(--surface);
      --wa-tooltip-content-color: var(--text);
      --wa-tooltip-border-color: var(--line);
      --wa-tooltip-border-style: solid;
      --wa-tooltip-border-width: 1px;
      --wa-tooltip-border-radius: 0;
    }
    wa-tooltip::part(body) {
      padding: .375rem .5rem;
      font: inherit;
    }
  `;

  protected override render(): TemplateResult {
    const fallback = this.querySelector('time');
    if (!fallback) return html`<slot></slot>`;
    const iso = fallback.dateTime;
    const utc = fallback.textContent;
    const label = localBuildTime(iso);
    if (label === undefined) return html`<slot></slot>`;
    return html`Built <time id="built-time" tabindex="0"
      aria-labelledby="built-local"
      datetime=${iso}><span id="built-local">${label}</span></time>
      <wa-tooltip role="tooltip" for="built-time" placement="top-start"
      trigger="hover focus" without-arrow>${utc}</wa-tooltip>`;
  }
}

customElements.define('webllm-build-stamp', BuildStamp);
