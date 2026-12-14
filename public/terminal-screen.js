import { Terminal } from '../vendor/xterm/xterm.mjs';
import { FitAddon } from '../vendor/xterm/addon-fit.mjs';
import { isMonoFont, monoFamilies } from './components/mono-font-pref.js';

const systemMono = 'ui-monospace, SFMono-Regular, Consolas, monospace';

let symbols;
function loadTerminalSymbols() {
  if (!symbols) {
    const url = new URL('fonts/nerd-symbols-3.4.0/SymbolsNerdFontMono-Regular.woff2',
      document.baseURI);
    const face = new FontFace('Symbols Nerd Font Mono', `url("${url}") format("woff2")`);
    symbols = face.load().then(loaded => {
      document.fonts.add(loaded);
      return true;
    }).catch(() => {
      symbols = undefined;
      return false;
    });
  }
  return symbols;
}

export function createTerminalScreen(host, {onLeave} = {}) {
  const terminal = new Terminal({
    fontFamily: systemMono,
    fontSize: 13, lineHeight: 1.18, cursorBlink: false,
    scrollback: 1800, disableStdin: true, screenReaderMode: true,
    allowProposedApi: false,
    // Never navigate the parent app from guest-generated escape sequences.
    linkHandler: { activate() {} },
  });
  const fit = new FitAddon();
  terminal.loadAddon(fit);
  terminal.open(host);
  terminal.textarea?.setAttribute('aria-label', 'Terminal input');
  let session;
  let closed = false;
  const viewport = new ResizeObserver(() => { if (host.clientWidth && host.clientHeight) fit.fit(); });
  viewport.observe(host);
  const themeObserver = new MutationObserver(updateTheme);
  themeObserver.observe(document.documentElement,{attributes:true,attributeFilter:['data-lw-surface']});
  updateTheme();
  function updateTheme() {
    const palette = getComputedStyle(host);
    terminal.options.theme = {
      foreground: palette.getPropertyValue('--text').trim(),
      background: palette.getPropertyValue('--surface').trim(),
      cursor: palette.getPropertyValue('--text').trim(),
      selectionBackground: palette.getPropertyValue('--terminal-selection').trim(),
    };
  }
  terminal.onData(data => { if (!closed) session?.write(data); });
  terminal.onResize(({cols,rows}) => { if (!closed) session?.resize(cols,rows); });
  terminal.attachCustomKeyEventHandler(event => {
    if (event.type === 'keydown' && event.shiftKey && event.key === 'Escape' && onLeave) {
      event.preventDefault();
      onLeave();
      return false;
    }
    return true;
  });
  fit.fit();
  const root = document.documentElement;
  let fontRequest = 0;
  const monoObserver = new MutationObserver(updateMono);
  monoObserver.observe(root, {
    attributes: true, attributeFilter: ['data-mono-font'],
  });
  void updateMono();

  async function updateMono() {
    const request = ++fontRequest;
    const choice = root.dataset.monoFont;
    const icons = await loadTerminalSymbols();
    let stack = systemMono;
    if (isMonoFont(choice) && choice !== 'system') {
      const family = `"${monoFamilies[choice]}"`;
      try {
        const faces = await Promise.all([400, 700].map(weight =>
          document.fonts.load(`${weight} ${terminal.options.fontSize}px ${family}`)));
        if (faces.every(matches => matches.length)) {
          stack = `${family}, ${systemMono}`;
        }
      } catch {
        // Leave the text on system mono and still load terminal icons.
      }
    }
    if (icons) stack = `"Symbols Nerd Font Mono", ${stack}`;
    if (closed || request !== fontRequest || choice !== root.dataset.monoFont ||
        terminal.options.fontFamily === stack) return;
    // xterm measures synchronously on a fontFamily option change.
    terminal.options.fontFamily = stack;
    fit.fit();
  }

  return {
    output(data) { if (!closed && typeof data === 'string') terminal.write(data); },
    connect(value) {
      session = value;
      terminal.options.disableStdin = false;
      fit.fit();
      session.resize(terminal.cols,terminal.rows);
      terminal.focus();
    },
    disconnect() { session = undefined; terminal.options.disableStdin = true; },
    clear() { terminal.clear(); },
    dispose() {
      if (closed) return;
      closed = true;
      viewport.disconnect();
      themeObserver.disconnect();
      monoObserver.disconnect();
      terminal.dispose();
    },
  };
}
