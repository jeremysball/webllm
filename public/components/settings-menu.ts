import { LitElement, css, html } from 'lit';
import type { TemplateResult } from 'lit';
import { WebllmTerminalPackages } from './terminal-package-settings.js';
import '@awesome.me/webawesome/dist/components/button/button.js';
import '@awesome.me/webawesome/dist/components/tab-group/tab-group.js';

function move(id: string, destination: string): void {
  const element = document.getElementById(id);
  const mount = document.getElementById(destination);
  if (element && mount && element.parentElement !== mount) {
    mount.append(element);
  }
}

function restorePreparation(): void {
  const feedback = document.getElementById('prepare-feedback');
  const home = feedback?.dataset.preparationHome;
  const terminal = document.getElementById('terminal-panel');
  const visible = home === 'chat-prepare-feedback' ? terminal?.hidden
    : home === 'terminal-prepare-feedback' && terminal && !terminal.hidden;
  move('prepare-feedback', home && visible ? home : 'prepare-feedback-home');
}

function trapTab(event: KeyboardEvent, dialog: HTMLDialogElement,
  close: HTMLElement, title: HTMLElement): void {
  if (event.key !== 'Tab' || event.defaultPrevented) return;
  if (event.shiftKey && event.target !== close && event.target !== title) {
    return;
  }
  if (!event.shiftKey && event.target === close) return;

  const controls = dialog.querySelectorAll<HTMLElement>(
    'summary, button, input, select, a[href], wa-button, ' +
    'webllm-terminal-packages',
  );
  for (let i = controls.length - 1; i >= 0; i--) {
    const control = controls[i];
    const last = control instanceof WebllmTerminalPackages
      ? control.shadowRoot?.querySelector('summary') : control;
    if (!last || last.matches(':disabled') || last.closest('[inert]') ||
      !last.checkVisibility({ visibilityProperty: true })) continue;
    if (event.shiftKey || event.composedPath().includes(last)) {
      event.preventDefault();
      (event.shiftKey ? last : close).focus();
    }
    return;
  }
}

class SettingsMenu extends LitElement {
  static override styles = css`
    details { position: relative }
    summary {
      display: flex;
      align-items: center;
      gap: .375rem;
      min-height: 2.75rem;
      padding-inline: .625rem;
      color: var(--muted);
      font-size: .875rem;
      list-style: none;
      cursor: pointer;
    }
    summary::-webkit-details-marker { display: none }
    summary::after {
      content: '';
      width: .375rem;
      height: .375rem;
      border: solid currentColor;
      border-width: 0 1px 1px 0;
      transform: translateY(-.1rem) rotate(45deg);
    }
    summary:focus-visible {
      outline: 2px solid var(--text);
      outline-offset: 2px;
    }
    details[open] > summary { color: var(--text) }
    .options {
      position: absolute;
      z-index: 2;
      inset-block-start: 100%;
      inset-inline-end: 0;
      min-width: 8rem;
      border: 1px solid var(--line);
      background: var(--surface);
    }
    ::slotted(button) { width: 100%; background: transparent }
  `;

  protected override render(): TemplateResult {
    return html`<details @focusout=${this.dismissOnBlur}
      @keydown=${this.dismissOnEscape}>
      <summary>Menu</summary>
      <div class="options"><slot></slot></div>
    </details>`;
  }

  private readonly dismissOnBlur = (event: FocusEvent): void => {
    const menu = event.currentTarget;
    const next = event.relatedTarget;
    if (menu instanceof HTMLDetailsElement &&
      !(next instanceof Node && (menu.contains(next) || this.contains(next)))) {
      menu.open = false;
    }
  };

  private readonly dismissOnEscape = (event: KeyboardEvent): void => {
    const menu = event.currentTarget;
    if (event.key === 'Escape' && menu instanceof HTMLDetailsElement &&
      menu.open) {
      event.preventDefault();
      menu.open = false;
      menu.querySelector('summary')?.focus();
    }
  };

  protected override firstUpdated(): void {
    const menu = this.renderRoot.querySelector('details');
    const opener = menu?.querySelector('summary');
    const item = this.querySelector('button');
    const dialog = document.querySelector('#settings-dialog');
    if (!(dialog instanceof HTMLDialogElement)) return;
    const title = dialog.querySelector('h2');
    const close = dialog.querySelector('wa-button');
    if (!menu || !opener || !item || !title || !close) return;

    const tabs = dialog.querySelector('wa-tab-group');
    const modelSettings = dialog.querySelector('#model-settings');
    const packageSettings = dialog.querySelector('#terminal-packages-panel');
    const packageTrigger =
      document.querySelector('#terminal-packages-settings');
    const packages = dialog.querySelector('webllm-terminal-packages');
    let returnFocus: HTMLElement = opener;
    const placePreparation = (): void => {
      const expanded = modelSettings instanceof HTMLDetailsElement &&
        modelSettings.open;
      const slot = dialog.hasAttribute('data-packages-only')
        ? 'package-notices' : expanded ? 'settings-prepare-feedback'
          : 'settings-prepare-fallback';
      if (dialog.open) move('prepare-feedback', slot);
      else restorePreparation();
    };
    modelSettings?.addEventListener('toggle', placePreparation);
    const openSettings = (intent: 'full' | 'packages' = 'full'): void => {
      if (dialog.open) return;
      menu.open = false;
      const scoped = intent === 'packages';
      returnFocus = scoped && packageTrigger instanceof HTMLElement
        ? packageTrigger : opener;
      dialog.toggleAttribute('data-packages-only', scoped);
      title.textContent = scoped ? 'Terminal installer' : 'Settings';
      if (modelSettings instanceof HTMLDetailsElement) {
        modelSettings.open = !scoped;
      }
      if (scoped && packageSettings instanceof HTMLDetailsElement) {
        packageSettings.open = true;
      }
      move('app-notices', scoped ? 'package-notices' : 'settings-app-notices');
      dialog.showModal();
      placePreparation();
      const target = scoped
        ? packageSettings?.querySelector('summary') : title;
      target?.focus({preventScroll: true});
      dialog.querySelector('.settings-body')?.scrollTo(0, 0);
      if (packages instanceof WebllmTerminalPackages) void packages.refresh();
    };
    this.addEventListener('click', (event): void => {
      if (event.target === item) openSettings();
    });
    if (packageTrigger instanceof HTMLElement) {
      packageTrigger.addEventListener('click', (): void => {
        openSettings('packages');
      });
    }
    const modelSwitch = document.getElementById('model-switch');
    modelSwitch?.addEventListener('click', (): void => {
      openSettings();
      returnFocus = modelSwitch;
    });
    const revealByHash = (): void => {
      if (location.hash === '#model-settings') openSettings();
    };
    window.addEventListener('hashchange', revealByHash);
    revealByHash();
    close.addEventListener('click', (): void => { dialog.close(); });
    dialog.addEventListener('close', (): void => {
      if (tabs) tabs.active = 'general';
      restorePreparation();
      move('app-notices', 'app-notice-home');
      if (returnFocus === packageTrigger && returnFocus.hidden) {
        document.getElementById('terminal-start')?.focus({preventScroll: true});
      } else {
        returnFocus.focus({preventScroll: true});
      }
    });
    dialog.addEventListener('keydown', (event): void => {
      trapTab(event, dialog, close, title);
    });
  }
}

customElements.define('webllm-settings-menu', SettingsMenu);
