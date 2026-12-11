import {LitElement, css, html, nothing} from 'lit';
import type {TemplateResult} from 'lit';
import '@awesome.me/webawesome/dist/components/button/button.js';
import {openTerminalPackages, terminalRelease} from './terminal-packages.js';
import type {TerminalPackages} from './terminal-packages.js';

// The released Drive copies use distinct sizes, independent of file names.
const partOneBytes = 96_000_000;

function selectedArchive(files: File[]): File {
  if (files.length === 1 && files[0]?.size === terminalRelease.archiveBytes) {
    return files[0];
  }
  const first = files.find(file => file.size === partOneBytes);
  const secondBytes = terminalRelease.archiveBytes - partOneBytes;
  const second = files.find(file => file.size === secondBytes);
  if (files.length !== 2 || !first || !second) {
    throw new Error('Select the complete ZIP or both matching package parts.');
  }
  // File composes Blob chunks; the installer still verifies the full ZIP hash.
  return new File([first, second], 'webllm-terminal.zip');
}

export class WebllmTerminalPackages extends LitElement {
  static override properties = {
    version: {state: true},
    pending: {state: true},
    message: {state: true},
  };

  static override styles = css`
    :host {
      display: block;
      padding-block-end: .875rem;
    }
    :host([hidden]) { display: none; }
    .actions { display: flex; flex-wrap: wrap; gap: .5rem; }
    p { margin: .5rem 0; overflow-wrap: anywhere }
    p[role=status]:empty { display: none }
    wa-button::part(button) {
      min-block-size: 2.75rem;
      padding-inline: .75rem;
      border: 1px solid var(--line);
      border-radius: 0;
      background: var(--control-fill);
      color: var(--text);
      font: inherit;
    }
    #import::part(button) {
      border-color: var(--send-fill);
      background: var(--send-fill);
      color: var(--send-text);
    }
    wa-button::part(button):focus-visible {
      outline: 2px solid var(--text);
      outline-offset: 2px;
    }
  `;

  private declare version: string | null | undefined;
  private declare pending: boolean;
  private declare message: string;

  constructor() {
    super();
    this.version = undefined;
    this.pending = false;
    this.message = '';
  }

  override connectedCallback(): void {
    super.connectedCallback();
    void this.refresh();
  }

  // Call when reopening settings without reconnecting this element.
  refresh(): Promise<void> {
    return this.run('Checking for an installed runtime', 'Check failed');
  }

  private async run(
    pending: string, failure: string,
    action?: (packages: TerminalPackages) => Promise<string>,
    focusId?: string,
  ): Promise<void> {
    if (this.pending) return;
    this.pending = true;
    this.message = `${pending}…`;
    let packages: TerminalPackages | undefined;
    try {
      packages = await openTerminalPackages();
      const result = action ? await action(packages) : '';
      this.version = (await packages.status())?.version ?? null;
      this.message = result;
    } catch (error: unknown) {
      const detail = error instanceof Error ? error.message : 'Try again.';
      this.message = `${failure}: ${detail}`;
    } finally {
      packages?.close();
      this.pending = false;
    }
    if (focusId) {
      await this.updateComplete;
      this.restoreFocus(focusId === 'remove' && !this.version
        ? 'import' : focusId);
    }
  }

  private restoreFocus(id: string): void {
    if (!this.isConnected) return;
    const root = this.getRootNode();
    const active = root instanceof ShadowRoot || root instanceof Document
      ? root.activeElement : null;
    if (active && active !== this && active !== this.ownerDocument.body) return;
    this.renderRoot.querySelector<HTMLElement>(`#${id}`)?.focus();
  }

  private chooseFile(): void {
    if (!this.pending) this.renderRoot.querySelector('input')?.click();
  }

  private importFile(event: Event): void {
    const input = event.currentTarget;
    if (!(input instanceof HTMLInputElement)) return;
    const files = Array.from(input.files ?? []);
    input.value = '';
    if (files.length === 0) {
      this.restoreFocus('import');
      return;
    }
    void this.run('Importing Terminal ZIP', 'Import failed', async packages => {
      const installed = await packages.install(selectedArchive(files));
      return `Installed runtime ${installed.version}.`;
    }, 'import');
  }

  private removePackage(): void {
    const version = this.version;
    if (!version) return;
    void this.run('Removing runtime', 'Remove failed', async packages => {
      const removed = await packages.remove(version);
      return removed ? `Removed runtime ${version}.`
        : `Runtime ${version} was already removed.`;
    }, 'remove');
  }

  protected override render(): TemplateResult {
    const status = this.version === undefined ? 'Installed version not known.'
      : this.version === null ? 'No Terminal runtime installed.'
      : `Installed runtime: ${this.version}`;
    return html`
      <p>Model files are managed separately. Importing or removing the
        Terminal runtime does not change your project files.</p>
      <p>Choose one complete ZIP, or download both Terminal package parts
        and select them together. Keep them as separate files.</p>
      <p>${status}</p>
      <div class="actions">
        <wa-button id="import" ?disabled=${this.pending}
          @click=${() => { this.chooseFile(); }}>Import Terminal ZIP</wa-button>
        ${this.version ? html`
          <wa-button id="remove" ?disabled=${this.pending}
            @click=${() => { this.removePackage(); }}>
            Remove ${this.version}
          </wa-button>
        ` : nothing}
      </div>
      <input type="file" hidden multiple
        accept=".zip,.bin,application/zip"
        @change=${(event: Event) => { this.importFile(event); }}
        @cancel=${() => { this.restoreFocus('import'); }}>
      <p role="status" aria-live="polite" aria-atomic="true">${this.message}</p>
    `;
  }
}

customElements.define('webllm-terminal-packages', WebllmTerminalPackages);
