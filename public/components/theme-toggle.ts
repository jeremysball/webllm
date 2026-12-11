import { LitElement, html } from 'lit';
import type { TemplateResult } from 'lit';

export function bindTheme(button: HTMLButtonElement, root: HTMLElement,
  meta: HTMLMetaElement): void {
  function update(paper: boolean): void {
    button.setAttribute('aria-pressed', String(paper));
    meta.content = paper ? '#f2ecdd' : '#080808';
  }
  update(root.dataset.lwSurface === 'paper');
  button.addEventListener('click', () => {
    const paper = root.dataset.lwSurface !== 'paper';
    root.dataset.lwSurface = paper ? 'paper' : 'ink';
    update(paper);
    try {
      localStorage.setItem('k2-paper', paper ? '1' : '0');
    } catch {
      // The current session still uses the selected surface.
    }
  });
}

class ThemeToggle extends LitElement {
  protected override render(): TemplateResult {
    return html`<slot></slot>`;
  }

  protected override firstUpdated(): void {
    const doc = this.ownerDocument;
    const meta = doc.querySelector('meta[name="theme-color"]');
    const button = this.querySelector('button');
    if (button && meta instanceof HTMLMetaElement) {
      bindTheme(button, doc.documentElement, meta);
    }
  }
}

customElements.define('webllm-theme-toggle', ThemeToggle);
