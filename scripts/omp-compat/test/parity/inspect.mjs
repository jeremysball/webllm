export async function inspection(n) {
  const path = 'src/main.ts';
  const code = [
    'function greet(ready: boolean) {',
    '  if (ready) {',
    '    const message = "café 🌱";',
    '    return message;',
    '  }',
    '  return "later";',
    '}',
    '',
    'greet(true);',
  ].join('\n');
  const source = { code, path };
  const folds = { ...source, minBodyLines: 3 };
  const hashline = JSON.stringify({ input: [
    '[src/main.ts#ABCD]',
    'PUT 4.=4:',
    '+    return message.toUpperCase();',
    '[src/old.ts#DCBA]',
    'REM',
    '[src/alias.ts#ABCD]',
    'MV src/greet.ts',
  ].join('\n') });

  await n.warmBlockParse(source);
  let invalidMode;
  try {
    n.editGrammar('not-an-omp-edit-mode');
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    invalidMode = { name: error.name, code: error.code, message: error.message };
  }
  if (!invalidMode) throw new Error('editGrammar accepted an unknown mode');

  return {
    parse: {
      inferred: n.parseCodeStatus(source),
      explicit: n.parseCodeStatus({ ...source, path: 'source.txt', lang: 'ts' }),
      invalid: n.parseCodeStatus({ ...source, code: 'function broken( {' }),
      unknown: n.parseCodeStatus({ ...source, path: 'source.omp-fixture' }),
    },
    blocks: {
      outer: n.blockRangeAt({ ...source, line: 1 }),
      inner: n.blockRangeAt({ ...source, line: 2 }),
      closing: n.blockRangeAt({ ...source, line: 5 }),
      chain: n.nodeChainAt({ ...source, line: 3 }),
      boundaries: n.enclosingBlockBoundaries({
        ...source, ranges: [{ startLine: 2, endLine: 3 }],
      }),
    },
    summary: {
      folded: n.summarizeCode(folds),
      unfolded: await n.summarizeCodeAsync({ ...folds, unfoldUntilLines: 8 }),
    },
    edit: {
      inspected: n.editInspect('hashline', hashline),
      grammar: n.editGrammar('hashline'),
      noCustomGrammar: n.editGrammar('replace'),
      errorKinds: n.editErrorKinds(),
      invalidMode,
    },
  };
}
