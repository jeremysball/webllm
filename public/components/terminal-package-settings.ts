import {LitElement, css, html, nothing} from 'lit';
import type {TemplateResult} from 'lit';
import {describeFailure} from './terminal-install-failure.js';
import type {RuntimeDiagnostics} from './runtime-diagnostics.js';
import '@awesome.me/webawesome/dist/components/button/button.js';
import {
  downloadTerminalArchive, openTerminalPackages, terminalArchiveUrl,
  terminalRelease, terminalReleases,
} from './terminal-packages.js';
import type {
  InstalledTerminalPackage, TerminalPackages, TerminalReleaseInfo,
} from './terminal-packages.js';

function selectedArchive(files: File[]): File {
  if (files.length === 1 && files[0]?.size === terminalRelease.archiveBytes) {
    return files[0];
  }
  throw new Error('Select the complete Terminal ZIP file.');
}

// The download button id and the id restored to focus after a download
// attempt must agree, so both come from here. The pinned release keeps
// the short id. A plain version keeps its characters; any other
// character is hex-escaped between underscores, so distinct versions
// (a dotted one and its hyphen twin, say) never share an id and the
// result is always a valid fragment for the `#${id}` focus selector.
export function downloadButtonId(version: string): string {
  if (version === terminalRelease.version) return 'download';
  if (/^[A-Za-z0-9-]+$/.test(version)) return `download-${version}`;
  let encoded = '';
  for (const char of version) {
    encoded += /[A-Za-z0-9-]/.test(char) ? char
      : `_${(char.codePointAt(0) ?? 0).toString(16)}_`;
  }
  return `download-${encoded}`;
}

export class WebllmTerminalPackages extends LitElement {
  static override properties = {
    version: {state: true},
    installed: {state: true},
    pending: {state: true},
    message: {state: true},
    downloadController: {state: true},
    downloadPercent: {state: true},
  };

  static override styles = css`
    :host {
      display: block;
      padding-block-end: .875rem;
    }
    :host([hidden]) { display: none; }
    .actions { display: flex; flex-wrap: wrap; gap: .5rem; }
    .releases {
      list-style: none; margin: .5rem 0; padding: 0;
      display: grid; gap: .5rem;
    }
    .releases li {
      border: 1px solid var(--line); padding: .5rem .75rem;
    }
    .releases p, .releases ul { margin: .25rem 0; }
    p { margin: .5rem 0; overflow-wrap: anywhere }
    p[role=status]:empty { display: none }
    progress { accent-color: var(--accent); vertical-align: middle; }
    summary { min-height: 2.75rem; align-content: center; cursor: pointer }
    wa-button::part(button) {
      min-block-size: 2.75rem;
      padding-inline: .75rem;
      border: 1px solid var(--line);
      border-radius: 0;
      background: var(--control-fill);
      color: var(--text);
      font: inherit;
    }
    .primary::part(button) {
      border-color: var(--send-fill);
      background: var(--send-fill);
      color: var(--send-text);
    }
    wa-button::part(button):focus-visible {
      outline: 2px solid var(--text);
      outline-offset: 2px;
    }
  `;

  declare diagnostics?: RuntimeDiagnostics;

  private declare version: string | null | undefined;
  private declare installed:
    readonly InstalledTerminalPackage[] | undefined;
  private declare pending: boolean;
  private declare message: string;
  private declare downloadController: AbortController | undefined;
  private declare downloadPercent: number;

  constructor() {
    super();
    this.version = undefined;
    this.installed = undefined;
    this.pending = false;
    this.message = '';
    this.downloadPercent = 0;
  }

  refresh(): Promise<void> {
    return this.run('Checking for an installed runtime', 'Check failed',
      () => this.withPackages());
  }

  private async withPackages(
    action?: (packages: TerminalPackages) => Promise<string>,
  ): Promise<string> {
    const packages = await openTerminalPackages();
    try {
      const result = action ? await action(packages) : '';
      this.installed = await packages.list();
      this.version = (await packages.status())?.version ?? null;
      if (action) this.dispatchEvent(new Event('terminal-package-change', {
        bubbles: true, composed: true,
      }));
      return result;
    } finally {
      packages.close();
    }
  }

  private async run(
    pending: string, failure: string,
    action: () => Promise<string>,
    focusId?: string,
  ): Promise<void> {
    if (this.pending) return;
    this.pending = true;
    this.message = `${pending}…`;
    try {
      this.message = await action();
    } catch (error: unknown) {
      const report = describeFailure(failure, error);
      this.message = report.text;
      if (report.stage) {
        this.diagnostics?.installer.fail(report.stage, report.errorClass);
      }
    } finally {
      this.pending = false;
    }
    if (focusId) {
      await this.updateComplete;
      this.restoreFocus(focusId === 'remove' && !this.version
        ? terminalArchiveUrl ? 'download' : 'import' : focusId);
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
    void this.run('Importing Terminal ZIP', 'Import failed',
      () => this.install(selectedArchive(files)), 'import');
  }

  private async install(archive: Blob): Promise<string> {
    const message = await this.withPackages(async packages => {
      const installed = await packages.install(archive);
      return `Installed runtime ${installed.version}.`;
    });
    this.diagnostics?.installer.clear();
    return message;
  }

  private downloadPackage(release?: TerminalReleaseInfo): void {
    const url = terminalArchiveUrl;
    if (!url) return;
    const selected = release ?? terminalReleases.find(
      entry => entry.version === terminalRelease.version);
    // Only the pinned release has a PackagePin, part hashes and an
    // approved distribution directory, so only it may download. A
    // future release needs its own pin before it can be downloadable.
    const selectedVersion = selected?.version ?? '';
    const focusId = downloadButtonId(selectedVersion);
    void this.run('Downloading Terminal ZIP', 'Download or install failed',
      async () => {
        if (!selected || selected.version !== terminalRelease.version ||
            selected.archiveBytes !== terminalRelease.archiveBytes ||
            !selected.downloadable) {
          throw new Error('Terminal release is not an approved download.');
        }
        const controller = new AbortController();
        this.downloadPercent = 0;
        this.downloadController = controller;
        let archive: Blob;
        try {
          const total = selected.archiveBytes;
          archive = await downloadTerminalArchive(url, total, controller.signal,
            received => { this.downloadPercent = Math.floor(
              received / total * 100,
            ); });
        } catch (error: unknown) {
          if (controller.signal.aborted) return 'Download canceled.';
          throw error;
        } finally {
          this.downloadController = undefined;
        }
        this.message = 'Verifying and installing Terminal ZIP…';
        return this.install(archive);
      }, focusId);
  }

  private removePackage(): void {
    const version = this.version;
    if (!version) return;
    void this.run('Removing runtime', 'Remove failed',
      () => this.withPackages(async packages => {
        const removed = await packages.remove(version);
        return removed ? `Removed runtime ${version}.`
          : `Runtime ${version} was already removed.`;
      }), 'remove');
  }

  private renderRelease(release: TerminalReleaseInfo): TemplateResult {
    const entry = this.installed?.find(
      pkg => pkg.version === release.version);
    const state = this.installed === undefined ? nothing
      : entry?.active ? 'Active' : entry ? 'Installed' : 'Not installed';
    const downloadId = downloadButtonId(release.version);
    return html`
      <li>
        <p><strong>${release.version}</strong>
          ${state === nothing ? nothing : html`· ${state}`}</p>
        <p>${release.summary}</p>
        <p>What is different:</p>
        <ul>${release.changes.map(change => html`<li>${change}</li>`)}</ul>
        <p>${Math.round(release.archiveBytes / 1024 ** 2)} MiB download</p>
        ${release.downloadable && terminalArchiveUrl ? html`
          <wa-button id=${downloadId} class="primary"
            ?disabled=${this.pending}
            @click=${() => { this.downloadPackage(release); }}>
            Download and install ${release.version} from GitHub
          </wa-button>` : nothing}
      </li>`;
  }

  protected override render(): TemplateResult {
    const status = this.version === undefined ? 'Installed version not known.'
      : this.version === null ? 'No Terminal runtime installed.'
      : `Installed runtime: ${this.version}`;
    return html`
      <p>${status}</p>
      <ul class="releases">
        ${terminalReleases.map(release => this.renderRelease(release))}
      </ul>
      <div class="actions">
        <wa-button id="import" class=${terminalArchiveUrl ? '' : 'primary'}
          ?disabled=${this.pending}
          @click=${() => { this.chooseFile(); }}>Import Terminal ZIP</wa-button>
        ${this.version ? html`
          <wa-button id="remove" ?disabled=${this.pending}
            @click=${() => { this.removePackage(); }}>
            Remove ${this.version}
          </wa-button>
        ` : nothing}
        ${this.downloadController ? html`
          <wa-button id="cancel-download"
            @click=${() => { this.downloadController?.abort(); }}>
            Cancel download
          </wa-button>
        ` : nothing}
      </div>
      <input type="file" hidden
        accept=".zip,application/zip"
        @change=${(event: Event) => { this.importFile(event); }}
        @cancel=${() => { this.restoreFocus('import'); }}>
      ${this.downloadController ? html`
        <p><progress max="100" .value=${this.downloadPercent}
          aria-label="Terminal ZIP download"></progress>
          <span aria-hidden="true">${this.downloadPercent}%</span></p>
      ` : nothing}
      <p role="status" aria-live="polite" aria-atomic="true">${this.message}</p>
      <details><summary>About importing</summary>
        <p>Terminal files are hosted on GitHub. Use the download button,
          or import one complete Terminal ZIP file.</p>
        <p>Importing or removing the Terminal runtime does not change
          your models or project files.</p>
      </details>
    `;
  }
}

customElements.define('webllm-terminal-packages', WebllmTerminalPackages);
