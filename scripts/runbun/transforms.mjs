import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import ts from 'typescript';
import { runtimeEdits, runtimeConfigChecks } from './edits.mjs';

export const runtimeTransformFiles = Object.freeze([
  ...new Set([...runtimeConfigChecks, ...runtimeEdits].map(edit => edit.file)),
]);

function parse(path, text) {
  const file = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, true);
  const error = file.parseDiagnostics[0];
  if (error) {
    const { line } = file.getLineAndCharacterOfPosition(error.start ?? 0);
    const detail = ts.flattenDiagnosticMessageText(error.messageText, ' ');
    throw Error(`${path}:${line + 1}: ${detail}`);
  }
  return file;
}

function tokenValue(kind, text, value) {
  if (kind === ts.SyntaxKind.StringLiteral) return `string:${value}`;
  if (kind === ts.SyntaxKind.NumericLiteral) return `number:${value}`;
  return text;
}

function astTokens(file) {
  const tokens = [];
  function visit(node) {
    if (ts.isJSDoc(node)) return;
    if (node.kind < ts.SyntaxKind.FirstToken ||
        node.kind > ts.SyntaxKind.LastToken) {
      for (const child of node.getChildren(file)) visit(child);
      return;
    }
    if (node.kind === ts.SyntaxKind.EndOfFileToken) return;
    tokens.push({
      value: tokenValue(node.kind, node.getText(file), node.text),
      start: node.getStart(file),
      end: node.end,
    });
  }
  visit(file);
  return tokens;
}

function patternTokens(selector) {
  // Complete statements can use the parser to disambiguate regex literals
  // and template spans. Declaration fragments still use lexical matching.
  const parsed = ts.createSourceFile('anchor.ts', selector, ts.ScriptTarget.Latest, true);
  if (!parsed.parseDiagnostics.length) return astTokens(parsed).map(token => token.value);
  const scanner = ts.createScanner(ts.ScriptTarget.Latest, true,
    ts.LanguageVariant.Standard, selector);
  const tokens = [];
  for (let kind = scanner.scan(); kind !== ts.SyntaxKind.EndOfFileToken;
    kind = scanner.scan()) {
    tokens.push(tokenValue(kind, scanner.getTokenText(), scanner.getTokenValue()));
  }
  return tokens;
}

function locateAst(file, tokens, edit) {
  const pattern = patternTokens(edit.selector);
  if (!pattern.length) throw Error(`${edit.id}: empty Run Bun AST selector`);
  const matches = [];
  for (let i = 0; i <= tokens.length - pattern.length; i++) {
    if (!pattern.every((value, j) => value === tokens[i + j].value)) continue;
    matches.push({ start: tokens[i].start, end: tokens[i + pattern.length - 1].end });
  }
  if (matches.length !== 1) {
    const lines = matches.map(({ start }) =>
      file.getLineAndCharacterOfPosition(start).line + 1).join(', ');
    throw Error(`${edit.id} (${edit.file}): expected exactly 1 AST match; found ${matches.length}${lines ? ` at lines ${lines}` : ''}. ${edit.reason}`);
  }
  return matches[0];
}

function locateLiteral(text, edit) {
  const { literal } = edit;
  if (!literal) throw Error(`${edit.id}: empty Run Bun literal selector`);
  const matches = [];
  for (let i = text.indexOf(literal); i !== -1; i = text.indexOf(literal, i + 1)) {
    matches.push(i);
  }
  if (matches.length !== 1) {
    throw Error(`${edit.id} (${edit.file}): expected exactly 1 literal match; found ${matches.length}. ${edit.reason}`);
  }
  return { start: matches[0], end: matches[0] + literal.length };
}

function replacement(edit) {
  if (edit.literal || edit.placement) return edit.code;
  // AST ranges exclude outer trivia. Keep the source's indentation rather
  // than including the pinned upstream indentation twice.
  const indent = edit.selector.match(/^\s*/)[0];
  return edit.code.startsWith(indent) ? edit.code.slice(indent.length) : edit.code;
}

export function transformRuntimeSource(path, text, edits, checks = []) {
  const file = parse(path, text);
  const tokens = astTokens(file);
  for (const check of checks) locateAst(file, tokens, check);
  if (!edits.length) return text;
  const patches = edits.map(edit => {
    const { start, end } = edit.literal === undefined
      ? locateAst(file, tokens, edit)
      : locateLiteral(text, edit);
    return {
      id: edit.id,
      start: edit.placement === 'after' ? end : start,
      end: edit.placement === 'before' ? start : end,
      code: replacement(edit),
    };
  }).sort((a, b) => a.start - b.start);
  let cursor = 0;
  const parts = [];
  for (const patch of patches) {
    if (patch.start < cursor) throw Error(`${patch.id} (${path}): overlapping Run Bun edits`);
    parts.push(text.slice(cursor, patch.start), patch.code);
    cursor = patch.end;
  }
  parts.push(text.slice(cursor));
  const result = parts.join('');
  parse(path, result);
  return result;
}

// Preparation and Gate A use the same plan. Validate on pristine Git source,
// without importing upstream config or allowing one edit to mask another.
export function planRuntimeTransforms(runtimeRoot) {
  const changed = new Map();
  for (const file of runtimeTransformFiles) {
    const text = readFileSync(join(runtimeRoot, file), 'utf8');
    const edits = runtimeEdits.filter(edit => edit.file === file);
    const checks = runtimeConfigChecks.filter(check => check.file === file);
    const result = transformRuntimeSource(file, text, edits, checks);
    if (edits.length) changed.set(file, result);
  }
  return changed;
}
