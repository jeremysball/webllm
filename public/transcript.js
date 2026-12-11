function element(tag, className, text) {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

function control(label, className) {
  const button = element('button', className, label);
  button.type = 'button';
  return button;
}

function codeBlock(language, text) {
  const figure = element('figure', 'code-block');
  const header = element('div', 'code-header');
  const caption = element('figcaption', '', language || 'Code');
  const copy = control('Copy code', 'copy-code');
  const feedback = element('span', 'copy-status');
  feedback.setAttribute('role', 'status');
  copy.addEventListener('click', async () => {
    feedback.textContent = '';
    try {
      await navigator.clipboard.writeText(text);
      feedback.textContent = 'Copied';
    } catch {
      feedback.textContent = 'Could not copy. Select and copy the code instead.';
    }
  });
  header.append(copy, feedback);
  const pre = element('pre');
  pre.append(element('code', '', text));
  figure.append(caption, header, pre);
  return figure;
}

function renderAssistant(body, text) {
  const fences = /^[ \t]{0,3}(`{3,}|~{3,})([^\r\n]*)\r?$/gm;
  let cursor = 0;
  let opening;
  for (const match of text.matchAll(fences)) {
    const [, marker, info] = match;
    if (!opening) {
      if (marker[0] === '`' && info.includes('`')) continue;
      opening = { index: match.index, marker, language: info.trim(), start: match.index + match[0].length + 1 };
    } else if (marker[0] === opening.marker[0] && marker.length >= opening.marker.length && !info.trim()) {
      if (opening.index > cursor) body.append(element('div', 'message-prose', text.slice(cursor, opening.index)));
      body.append(codeBlock(opening.language, text.slice(opening.start, match.index)));
      cursor = match.index + match[0].length;
      if (text[cursor] === '\n') cursor++;
      opening = undefined;
    }
  }
  if (cursor < text.length) body.append(element('div', 'message-prose', text.slice(cursor)));
}

export function renderMessage(entry) {
  const { role, content } = entry;
  if (role !== 'user' && role !== 'assistant') {
    const archive = element('details', 'message-archive');
    const label = role === 'edit' ? 'Earlier edit proposal' : 'Earlier tool result';
    const { role: _, ...data } = entry;
    archive.append(element('summary', '', label),
      element('pre', '', JSON.stringify(data, null, 2)));
    return archive;
  }
  const article = element('article', 'message message--' + role);
  const body = element('div', 'message-body');
  const label = role === 'user' ? 'You' : entry.author && entry.author !== 'Agent'
    ? 'Model · ' + entry.author : 'Model';
  article.append(element('strong', 'message-label', label), body);
  if (role === 'assistant') renderAssistant(body, content);
  else body.append(element('div', 'message-prose', content));
  return article;
}

// The runtime exposes these optional excerpts separately from answer text. Keep them
// out of browser storage and out of the context sent to the model.
export function renderThinking(mount) {
  const disclosure = element('details', 'turn-thinking');
  // The answer and the existing status already carry polite announcements.
  disclosure.setAttribute('aria-live', 'off');
  const summary = element('summary');
  const title = element('span', '', 'Model thinking');
  const status = element('span', 'thinking-state', 'Current turn');
  const excerpts = element('div', 'thinking-excerpts');
  const body = element('pre');
  summary.append(title, status);
  excerpts.append(body);
  disclosure.append(summary, excerpts);
  return {
    update(text) {
      if (!text.trim()) return;
      if (body.textContent !== text) body.textContent = text;
      if (!disclosure.isConnected) mount.append(disclosure);
    },
    finish(reply, outcome) {
      if (!disclosure.isConnected) return;
      status.textContent = '';
      if (!reply) {
        title.textContent = 'Latest model thinking';
        status.textContent = outcome;
        return;
      }
      const active = document.activeElement === summary;
      reply.append(disclosure);
      if (active) summary.focus({ preventScroll: true });
    },
  };
}
