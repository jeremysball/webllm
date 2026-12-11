import { bindONNXSourceControls } from './onnx-source.js';

bindONNXSourceControls();
const prompt = document.querySelector('#prompt');
const theme = document.querySelector('#theme-toggle');
const root = document.documentElement;

function updateTheme() {
  const paper = root.dataset.lwSurface === 'paper';
  theme.setAttribute('aria-pressed', String(paper));
  document.querySelector('meta[name="theme-color"]').content = paper ? '#f2ecdd' : '#080808';
}
updateTheme();
theme.addEventListener('click', () => {
  root.dataset.lwSurface = root.dataset.lwSurface === 'paper' ? 'ink' : 'paper';
  try { localStorage.setItem('k2-paper', root.dataset.lwSurface === 'paper' ? '1' : '0'); } catch {}
  updateTheme();
});

document.querySelector('.starters').addEventListener('click', event => {
  const button = event.target.closest('button[data-draft]');
  if (!button) return;
  prompt.value += (prompt.value.trim() ? '\n\n' : '') + button.dataset.draft;
  prompt.focus();
  prompt.setSelectionRange(prompt.value.length, prompt.value.length);
});

if (/Mac|iPhone|iPad/.test(navigator.platform)) document.querySelector('#send-shortcut').textContent = '⌘ Enter';
prompt.addEventListener('keydown', event => {
  if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.isComposing) return;
  event.preventDefault();
  const send = prompt.form.querySelector('button[type=submit]');
  if (!send.disabled) prompt.form.requestSubmit(send);
});
