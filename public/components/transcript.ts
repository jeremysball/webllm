import { html, render } from 'lit';
import type { TemplateResult } from 'lit';
import { Lexer } from 'marked';
import type { MarkedToken, Token, Tokens } from 'marked';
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

type InlineNode =
  | { kind: 'text'; text: string }
  | { kind: 'code'; text: string }
  | { kind: 'strong'; children: InlineNode[] }
  | { kind: 'em'; children: InlineNode[] }
  | { kind: 'link'; href: string; text: string };

type MarkdownBlock =
  | { kind: 'paragraph'; children: InlineNode[] }
  | { kind: 'heading'; level: 2 | 3 | 4; children: InlineNode[] }
  | { kind: 'list'; ordered: boolean; items: InlineNode[][] };

// Completed-reply markdown subset, parsed by marked and rendered
// from its tokens: inline code, bold, italic, links, headings, and
// lists. Tokens outside the subset stay literal text, so model
// output never becomes markup in the DOM.
function safeHref(raw: string): string | undefined {
  if (/^#[^\s]*$/.test(raw) || /^\/(?!\/)[^\s]*$/.test(raw)) return raw;
  try {
    const url = new URL(raw);
    return ['http:', 'https:', 'mailto:'].includes(url.protocol) ?
      url.href : undefined;
  } catch {
    return undefined;
  }
}

// Lexer output is MarkedToken | Generic; the Generic index signature
// would widen every narrowed field to any, so keep only tokens whose
// type is a known MarkedToken kind.
const MARKED_KINDS: Record<string, true> = {
  blockquote: true, br: true, checkbox: true, code: true,
  codespan: true, def: true, del: true, em: true, escape: true,
  heading: true, hr: true, html: true, image: true, link: true,
  list: true, list_item: true, paragraph: true, space: true,
  strong: true, table: true, tag: true, text: true,
};

function isMarkedToken(token: Token): token is MarkedToken {
  return MARKED_KINDS[token.type] === true;
}

function inlineFromTokens(tokens: Token[]): InlineNode[] {
  const nodes: InlineNode[] = [];
  for (const raw of tokens) {
    if (!isMarkedToken(raw)) continue;
    const token = raw;
    switch (token.type) {
      case 'codespan':
        nodes.push({ kind: 'code', text: token.text });
        break;
      case 'strong':
        nodes.push({ kind: 'strong',
          children: inlineFromTokens(token.tokens) });
        break;
      case 'em':
        nodes.push({ kind: 'em',
          children: inlineFromTokens(token.tokens) });
        break;
      case 'link': {
        const href = safeHref(token.href);
        if (href === undefined) {
          nodes.push({ kind: 'text', text: token.raw });
        } else {
          nodes.push({ kind: 'link', href, text: token.text });
        }
        break;
      }
      case 'text':
        if (token.tokens) {
          nodes.push(...inlineFromTokens(token.tokens));
        } else if (token.text) {
          nodes.push({ kind: 'text', text: token.text });
        }
        break;
      case 'image':
        if (token.text) nodes.push({ kind: 'text', text: token.text });
        break;
      case 'html':
        nodes.push({ kind: 'text', text: token.raw });
        break;
      case 'br':
        nodes.push({ kind: 'text', text: ' ' });
        break;
      default:
        // Outside the subset (del, escape, ...): keep the source
        // visible instead of dropping characters.
        if (token.type !== 'space') {
          nodes.push({ kind: 'text', text: token.raw });
        }
        break;
    }
  }
  return nodes;
}

export function parseInlineMarkdown(text: string): InlineNode[] {
  const nodes: InlineNode[] = [];
  for (const token of new Lexer().lex(text)) {
    if (isMarkedToken(token) && token.type === 'paragraph') {
      if (nodes.length) nodes.push({ kind: 'text', text: ' ' });
      nodes.push(...inlineFromTokens(token.tokens));
    }
  }
  return nodes;
}

export function markdownBlocks(text: string): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  for (const raw of new Lexer().lex(text)) {
    if (!isMarkedToken(raw)) continue;
    const token = raw;
    switch (token.type) {
      case 'heading': {
        const level = token.depth <= 1 ? 2 : token.depth === 2 ? 3 : 4;
        blocks.push({ kind: 'heading', level,
          children: inlineFromTokens(token.tokens) });
        break;
      }
      case 'list': {
        const items = token.items.map((item: Tokens.ListItem) => {
          const first = item.tokens[0];
          return first !== undefined && isMarkedToken(first) &&
            first.type === 'paragraph' ?
            inlineFromTokens(first.tokens) :
            parseInlineMarkdown(item.text);
        });
        blocks.push({ kind: 'list', ordered: token.ordered, items });
        break;
      }
      case 'paragraph':
        blocks.push({ kind: 'paragraph',
          children: inlineFromTokens(token.tokens) });
        break;
      case 'blockquote':
        for (const inner of token.tokens) {
          if (isMarkedToken(inner) && inner.type === 'paragraph') {
            blocks.push({ kind: 'paragraph',
              children: inlineFromTokens(inner.tokens) });
          }
        }
        break;
      case 'code':
      case 'html':
        // An unfinished fence (left literal by assistantBlocks) or a
        // raw HTML block: keep the source visible as text.
        blocks.push({ kind: 'paragraph',
          children: [{ kind: 'text', text: token.raw.trimEnd() }] });
        break;
      case 'def':
      case 'space':
        break;
      default:
        // Tables, thematic breaks, and anything else outside the
        // subset: keep the source visible as a paragraph.
        blocks.push({ kind: 'paragraph',
          children: [{ kind: 'text', text: token.raw.trimEnd() }] });
        break;
    }
  }
  return blocks;
}

function inlineNode(node: InlineNode): TemplateResult | string {
  switch (node.kind) {
    case 'code': return html`<code>${node.text}</code>`;
    case 'strong':
      return html`<strong>${node.children.map(inlineNode)}</strong>`;
    case 'em':
      return html`<em>${node.children.map(inlineNode)}</em>`;
    case 'link':
      return html`<a href=${node.href}
        rel="noopener noreferrer">${node.text}</a>`;
    case 'text': return node.text;
  }
}

function markdownBlock(block: MarkdownBlock): TemplateResult {
  switch (block.kind) {
    case 'heading': {
      const children = block.children.map(inlineNode);
      if (block.level === 2) return html`<h2>${children}</h2>`;
      if (block.level === 3) return html`<h3>${children}</h3>`;
      return html`<h4>${children}</h4>`;
    }
    case 'list': {
      const items = block.items.map(item =>
        html`<li>${item.map(inlineNode)}</li>`);
      return block.ordered ? html`<ol>${items}</ol>` :
        html`<ul>${items}</ul>`;
    }
    case 'paragraph':
      return html`<p>${block.children.map(inlineNode)}</p>`;
  }
}

function readingProse(text: string): TemplateResult {
  // Keep the block's 70ch measure in the system font. Completed
  // replies render the safe markdown subset above; every text node
  // stays a Lit interpolation, so model output can never become
  // markup, and stored or copied text is unchanged.
  return html`<div class="message-prose"><span class="reading-prose"
    >${markdownBlocks(text).map(markdownBlock)}</span></div>`;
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
