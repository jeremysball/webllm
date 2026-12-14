import '@awesome.me/webawesome/dist/components/button/button.js';
import './model-glass-picker';
import './build-stamp';
import './reading-font-settings';
import './settings-menu';
import './terminal-package-settings';
import './int4-source-settings';
import './runtime-picker';
import './verified-badge';
import './theme-toggle';
import './web-search';

const root = document.documentElement;

function trackSelectionPointer(event: PointerEvent): void {
  root.toggleAttribute('data-selection-mouse', event.pointerType === 'mouse');
}

// Touch can leave :hover set even on hardware with a mouse.
document.addEventListener('pointermove', trackSelectionPointer, true);
document.addEventListener('pointerdown', trackSelectionPointer, true);
document.addEventListener('keydown', () => {
  root.removeAttribute('data-selection-mouse');
}, true);
