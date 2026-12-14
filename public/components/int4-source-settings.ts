import {LitElement, html} from 'lit';
import type {TemplateResult} from 'lit';
import '@awesome.me/webawesome/dist/components/button/button.js';
import {
  readInt4PackSource, saveInt4PackSource,
} from './int4-pack-preference.js';

type PackSource = ReturnType<typeof readInt4PackSource>['preference'];

class Int4SourceSettings extends LitElement {
  static override properties = {
    preference: {state: true},
    message: {state: true},
  };

  private declare preference: PackSource;
  private declare message: string;

  protected override createRenderRoot(): HTMLElement {
    return this;
  }

  override connectedCallback(): void {
    super.connectedCallback();
    const result = readInt4PackSource();
    this.preference = result.preference;
    this.message = result.message;
  }

  private readonly save = (event: SubmitEvent): void => {
    event.preventDefault();
    const form = event.currentTarget;
    if (!(form instanceof HTMLFormElement)) return;
    const result = saveInt4PackSource(new FormData(form));
    if (result.preference) {
      this.preference = result.preference;
      this.dispatchEvent(new Event('pack-source-saved', {bubbles: true}));
    }
    this.message = result.message;
  };

  protected override render(): TemplateResult {
    const kind = this.preference?.kind ?? 'github';
    const prefix = this.preference?.kind === 'https'
      ? this.preference.prefix : '';
    const active = this.preference?.kind === 'https' ? prefix
      : this.preference ? 'GitHub (pinned release)' : 'None; save a source';
    return html`
      <form class="app-controls" @submit=${this.save}>
        <p class="hint">Selected source: ${active}</p>
        <p class="hint">
          Prepare model reuses a complete saved pack before checking the source.
          Mirrors must serve the pinned manifests and original files.
          Failed downloads never switch sources or start conversion.
        </p>
        <label>Prepacked INT4 source
          <select name="source">
            <option value="github" ?selected=${kind === 'github'}>
              Automatic (pinned GitHub release)</option>
            <option value="https" ?selected=${kind === 'https'}>
              Approved HTTPS mirror</option>
          </select>
        </label>
        <label>Public HTTPS directory (mirror only; must allow CORS)
          <input name="prefix" inputmode="url" autocomplete="off"
            spellcheck="false" placeholder="https://models.example/int4/"
            .value=${prefix}>
        </label>
        <wa-button type="submit">Save INT4 source</wa-button>
        <p class="hint" role="status">${this.message}</p>
      </form>
    `;
  }
}

customElements.define('webllm-int4-source-settings', Int4SourceSettings);
