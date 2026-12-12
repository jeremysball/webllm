import { readFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import ts from 'typescript';
import { adaptBrowserSource } from '../../../omp-cli/transforms.mjs';

const moduleId = 'parity:network-callers';
const namespace = 'omp-parity-network';

function one(file, nodes, predicate, name) {
  const matches = nodes.filter(node => predicate(node) && node.name?.text === name);
  if (matches.length !== 1) throw Error(`${file}: expected one ${name}, found ${matches.length}`);
  return matches[0];
}

async function callerSource(root, file) {
  const original = await readFile(join(root, 'packages', file), 'utf8');
  return ts.createSourceFile(file, adaptBrowserSource(file, original), ts.ScriptTarget.Latest, true);
}

async function selectCallers(root) {
  const debugPath = 'coding-agent/src/tools/debug.ts';
  const [debug, cdp, antigravity] = await Promise.all([
    callerSource(root, debugPath),
    callerSource(root, 'coding-agent/src/tools/browser/attach.ts'),
    callerSource(root, 'ai/src/providers/antigravity-cli.ts'),
  ]);
  const tool = one(debug.fileName, debug.statements, ts.isClassDeclaration, 'DebugTool');
  const execute = one(debug.fileName, tool.members, ts.isMethodDeclaration, 'execute');
  if (!execute.modifiers?.some(node => node.kind === ts.SyntaxKind.AsyncKeyword)) {
    throw Error(`${debug.fileName}: DebugTool.execute is no longer async`);
  }
  const routine = (source, name) =>
    one(source.fileName, source.statements, ts.isFunctionDeclaration, name).getText(source);
  return {
    contents: [
      `import { ToolError, renderError, throwIfAborted } from ${JSON.stringify(resolve(root, 'packages/coding-agent/src/tools/tool-errors.ts'))};`,
      `async function ${debug.text.slice(execute.name.getStart(debug), execute.end)}`,
      ...['rawHttpGet', 'probeCdpStatus', 'waitForCdp'].map(name => routine(cdp, name)),
      routine(antigravity, 'runStep'),
      'export { execute as debugExecute, renderError, runStep as antigravityStep };',
    ].join('\n'),
    loader: 'ts',
  };
}

// Project complete pinned consumer routines, with the actual ToolError renderer.
// The debugger import is deliberately not bundled: if the browser guard lets
// a call reach it or any other desktop code, the expected error check fails.
export function networkCallers(sourceRoot) {
  return {
    name: 'omp-parity-network-callers',
    setup(build) {
      build.onResolve({ filter: /^parity:network-callers$/ }, () => ({ path: moduleId, namespace }));
      build.onResolve({ filter: /^\.\.\/dap$/ }, ({ path, importer }) =>
        importer.endsWith(moduleId) ? { path, external: true } : undefined);
      build.onLoad({ filter: /.*/, namespace }, () => selectCallers(sourceRoot));
    },
  };
}
