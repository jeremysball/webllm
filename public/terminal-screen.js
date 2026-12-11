import { Terminal } from '../vendor/xterm/xterm.mjs';
import { FitAddon } from '../vendor/xterm/addon-fit.mjs';

export function createTerminalScreen(host, {onLeave} = {}) {
  const terminal = new Terminal({
    fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace',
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
      terminal.dispose();
    },
  };
}
