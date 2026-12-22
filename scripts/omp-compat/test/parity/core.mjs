export function terminal(n) {
  const styled = '\x1b[31mA界e\u0301 👩🏽‍💻\x1b[0m\tend';
  const kitty = '\x1b[97;5:2u';
  const original = 'alpha\nbeta\nlast\n';
  const changed = 'alpha\nnew 😀\nlast\n';
  n.setHangulCompatJamoWidthOverride(2);
  const jamo = n.visibleWidth('ㄱㄴ', 8);
  n.setHangulCompatJamoWidthOverride(1);
  return {
    widths: [n.visibleWidth(styled, 4), n.visibleWidth(styled, 8),
      n.visibleWidth('', 8), jamo, n.visibleWidth('ㄱㄴ', 8)],
    slice: [n.sliceWithWidth(styled, 2, 3, true, 4),
      n.sliceWithWidth(styled, 2, 3, false, 4),
      n.sliceWithWidth(styled, 0, 0, true, 4),
      n.sliceWithWidth(styled, 2, 3, null, 4)],
    truncation: [n.truncateToWidth(styled, 5, n.Ellipsis.Unicode, true, 4),
      n.truncateToWidth('a', 5, n.Ellipsis.Omit, true, 4),
      n.truncateToWidth(styled, 5, null, null, 4),
      n.truncateToWidth('a', 5, n.Ellipsis.Omit, null, 4)],
    wrap: n.wrapTextWithAnsi(`${styled}\n\nlast`, 6, 4),
    segments: n.extractSegments(styled, 3, 5, 3, true, 4),
    resize: [n.normalizePtyDimensions(81.7, 24.8),
      n.normalizePtyDimensions(NaN, Infinity)],
    keys: [n.parseKey(kitty, true), n.parseKey('\x1b[', false),
      n.parseKittySequence(kitty), n.matchesKittySequence(kitty, 97, 5),
      n.matchesLegacySequence('\x1b[A', 'up'),
      n.matchesKey('\x1b[A', 'up', false)],
    diff: [n.diffWords('hello world', 'hello 世界'),
      n.diffLines(original, changed), n.diffLineRuns(original, changed),
      n.diffLineRunsWithin(original, changed, 0),
      n.structuredPatchHunks(original, changed, 1)],
    mermaid: n.renderMermaidAscii('flowchart TD\n A-->B', { colorMode: 'none' }),
  };
}

export function tokenizer(n) {
  const mixed = '空 — café e\u0301 👩🏽‍💻\nlet value = 42;';
  const options = {
    encoding: n.Encoding.O200kBase,
    image: image => image.data.length,
    frame: data => data.length,
    demote: thinking => `[thought: ${thinking}]`,
    keepsThinking: signature => signature === 'retained',
    json: JSON.stringify,
  };
  const counter = new n.MessageCounter(options);
  const user = { role: 'user', content: [
    { type: 'text', text: mixed }, { type: 'image', data: '12' },
  ] };
  const assistant = { role: 'assistant', content: [
    { type: 'thinking', thinking: mixed, thinkingSignature: 'retained' },
    { type: 'toolCall', id: 't1', name: 'read', arguments: { path: 'notes.txt' } },
  ] };
  const plan = {
    thinking: n.ThinkingReplay.Demoted, signatures: false, redacted: false,
    serverTools: false, reasoningTokens: 0, keepsAbandonedSignatures: false,
  };
  return {
    counts: Object.keys(n.Encoding).map(family => [family,
      n.countTokens(mixed, n.Encoding[family]),
      n.countTokens(['', '00', '99', '😀'], n.Encoding[family]),
    ]),
    defaultAndEmpty: [n.countTokens(mixed), n.countTokens([]), n.countTokens('')],
    truncation: [0, 1, 5, 500].map(limit => n.truncateToTokens(mixed, limit)),
    messages: [counter.count(user), counter.count(assistant, plan),
      counter.count({ role: 'bashExecution', command: 'echo hello',
        output: 'hello\n', excludeFromContext: true })],
  };
}

export async function highlight(n) {
  const code = ['/* multilingual α\n', 'comment */ const place = "世界";\n'];
  const colors = Object.fromEntries([
    'comment', 'keyword', 'function', 'variable', 'string', 'number', 'type',
    'operator', 'punctuation', 'inserted', 'deleted',
  ].map((kind, index) => [kind, `\x1b[38;5;${index + 1}m`]));
  await n.warmHighlighter();
  const stream = new n.HighlightStream('javascript', colors);
  const fallback = new n.HighlightStream('omp-unknown-grammar', colors);
  const first = stream.push(code[0]);
  const preview = stream.preview('discard me');
  const second = stream.push(code[1]);
  return {
    code: n.highlightCode(code.join(''), 'javascript', colors),
    stream: { first, preview, second, supported: stream.supported },
    fallback: { supported: fallback.supported, text: fallback.push(code[0]) },
    supported: n.supportsLanguage('javascript'),
    unknown: n.supportsLanguage('omp-unknown-grammar'),
    languages: n.getSupportedLanguages().sort(),
  };
}

export function approval(n) {
  const commands = [
    ['printf "%s\n" "héllo"', 'bash'],
    ['VAR=1 printf %s "$VAR" && pwd', 'bash'],
    ['cat < notes.txt | grep needle > matches.txt', 'bash'],
    ['printf "$(cat notes.txt)" # on stdout', 'bash'],
    ['echo ${(q)name}', 'zsh'],
    ['printf "unterminated', 'bash'],
    ['true\u0000false', 'bash'],
  ];
  const broken = 'cat <<EOF \\\nline\nEOF\n';
  return {
    analysis: commands.map(([command, dialect]) => n.analyzeBashApproval(command, dialect)),
    heredoc: [n.repairHeredocContinuations(broken),
      n.repairHeredocContinuations('printf done')],
  };
}
