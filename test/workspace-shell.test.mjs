import assert from 'node:assert/strict';
import { test } from 'node:test';
import { bindWorkspace } from '../public/components/workspace.ts';
import { bindTheme } from '../public/components/theme-toggle.ts';

class Button extends EventTarget {
  dataset = {};
  closest(selector) {
    return selector === 'button[data-draft]' && 'draft' in this.dataset
      ? this : null;
  }
}
class Textarea extends EventTarget {
  value = '';
  focus() { this.focused = true; }
  setSelectionRange(start, end) { this.selection = [start, end]; }
}

function globalProperty(t, key, descriptor) {
  const before = Object.getOwnPropertyDescriptor(globalThis, key);
  Object.defineProperty(globalThis, key, { configurable: true, ...descriptor });
  t.after(() => {
    if (before) Object.defineProperty(globalThis, key, before);
    else delete globalThis[key];
  });
}

function composer(t, platform = 'Linux') {
  globalProperty(t, 'HTMLTextAreaElement', { value: Textarea });
  globalProperty(t, 'HTMLButtonElement', { value: Button });
  globalProperty(t, 'Element', { value: Button });
  const prompt = new Textarea();
  const send = new Button();
  const submitted = [];
  prompt.form = {
    querySelector: key => key === 'button[type=submit]' ? send : null,
    requestSubmit: button => submitted.push(button),
  };
  const starters = new EventTarget();
  const hint = { textContent: 'Ctrl Enter' };
  const nodes = { '#prompt': prompt, '.starters': starters,
    '#send-shortcut': hint };
  bindWorkspace({ querySelector: key => nodes[key] }, platform);
  return { prompt, send, submitted, hint, starters };
}

function key(prompt, options) {
  const event = Object.assign(new Event('keydown', { cancelable: true }),
    { key: 'Enter' }, options);
  prompt.dispatchEvent(event);
  return event.defaultPrevented;
}

test('shortcuts request native submit except during IME or when disabled', t => {
  const { prompt, send, submitted, hint } = composer(t, 'MacIntel');
  assert.equal(hint.textContent, '⌘ Enter');
  assert.equal(key(prompt, { ctrlKey: true }), true);
  assert.equal(key(prompt, { metaKey: true }), true);
  assert.deepEqual(submitted, [send, send]);
  assert.equal(key(prompt, { metaKey: true, isComposing: true }), false);
  assert.equal(key(prompt, { key: 'x', ctrlKey: true }), false);
  assert.equal(key(prompt, {}), false);
  send.disabled = true;
  assert.equal(key(prompt, { ctrlKey: true }), true);
  assert.deepEqual(submitted, [send, send]);
});

test('starter clicks append at the end and preserve the native prompt', t => {
  const { prompt, starters, hint } = composer(t);
  const button = new Button();
  button.dataset.draft = 'Explain.\n\n';
  const child = new Button();
  child.closest = selector => button.closest(selector);
  function click(target) {
    const event = new Event('click');
    Object.defineProperty(event, 'target', { value: target });
    starters.dispatchEvent(event);
  }
  prompt.value = '  ';
  click(child);
  assert.equal(prompt.value, '  Explain.\n\n');
  click(button);
  assert.equal(prompt.value, '  Explain.\n\n\n\nExplain.\n\n');
  assert.equal(prompt.focused, true);
  assert.deepEqual(prompt.selection, [prompt.value.length, prompt.value.length]);
  click(new Button());
  assert.equal(prompt.value, '  Explain.\n\n\n\nExplain.\n\n');
  assert.equal(hint.textContent, 'Ctrl Enter');
});

test('Paper adopts first paint and updates even when saving is denied', t => {
  const button = new Button();
  const attributes = new Map();
  button.setAttribute = (name, value) => attributes.set(name, value);
  const root = { dataset: { lwSurface: 'paper' } };
  const meta = { content: '#000000' };
  const saved = new Map();
  const storage = { setItem: (key, value) => saved.set(key, value) };
  let denied = false;
  globalProperty(t, 'localStorage', { get() {
    if (denied) throw Error('denied');
    return storage;
  } });
  bindTheme(button, root, meta);
  function state() {
    return [root.dataset.lwSurface, attributes.get('aria-pressed'), meta.content];
  }
  assert.deepEqual(state(), ['paper', 'true', '#f2ecdd']);
  button.dispatchEvent(new Event('click'));
  assert.deepEqual(state(), ['ink', 'false', '#000000']);
  assert.equal(saved.get('k2-paper'), '0');
  button.dispatchEvent(new Event('click'));
  assert.equal(saved.get('k2-paper'), '1');
  denied = true;
  button.dispatchEvent(new Event('click'));
  assert.deepEqual(state(), ['ink', 'false', '#000000']);
});
