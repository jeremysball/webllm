export function bindWorkspace(doc: Document, platform: string): void {
  const prompt = doc.querySelector('#prompt');
  const starters = doc.querySelector('.starters');
  const hint = doc.querySelector('#send-shortcut');
  if (!(prompt instanceof HTMLTextAreaElement) || !starters || !hint) {
    throw new Error('Missing workspace composer controls');
  }

  starters.addEventListener('click', event => {
    if (!(event.target instanceof Element)) return;
    const button = event.target.closest('button[data-draft]');
    if (!(button instanceof HTMLButtonElement)) return;
    const draft = button.dataset.draft;
    if (draft === undefined) return;
    prompt.value += (prompt.value.trim() ? '\n\n' : '') + draft;
    prompt.dispatchEvent(new Event('input', { bubbles:true }));
    prompt.focus();
    prompt.setSelectionRange(prompt.value.length, prompt.value.length);
  });

  if (/Mac|iPhone|iPad/.test(platform)) hint.textContent = '⌘ Enter';
  prompt.addEventListener('keydown', event => {
    if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) ||
        event.isComposing) return;
    event.preventDefault();
    const form = prompt.form;
    const send = form?.querySelector('button[type=submit]');
    if (form && send instanceof HTMLButtonElement && !send.disabled) {
      form.requestSubmit(send);
    }
  });
}
