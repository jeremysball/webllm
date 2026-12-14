/**
 * Import './web-search.js' to register <webllm-web-search>.
 * Explicit trigger only: nothing is fetched until the user opens the
 * panel and submits a query. Only that query leaves the device.
 */
import { LitElement, css, html } from 'lit';
import type { TemplateResult } from 'lit';
import {
  providerHomeUrl, searchWeb,
} from './web-search-client.js';
import type {
  SearchOutcome, SearchProvider, SearchResultItem,
} from './web-search-client.js';

type SearchPhase =
  | { phase: 'idle' }
  | { phase: 'searching' }
  | { phase: 'error'; message: string; link?: string }
  | {
    phase: 'done';
    results: readonly SearchResultItem[];
    link: string;
  };

export class WebllmWebSearch extends LitElement {
  static override properties = {
    open: { attribute: false },
    phase: { attribute: false },
    provider: { attribute: false },
  };
  declare open: boolean;
  declare phase: SearchPhase;
  declare provider: SearchProvider;
  private controller: AbortController | undefined;

  constructor() {
    super();
    this.open = false;
    this.phase = { phase: 'idle' };
    this.provider = 'duckduckgo';
  }

  static override styles = css`
    :host {
      display: block;
      margin-block-start: 0;
      color: var(--text, inherit);
      font: inherit;
    }
    button {
      min-height: 2.75rem;
      padding-inline: .875rem;
      border: 1px solid var(--line, currentColor);
      border-radius: 0;
      background: var(--control-fill, ButtonFace);
      color: inherit;
      font: inherit;
      cursor: pointer;
    }
    button:focus-visible {
      outline: 2px solid var(--text, currentColor);
      outline-offset: 2px;
    }
    button:disabled { cursor: default; opacity: .6 }
    .toggle {
      display: inline-flex;
      gap: .5rem;
      align-items: center;
      padding: 0;
      background: transparent;
      border: none;
      color: var(--muted);
      font-size: .9375rem;
    }
    .toggle:hover, .toggle[aria-expanded=true] { color: var(--text) }
    svg { fill: none; stroke: currentColor; stroke-width: 1.4 }
    :host([expanded]) { width: 100% }
    .panel {
      margin-block-start: .5rem;
      padding: .75rem;
      border: 1px solid var(--line, currentColor);
      background: var(--surface, inherit);
    }
    form { display: flex; flex-wrap: wrap; gap: .5rem }
    input {
      flex: 1 1 12rem;
      min-height: 2.75rem;
      padding-inline: .75rem;
      border: 1px solid var(--line, currentColor);
      border-radius: 0;
      background: var(--control-fill, ButtonFace);
      color: inherit;
      font: inherit;
    }
    input:focus-visible {
      outline: 2px solid var(--text, currentColor);
      outline-offset: 2px;
    }
    .note {
      margin-block-start: .5rem;
      color: var(--muted, currentColor);
      font-size: .875rem;
      line-height: 1.45;
    }
    .note a { color: inherit }
    .status { margin-block-start: .5rem }
    .error { margin-block-start: .5rem }
    ol {
      margin: .75rem 0 0;
      padding-inline-start: 1.25rem;
      display: grid;
      gap: .75rem;
    }
    li a { color: inherit; font-weight: 600 }
    li p {
      margin-block-start: .125rem;
      color: var(--muted, currentColor);
      line-height: 1.5;
      overflow-wrap: anywhere;
    }
    .home-link { display: inline-block; margin-block-start: .75rem }
    .sr-only {
      position: absolute;
      width: 1px;
      height: 1px;
      overflow: hidden;
      clip-path: inset(50%);
    }
  `;

  private togglePanel(): void {
    this.open = !this.open;
    this.toggleAttribute('expanded', this.open);
    if (this.open) {
      void this.updateComplete.then(() => {
        this.shadowRoot?.querySelector('input')?.focus();
      });
    }
  }

  private cancelSearch(): void {
    this.controller?.abort();
  }

  private async submitSearch(event: SubmitEvent): Promise<void> {
    event.preventDefault();
    const target = event.currentTarget;
    if (!(target instanceof HTMLFormElement)) return;
    const form = new FormData(target);
    const value = form.get('q');
    const query = typeof value === 'string' ? value : '';
    const chosen = form.get('provider');
    this.provider = chosen === 'wikipedia'
      ? 'wikipedia' : 'duckduckgo';
    this.controller?.abort();
    const controller = new AbortController();
    this.controller = controller;
    this.phase = { phase: 'searching' };
    const outcome: SearchOutcome = await searchWeb(query, {
      signal: controller.signal,
      provider: this.provider,
    });
    if (this.controller !== controller) return;
    this.controller = undefined;
    this.phase = outcome.ok
      ? { phase: 'done', results: outcome.results, link: outcome.link }
      : outcome.kind === 'external'
        ? { phase: 'error', message: outcome.message, link: outcome.link }
        : { phase: 'error', message: outcome.message };
  }

  override disconnectedCallback(): void {
    this.controller?.abort();
    super.disconnectedCallback();
  }

  private renderResults(
    results: readonly SearchResultItem[],
    link: string,
  ): TemplateResult {
    if (results.length === 0) {
      return html`
        <p class="status">No usable results found.</p>
        <p>
          <a class="home-link" href=${link} target="_blank"
            rel="noopener noreferrer">View the search on ${
              this.provider === 'wikipedia'
                ? 'Wikipedia' : 'DuckDuckGo'}</a>
        </p>`;
    }
    return html`
      <ol>
        ${results.map((item) => html`
          <li>
            <a href=${item.url} target="_blank"
              rel="noopener noreferrer">${item.title}</a>
            ${item.snippet === ''
              ? ''
              : html`<p>${item.snippet}</p>`}
          </li>`)}
      </ol>
      <p>
        <a class="home-link" href=${link} target="_blank"
          rel="noopener noreferrer">View the search on ${
            this.provider === 'wikipedia'
              ? 'Wikipedia' : 'DuckDuckGo'}</a>
      </p>`;
  }

  protected override render(): TemplateResult {
    const phase = this.phase;
    return html`
      <button class="toggle" type="button"
        aria-expanded=${this.open ? 'true' : 'false'}
        @click=${(): void => { this.togglePanel(); }}>
        <svg width="17" height="17" viewBox="0 0 20 20" aria-hidden="true">
          <circle cx="10" cy="10" r="8"/>
          <ellipse cx="10" cy="10" rx="3.5" ry="8"/>
          <path d="M2 10h16"/>
        </svg>
        Search the web
      </button>
      ${this.open ? html`
        <div class="panel">
          <form @submit=${(event: SubmitEvent): void => {
            void this.submitSearch(event);
          }}>
            <label class="sr-only" for="web-search-query">
              Web search query
            </label>
            <label class="sr-only" for="web-search-provider">
              Search provider
            </label>
            <select id="web-search-provider" name="provider"
              .value=${this.provider}
              @change=${(event: Event): void => {
                if (!(event.currentTarget instanceof HTMLSelectElement)) {
                  return;
                }
                this.provider = event.currentTarget.value === 'wikipedia'
                  ? 'wikipedia' : 'duckduckgo';
              }}>
              <option value="duckduckgo">DuckDuckGo</option>
              <option value="wikipedia">Wikipedia</option>
            </select>
            <input id="web-search-query" name="q" type="search"
              maxlength="400" autocomplete="off" autocapitalize="off"
              placeholder="Search the web">
            ${phase.phase === 'searching' ? html`
              <button type="button"
                @click=${(): void => { this.cancelSearch(); }}>
                Cancel
              </button>` : html`
              <button type="submit">Search</button>`}
          </form>
          <p class="note">
            Uses <a href=${providerHomeUrl(this.provider)} target="_blank"
              rel="noopener noreferrer">${
                this.provider === 'wikipedia'
                  ? 'Wikipedia' : 'DuckDuckGo'}</a> directly in
            this browser; if it blocks in-page results, you will be
            offered an external search link instead.
            Only this query is sent — never your chat or prompts;
            chat, files, and model stay on this device.
          </p>
          ${phase.phase === 'searching' ? html`
            <p class="status" role="status">Searching…</p>` : ''}
          ${phase.phase === 'error' ? html`
            <p class="error" role="status">
              Search unavailable: ${phase.message}</p>
            ${phase.link ? html`<p><a href=${phase.link}
              target="_blank" rel="noopener noreferrer">Open results
              on ${this.provider === 'wikipedia'
                ? 'Wikipedia' : 'DuckDuckGo'}
              (external site)</a></p>` : ''}` : ''}
          ${phase.phase === 'done'
            ? this.renderResults(phase.results, phase.link)
            : ''}
        </div>` : ''}
    `;
  }
}

customElements.define('webllm-web-search', WebllmWebSearch);
