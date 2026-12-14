import { LitElement, html } from 'lit';
import type { TemplateResult } from 'lit';
import { live } from 'lit/directives/live.js';
import { styleMap } from 'lit/directives/style-map.js';
import '@awesome.me/webawesome/dist/components/button/button.js';
import WaRadioGroup from
  '@awesome.me/webawesome/dist/components/radio-group/radio-group.js';
import WaSelect from '@awesome.me/webawesome/dist/components/select/select.js';
import {
  isReadingFont, readingFonts, readReadingFont, saveReadingFont,
} from './reading-font-pref.js';
import type { ReadingFont } from './reading-font-pref.js';
import { readOffhandFont, saveOffhandFont } from './offhand-font-pref.js';
import type { OffhandFont } from './offhand-font-pref.js';

import {
  isMonoFont, monoFamilies, readMonoFont, saveMonoFont,
} from './mono-font-pref.js';
import type { MonoFont } from './mono-font-pref.js';
import { optionalFont, optionalFonts } from './typography-catalog.js';
import type { FontFile, OptionalFont } from './typography-catalog.js';
import { TypographyDownloads } from './typography-download.js';

import './download-progress.js';
import type { DownloadProgressState } from './download-progress.js';

const allOptionalFonts: readonly OptionalFont[] = Object.values(optionalFonts);
const optionalCacheName = 'webllm-typography-v1';

function labelStyle(family: string | undefined): Record<string, string> {
  return {
    '--typography-label-font': family
      ? `"${family}", var(--reading)` : 'var(--reading)',
  };
}

function readingLabelFamily(choice: string, label: string): string {
  return choice === 'public-sans' ? 'Public Sans' : label;
}

const publicSansZip =
  'https://github.com/uswds/public-sans/releases/download/v2.001/' +
  'public-sans-v2.001.zip';

class WebllmReadingFont extends LitElement {
  private choice: ReadingFont = readReadingFont();
  private mono: MonoFont = readMonoFont();
  private offhand: OffhandFont = readOffhandFont();
  private readonly installed = new Set<OptionalFont>();
  private restoring: Promise<void> | undefined;
  private controller: AbortController | undefined;
  private progress: DownloadProgressState = { phase: 'idle' };

  override connectedCallback(): void {
    super.connectedCallback();
    document.fonts.addEventListener('loadingdone', this.fontsLoaded);
    this.applyFont();
    this.applyOffhand();
  }

  override disconnectedCallback(): void {
    document.fonts.removeEventListener('loadingdone', this.fontsLoaded);
    super.disconnectedCallback();
  }

  private readonly fontsLoaded = (): void => { this.requestUpdate(); };

  private readonly showReading = (): void => {
    void this.loadBundledLabels(Object.entries(readingFonts));
  };

  private readonly showMono = (): void => {
    void this.loadBundledLabels(Object.entries(monoFamilies));
  };

  private async loadBundledLabels(
    choices: readonly (readonly [string, string])[],
  ): Promise<void> {
    const loaded = this.previewFamilies();
    for (const [choice, label] of choices) {
      if (choice === 'system' || optionalFont(choice)) continue;
      const family = readingLabelFamily(choice, label);
      if (loaded.has(family)) continue;
      try {
        await document.fonts.load(`400 1em "${family}"`, label);
        this.requestUpdate();
      } catch {
        // Unavailable bundled faces keep their System preview.
      }
    }
  }

  protected override firstUpdated(): void {
    this.applyMonoFont();
    this.restoring = this.restoreCachedFonts();
  }

  protected override createRenderRoot(): HTMLElement {
    return this;
  }

  private usable<T extends ReadingFont | MonoFont>(choice: T): T | 'system' {
    const font = optionalFont(choice);
    return font && !this.installed.has(font) ? 'system' : choice;
  }

  private async openDownloads(): Promise<TypographyDownloads> {
    return new TypographyDownloads(
      new URL(document.baseURI), await caches.open(optionalCacheName),
    );
  }

  private async restoreCachedFonts(
    fonts = allOptionalFonts, downloads?: TypographyDownloads,
  ): Promise<void> {
    try {
      const store = downloads ?? await this.openDownloads();
      for (const font of fonts) {
        if (this.installed.has(font)) continue;
        try {
          await this.installFont(font, file => store.read(file));
        } catch {
          // An unreadable face must not block other cached fonts.
        }
      }
    } catch {
      // CacheStorage may be blocked. Keep the safe choices available.
    }
  }

  private async installFont(
    font: OptionalFont,
    read: (file: FontFile) => Promise<ArrayBuffer | undefined>,
  ): Promise<void> {
    if (this.installed.has(font)) return;
    const faces: FontFace[] = [];
    for (const file of font.files) {
      const bytes = await read(file);
      if (!bytes) return;
      const face = new FontFace(font.family, bytes, {
        weight: file.weight, style: file.style,
      });
      faces.push(await face.load());
    }
    for (const face of faces) document.fonts.add(face);
    this.installed.add(font);
    this.applyFont();
    this.applyMonoFont();
    this.requestUpdate();
  }

  private previewFamilies(): ReadonlySet<string> {
    const families = new Set<string>();
    document.fonts.forEach(face => {
      if (face.status === 'loaded' && face.style === 'normal' &&
          (face.weight === '400' || face.weight === 'normal')) {
        families.add(face.family.replace(/^["']|["']$/g, ''));
      }
    });
    for (const { family } of this.installed) families.add(family);
    return families;
  }

  private chooseFont(choice: ReadingFont | MonoFont, save: () => void): void {
    if (this.controller) return;
    const font = optionalFont(choice);
    if (font && !this.installed.has(font)) {
      void this.download([font], font.family, save);
    } else {
      save();
      this.requestUpdate();
    }
  }

  private readonly downloadAll = (): void => {
    void this.download(allOptionalFonts, 'Optional fonts');
  };

  private readonly cancelDownload = (): void => { this.controller?.abort(); };

  private reportProgress(progress: DownloadProgressState): void {
    this.progress = progress;
    this.requestUpdate();
  }

  private async download(
    fonts: readonly OptionalFont[], label: string, save?: () => void,
  ): Promise<void> {
    if (this.controller) return;
    const controller = new AbortController();
    const { signal } = controller;
    let downloads: TypographyDownloads | undefined;
    this.controller = controller;
    this.reportProgress({ phase: 'waiting', label, cancellable: true });
    try {
      await this.restoring;
      signal.throwIfAborted();
      downloads = await this.openDownloads();
      const files = await downloads.download(
        fonts.flatMap(font => font.files), signal, (received, total) => {
          this.reportProgress({
            phase: 'downloading', label, received, total, cancellable: true,
          });
        },
      );
      for (const font of fonts) {
        signal.throwIfAborted();
        await this.installFont(font, file => Promise.resolve(files.get(file)));
      }
      signal.throwIfAborted();
      save?.();
      this.reportProgress({ phase: 'done', label: `${label} ready` });
    } catch {
      if (downloads) await this.restoreCachedFonts(fonts, downloads);
      this.reportProgress(signal.aborted ? { phase: 'idle' } : {
        phase: 'error', label: `Could not save ${label}. Try again.`,
      });
    } finally {
      this.controller = undefined;
      this.requestUpdate();
    }
  }

  private applyFont(): void {
    const root = document.documentElement;
    const choice = this.usable(this.choice);
    if (choice === 'system') delete root.dataset.readingFont;
    else root.dataset.readingFont = choice;
  }

  private readonly changeFont = (event: Event): void => {
    if (!(event.currentTarget instanceof WaSelect)) return;
    const choice = event.currentTarget.value;
    if (!isReadingFont(choice)) return;
    this.chooseFont(choice, () => {
      this.choice = choice;
      saveReadingFont(choice);
      this.applyFont();
    });
  };

  private applyMonoFont(): void {
    const { dataset } = document.documentElement;
    const choice = this.usable(this.mono);
    if (choice === 'system') delete dataset.monoFont;
    else dataset.monoFont = choice;
  }

  private readonly changeMonoFont = (event: Event): void => {
    if (!(event.currentTarget instanceof WaSelect)) return;
    const choice = event.currentTarget.value;
    if (!isMonoFont(choice)) return;
    this.chooseFont(choice, () => {
      this.mono = choice;
      saveMonoFont(choice);
      this.applyMonoFont();
    });
  };

  private applyOffhand(): void {
    const root = document.documentElement;
    if (this.offhand === 'small-hint') root.dataset.offhandFont = this.offhand;
    else delete root.dataset.offhandFont;
  }

  private readonly changeOffhand = (event: Event): void => {
    if (!(event.currentTarget instanceof WaRadioGroup)) return;
    const choice = event.currentTarget.value;
    if (choice !== 'regular' && choice !== 'small-hint') return;
    this.offhand = choice;
    saveOffhandFont(choice);
    this.applyOffhand();
  };

  protected override render(): TemplateResult {
    const reading = this.usable(this.choice);
    const mono = this.usable(this.mono);
    const busy = this.controller !== undefined;
    const families = this.previewFamilies();
    const style = (family: string) =>
      styleMap(labelStyle(families.has(family) ? family : undefined));
    const readingLabel = readingLabelFamily(reading, readingFonts[reading]);
    const monoLabel = mono === 'system' ? 'System' : monoFamilies[mono];
    return html`
      <style>
        @font-face {
          font-family: "IBM Plex Sans";
          src: url(
      "./fonts/ibm-plex-sans-1.3.6/IBMPlexSans-Regular-Latin1.woff2"
          )
            format("woff2");
          font-weight: 400;
          font-display: swap;
        }
        @font-face {
          font-family: "IBM Plex Sans";
          src: url("./fonts/ibm-plex-sans-1.3.6/IBMPlexSans-Bold-Latin1.woff2")
            format("woff2");
          font-weight: 700;
          font-display: swap;
        }
        @font-face {
          font-family: "IBM Plex Sans";
          src: url(
      "./fonts/ibm-plex-sans-1.3.6/IBMPlexSans-Italic-Latin1.woff2"
          )
            format("woff2");
          font-style: italic;
          font-weight: 400;
          font-display: swap;
        }
        @font-face {
          font-family: "IBM Plex Sans";
          src:
            url(
      "./fonts/ibm-plex-sans-1.3.6/IBMPlexSans-BoldItalic-Latin1.woff2"
          )
            format("woff2");
          font-style: italic;
          font-weight: 700;
          font-display: swap;
        }
        @font-face {
          font-family: "Source Sans 3";
          src: url("./fonts/source-sans-3-3.052R/SourceSans3-Regular.ttf.woff2")
            format("woff2");
          font-weight: 400;
          font-display: swap;
        }
        @font-face {
          font-family: "Atkinson Hyperlegible Next";
          src:
            url(
      "./fonts/atkinson-next-7925f50/AtkinsonHyperlegibleNext-Regular.woff2"
          )
            format("woff2");
          font-weight: 400;
          font-display: swap;
        }
        @font-face {
          font-family: "IBM Plex Mono";
          src: url("./fonts/ibm-plex-mono-2.5.0/IBMPlexMono-Regular.woff2")
            format("woff2");
          font-weight: 400;
          font-display: swap;
        }
        @font-face {
          font-family: "IBM Plex Mono";
          src: url("./fonts/ibm-plex-mono-2.5.0/IBMPlexMono-Bold.woff2")
            format("woff2");
          font-weight: 700;
          font-display: swap;
        }
        @font-face {
          font-family: "JetBrains Mono";
          src: url("./fonts/jetbrains-mono-2.304/JetBrainsMono-Regular.woff2")
            format("woff2");
          font-weight: 400;
          font-display: swap;
        }
        @font-face {
          font-family: "JetBrains Mono";
          src: url("./fonts/jetbrains-mono-2.304/JetBrainsMono-Bold.woff2")
            format("woff2");
          font-weight: 700;
          font-display: swap;
        }
        :root[data-reading-font="ibm-plex-sans"] .reading-prose {
          font-family: "IBM Plex Sans", var(--reading);
        }
        :root[data-reading-font="source-sans-3"] .reading-prose {
          font-family: "Source Sans 3", var(--reading);
          font-synthesis: weight style;
        }
        :root[data-reading-font="atkinson-next"] .reading-prose {
          font-family: "Atkinson Hyperlegible Next", var(--reading);
          font-synthesis: weight style;
        }
        :root[data-mono-font="ibm-plex-mono"] {
          --mono: "IBM Plex Mono", ui-monospace, monospace;
        }
        :root[data-mono-font="jetbrains-mono"] {
          --mono: "JetBrains Mono", ui-monospace, monospace;
        }
        :root[data-reading-font="lexend"] .reading-prose {
          font-family: "Lexend", var(--reading);
        }
        :root[data-reading-font="newsreader"] .reading-prose {
          font-family: "Newsreader", var(--reading);
        }
        :root[data-mono-font="inconsolata"] {
          --mono: "Inconsolata", ui-monospace, monospace;
        }
        :root[data-mono-font="cascadia-mono"] {
          --mono: "Cascadia Mono", ui-monospace, monospace;
        }
        webllm-reading-font wa-select {
          --wa-font-family-body: var(--reading);
          --wa-form-control-border-radius: 0;
          --wa-form-control-border-color: var(--muted);
          --wa-form-control-background-color: var(--control-fill);
          --wa-form-control-value-color: var(--text);
          --wa-focus-ring: var(--lw-outline) solid var(--lw-focus);
          --wa-focus-ring-offset: var(--lw-outline-offset);
          --wa-form-control-padding-inline: 12px;
        }
        webllm-reading-font wa-select::part(display-input),
        webllm-reading-font wa-option::part(label) {
          font-family: var(--typography-label-font, var(--reading));
          font-weight: 400;
        }
        webllm-reading-font wa-option::part(label) {
          padding-inline-start: 12px;
        }
        :root:not([data-reading-font="public-sans"]) .public-sans-download {
          display: none;
        }
        @font-face {
          font-family: "Offhand Small Hint";
          src: url("./fonts/offhand-small-hint/OffhandSmallHint-Regular.woff2")
            format("woff2");
          font-weight: 400;
          font-display: swap;
        }
        :root[data-offhand-font="small-hint"] :is(
          #chat-heading, #settings-title, .settings-panel > summary,
          .offhand-heading-sample
        ) {
          --lw-font-copy: "Offhand Small Hint", "Offhand", "Courier New",
            monospace;
        }
        .offhand-heading-sample {
          font: 400 1.0625rem/1.4 var(--lw-font-copy);
        }
      </style>
      <wa-select label="Reading" size="s" .value=${live(reading)}
        .disabled=${busy} style=${style(readingLabel)}
        @wa-show=${this.showReading} @change=${this.changeFont}>
        ${Object.entries(readingFonts).map(([value, label]) =>
          html`<wa-option value=${value}
            style=${style(readingLabelFamily(value, label))}>
            ${label}</wa-option>`)}
      </wa-select>
      <p><span class="reading-prose">Follow the river to the <b>blue
        bridge</b>. The <em>last mile</em> is open to the wind.</span></p>
      <wa-select label="Code / Terminal" size="s" .value=${live(mono)}
        .disabled=${busy} style=${style(monoLabel)}
        @wa-show=${this.showMono} @change=${this.changeMonoFont}>
        <wa-option value="system" style=${style('System')}>System</wa-option>
        ${Object.entries(monoFamilies).map(([value, label]) =>
          html`<wa-option value=${value} style=${style(label)}>
            ${label}</wa-option>`)}
      </wa-select>
      <p><code class="typography-code-sample">printf '%s\\n' '0/O 1/l'
      </code></p>
      <p class="hint">
        Source Sans 3 and Atkinson Hyperlegible Next include regular only.
        Bold and italic are synthesized.
        Optional fonts are downloaded only when you choose them or Download
        all. Saved fonts are available offline.
        <a href="./fonts/PROVENANCE.txt">Font sources and licenses</a>
        <a class="public-sans-download" href=${publicSansZip}
          target="_blank" rel="noopener noreferrer">Public Sans 2.001 ZIP</a>
      </p>
      <wa-button size="s" .disabled=${busy} @click=${this.downloadAll}>
        Download all optional fonts
      </wa-button>
      <webllm-download-progress .state=${this.progress}
        @download-cancel=${this.cancelDownload}>
      </webllm-download-progress>
      <wa-radio-group label="Offhand heading font" orientation="horizontal"
        hint="Experimental. Same outlines and spacing."
        .value=${this.offhand} @change=${this.changeOffhand}>
        <wa-radio value="regular">Offhand Regular v0.4 (default)</wa-radio>
        <wa-radio value="small-hint">Offhand Small Hint v0.1</wa-radio>
      </wa-radio-group>
      <p class="offhand-heading-sample">Heading sample: Device diagnostics</p>
    `;
  }
}

customElements.define('webllm-reading-font', WebllmReadingFont);
