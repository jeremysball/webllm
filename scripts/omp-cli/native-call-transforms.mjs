import ts from "typescript";

const nativeModule = "@oh-my-pi/pi-natives";
const guard = "requireNativeCapability";

export function assertNativeImport(edit, symbols) {
  const wanted = new Set(symbols);
  edit.assert(wanted.size > 0, "expected native import symbols");
  const imports = new Set();
  let anchor;
  for (const node of edit.root.statements) {
    if (!ts.isImportDeclaration(node) || node.moduleSpecifier.text !== nativeModule) continue;
    const clause = node.importClause;
    const bindings = clause?.namedBindings;
    if (clause?.isTypeOnly || !bindings || !ts.isNamedImports(bindings)) continue;
    for (const item of bindings.elements) {
      const { text } = item.name;
      if (item.isTypeOnly || item.propertyName || !wanted.has(text)) continue;
      edit.assert(!imports.has(text), `multiple ${nativeModule} imports for ${text}`);
      imports.add(text);
      anchor ??= node;
    }
  }
  for (const symbol of wanted) {
    edit.assert(imports.has(symbol), `expected unaliased ${nativeModule} value import of ${symbol}`);
  }
  return anchor;
}

export function importNativeCallGuard(edit, capabilityModule, symbols) {
  const anchor = assertNativeImport(edit, symbols);
  edit.before(anchor, `import { ${guard} } from ${JSON.stringify(capabilityModule)};`, "");
}

export function guardedNativeBinding(symbol, feature = symbol, action) {
  const guide = action === undefined ? "" : `, ${JSON.stringify(action)}`;
  return `${guard}(${symbol}, ${JSON.stringify(feature)}${guide})`;
}

export function guardNativeCalls(edit, capabilityModule, specs) {
  importNativeCallGuard(edit, capabilityModule, specs.map(spec => spec.symbol));
  const sites = new Map();
  for (const spec of specs) {
    const key = spec.member === undefined ? spec.symbol : `${spec.symbol}.${spec.member}`;
    edit.assert(!sites.has(key), `multiple call guards for ${key}`);
    sites.set(key, { spec, matches: 0 });
  }
  function visit(node) {
    if (ts.isCallExpression(node) || ts.isNewExpression(node)) {
      const callee = node.expression;
      const member = ts.isPropertyAccessExpression(callee) ? callee.name.text : undefined;
      const receiver = member === undefined ? callee : callee.expression;
      if (ts.isIdentifier(receiver)) {
        const key = member === undefined ? receiver.text : `${receiver.text}.${member}`;
        const site = sites.get(key);
        if (site) {
          const { symbol, feature, action } = site.spec;
          edit.replace(receiver, `(${guardedNativeBinding(symbol, feature, action)})`);
          site.matches++;
        }
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(edit.root);
  for (const [key, { spec: { count = 1 }, matches }] of sites) {
    edit.assert(matches === count, `expected ${count} call sites for ${key}, found ${matches}`);
  }
}
