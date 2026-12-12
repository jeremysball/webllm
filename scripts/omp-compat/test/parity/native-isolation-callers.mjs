import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import ts from 'typescript';
import { adaptBrowserSource, browserTransformFiles } from '../../../omp-cli/transforms.mjs';
import { browserCapabilityModule as guard } from '../../../omp-cli/module-map.mjs';

const native = '@oh-my-pi/pi-natives';
const capability = { [guard]: ['requireNativeCapability'] };
const ca = name => `coding-agent/src/${name}`;
const isolationSelections = [
  [ca('archive/activity.ts'), {
    functions: ['archiveCalls', 'archiveGrep', 'archiveStats', 'readTranscript'],
    imports: { ...capability, [native]: ['transcriptCalls', 'transcriptGrep', 'transcriptStats', 'transcriptMessages'] },
  }],
  [ca('task/worktree.ts'), {
    functions: ['ensureIsolation', 'cleanupIsolation'], namespaces: { [native]: 'natives' }, imports: capability,
  }],
  [ca('tools/shell-viz.ts'), {
    functions: ['restoreShellVisualization'],
    variables: ['kRestoredVisualization'],
    imports: { [native]: ['ShellVisualization'] },
  }],
  [ca('ui/tools/shell-viz.ts'), { functions: ['presentShellScript'], imports: { [native]: ['RunTrace'] } }],
  [ca('debug/index.tsx'), { classes: ['DebugTools'], variables: ['errorText'], imports: { ...capability, [native]: ['getWorkProfile'] } }],
];

function one(root, nodes, purpose) {
  if (nodes.length !== 1) throw Error(`${root.fileName}: expected one ${purpose}, found ${nodes.length}`);
  return nodes[0];
}

function requireBinding(root, source, name, local, kind) {
  const imports = root.statements.filter(node => ts.isImportDeclaration(node) && node.moduleSpecifier.text === source);
  const match = imports.flatMap(node => {
    const clause = node.importClause;
    if (!clause || clause.isTypeOnly) return [];
    if (kind === 'default') return clause.name?.text === local ? [clause.name] : [];
    const names = clause.namedBindings;
    if (!names) return [];
    if (kind === 'namespace') return ts.isNamespaceImport(names) && names.name.text === local ? [names] : [];
    return ts.isNamedImports(names) ? names.elements.filter(element => !element.isTypeOnly &&
      (element.propertyName ?? element.name).text === name && element.name.text === local) : [];
  });
  one(root, match, `${source} binding ${name}${local === name ? '' : ` as ${local}`}`);
}

async function selectCallers(sourceRoot, selections) {
  const imports = new Set();
  const parts = [];
  for (const [path, selection] of selections) {
    const source = await readFile(join(sourceRoot, 'packages', path), 'utf8');
    const adapted = browserTransformFiles.includes(path) ? adaptBrowserSource(path, source) : source;
    const root = ts.createSourceFile(path, adapted, ts.ScriptTarget.Latest, true);
    const requestedExports = new Set(selection.exports ?? []);
    const add = (name, node) => {
      parts.push(node.getText(root));
      if (requestedExports.delete(name) && !node.modifiers?.some(modifier => modifier.kind === ts.SyntaxKind.ExportKeyword)) {
        parts.push(`export { ${name} };`);
      }
    };
    for (const [module, bindings] of Object.entries(selection.imports ?? {})) {
      for (const binding of bindings) {
        const [name, local = name, from = module] = Array.isArray(binding) ? binding : [binding];
        requireBinding(root, module, name, local, 'named');
        const specifier = local === name ? name : `${name} as ${local}`;
        imports.add(`import { ${specifier} } from ${JSON.stringify(from)};`);
      }
    }
    for (const [module, local] of Object.entries(selection.namespaces ?? {})) {
      requireBinding(root, module, local, local, 'namespace');
      imports.add(`import * as ${local} from ${JSON.stringify(module)};`);
    }
    for (const [module, [local, from = module]] of Object.entries(selection.defaults ?? {})) {
      requireBinding(root, module, 'default', local, 'default');
      imports.add(`import ${local} from ${JSON.stringify(from)};`);
    }
    const routines = new Map([
      [ts.isFunctionDeclaration, selection.functions], [ts.isClassDeclaration, selection.classes],
    ]);
    for (const [isRoutine, selected] of routines) {
      for (const name of selected ?? []) {
        add(name, one(root, root.statements.filter(node => isRoutine(node) && node.name?.text === name),
          `caller ${name}`));
      }
    }
    for (const name of selection.variables ?? []) {
      const variable = one(root, root.statements.filter(ts.isVariableStatement).filter(node =>
        node.declarationList.declarations.length === 1 && node.declarationList.declarations[0].name.getText(root) === name),
      `caller dependency ${name}`);
      add(name, variable);
    }
    if (requestedExports.size) throw Error(`${path}: unselected caller exports: ${[...requestedExports].join(', ')}`);
  }
  const selected = [...imports, ...parts].join('\n');
  // Classic JSX emit does not link a UI runtime used only by unreachable
  // branches of DebugTools. Reaching one still fails the guarded probe.
  return ts.transpileModule(selected, {
    fileName: 'native-isolation-callers.tsx',
    compilerOptions: {
      target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
      jsx: ts.JsxEmit.React, verbatimModuleSyntax: true,
    },
  }).outputText;
}

// Execute complete authenticated caller declarations, with real browser bindings.
// Other CLI dependencies are intentionally not stubbed: crossing a guarded
// boundary must fail the probe, not silently substitute behavior.
export function nativePinnedCallers(sourceRoot, { alias, selections }) {
  const filter = new RegExp(`^${alias.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`);
  return {
    name: alias,
    setup(build) {
      build.onResolve({ filter }, () => ({ path: alias, namespace: 'omp-parity' }));
      build.onLoad({ filter, namespace: 'omp-parity' }, async () => ({
        contents: await selectCallers(sourceRoot, selections), loader: 'js', resolveDir: sourceRoot,
      }));
    },
  };
}

export function nativeIsolationCallers(sourceRoot) {
  return nativePinnedCallers(sourceRoot, { alias: 'parity:native-isolation-callers', selections: isolationSelections });
}
