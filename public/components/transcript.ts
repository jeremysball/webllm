import { html, render } from 'lit';
import type { TemplateResult } from 'lit';
import { map } from 'lit/directives/map.js';
import { createRef, ref } from 'lit/directives/ref.js';

type AssistantBlock =
  | { kind: 'prose'; text: string }
  | { kind: 'code'; language: string; text: string };

export function* assistantBlocks(
  text: string,
): Generator<AssistantBlock, void, unknown> {
  const fences = /^[ \t]{0,3}(`{3,}|~{3,})([^\r\n]*)(?:\r\n?|\n|$)/gm;
  let cursor = 0;
  let opening: { index: number; marker: string; language: string;
    start: number } | undefined;
  for (const match of text.matchAll(fences)) {
    const [, marker, info] = match;
    if (marker === undefined || info === undefined) continue;
    const end = match.index + match[0].length;
    if (!opening) {
      if (marker.startsWith('`') && info.includes('`')) continue;
      opening = { index: match.index, marker, language: info.trim(),
        start: end };
    } else if (marker[0] === opening.marker[0] &&
      marker.length >= opening.marker.length && !info.trim()) {
      if (opening.index > cursor) {
        yield { kind: 'prose', text: text.slice(cursor, opening.index) };
      }
      yield { kind: 'code', language: opening.language,
        text: text.slice(opening.start, match.index) };
      cursor = end;
      opening = undefined;
    }
  }
  // Without a closing fence, leave the opening and all its text in prose.
  if (cursor < text.length) yield { kind: 'prose', text: text.slice(cursor) };
}

function codeBlock(language: string, text: string): TemplateResult {
  const feedback = createRef<HTMLSpanElement>();
  const copy = async (): Promise<void> => {
    const status = feedback.value;
    if (!status) return;
    render('', status);
    try {
      await navigator.clipboard.writeText(text);
      render('Copied', status);
    } catch {
      render('Could not copy. Select and copy the code instead.', status);
    }
  };
  return html`<figure class="code-block">
    <figcaption>${language || 'Code'}</figcaption>
    <div class="code-header">
      <button type="button" class="copy-code" @click=${copy}>Copy code</button>
      <span class="copy-status" role="status" ${ref(feedback)}></span>
    </div>
    <pre><code>${text}</code></pre>
  </figure>`;
}

function readingProse(text: string): TemplateResult {
  // Keep the block's 70ch measure in the system font.
  return html`<div class="message-prose"><span class="reading-prose"
    >${text}</span></div>`;
}

function assistantBlock(block: AssistantBlock): TemplateResult {
  return block.kind === 'prose' ? readingProse(block.text) :
    codeBlock(block.language, block.text);
}

function isMessageRecord(entry: unknown): entry is Record<string, unknown> {
  return typeof entry === 'object' && entry !== null;
}

function renderArchive({ role, ...data }: Record<string, unknown>):
  HTMLDetailsElement {
  const archive = document.createElement('details');
  archive.className = 'message-archive';
  const label = role === 'edit'
    ? 'Earlier edit proposal' : 'Earlier tool result';
  render(html`<summary>${label}</summary><pre>${JSON.stringify(data, null, 2)
    }</pre>`, archive);
  return archive;
}

export function renderMessage(entry: unknown): HTMLElement {
  const record = isMessageRecord(entry) ? entry : {};
  const { role, content, author } = record;
  if (role !== 'user' && role !== 'assistant') return renderArchive(record);

  const article = document.createElement('article');
  article.className = `message message--${role}`;
  const model = typeof author === 'string' && author !== 'Agent' ? author : '';
  const label = role === 'user' ? 'You' : model ? `Model · ${model}` : 'Model';
  const text = typeof content === 'string' ? content : '';
  const body = role === 'user' ? readingProse(text) :
    map(assistantBlocks(text), assistantBlock);
  render(html`<strong class="message-label">${label}</strong><div
    class="message-body">${body}</div>`, article);
  return article;
}

export type Thinking = {
  update: (text: string) => void;
  finish: (reply: HTMLElement | undefined, outcome: string) => void;
};

// Runtime excerpts stay in the DOM, separate from stored and sent chat text.
export function renderThinking(mount: HTMLElement): Thinking {
  const disclosure = document.createElement('details');
  disclosure.className = 'turn-thinking';
  // The answer and the existing status already carry polite announcements.
  disclosure.setAttribute('aria-live', 'off');
  let title = 'Model thinking';
  let status = 'Current turn';
  let text = '';

  const paint = (): void => {
    render(html`<summary><span>${title}</span><span class="thinking-state"
      >${status}</span></summary><div class="thinking-excerpts">
      <pre>${text}</pre>
    </div>`, disclosure);
  };

  return {
    update(next) {
      if (!next.trim()) return;
      if (text !== next) {
        text = next;
        paint();
      }
      if (!disclosure.isConnected) mount.append(disclosure);
    },
    finish(reply, outcome) {
      if (!disclosure.isConnected) return;
      if (!reply) title = 'Latest model thinking';
      status = reply ? '' : outcome;
      paint();
      if (!reply) return;

      const summary = disclosure.querySelector('summary');
      const active = summary === document.activeElement;
      reply.append(disclosure);
      if (active) summary?.focus({ preventScroll: true });
    },
  };
}
