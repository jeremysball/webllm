import { lstatSync, realpathSync, statSync } from "node:fs";
import { isAbsolute, relative, resolve, sep } from "node:path";
import ts from "typescript";

function within(root, path) {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

export function containedFile(root, path) {
  if (typeof path !== "string" || !path || isAbsolute(path) ||
      path.split(/[\\/]/).includes("..")) {
    throw new Error("Expected a root-relative file path without traversal");
  }
  const file = resolve(root, path);
  const real = realpathSync(file);
  if (!within(root, real) || !lstatSync(file).isFile()) {
    throw new Error(`File is not a regular, contained file: ${path}`);
  }
  return real;
}

const flags = ts.TypeFormatFlags.NoTruncation;

function valueSymbol(checker, source, name) {
  const module = source && checker.getSymbolAtLocation(source);
  if (!module) return;
  return runtimeSymbol(checker, checker.getExportsOfModule(module)
    .find(symbol => symbol.name === name));
}

function runtimeSymbol(checker, symbol) {
  if (symbol?.flags & ts.SymbolFlags.Alias) {
    if (checker.getTypeOnlyAliasDeclaration(symbol, ts.SymbolFlags.Value)) {
      return;
    }
    symbol = checker.getAliasedSymbol(symbol);
  }
  if (symbol?.flags & ts.SymbolFlags.Value) return symbol;
}

function unwrap(expression) {
  while (expression && (ts.isParenthesizedExpression(expression) ||
      ts.isAsExpression(expression) || ts.isSatisfiesExpression(expression) ||
      ts.isNonNullExpression(expression) || ts.isTypeAssertionExpression(expression))) {
    expression = expression.expression;
  }
  return expression;
}

function isConstant(expression) {
  const node = unwrap(expression);
  if (!node || node.kind === ts.SyntaxKind.NullKeyword ||
      node.kind === ts.SyntaxKind.TrueKeyword ||
      node.kind === ts.SyntaxKind.FalseKeyword ||
      ts.isStringLiteralLike(node) || ts.isNumericLiteral(node) ||
      (ts.isIdentifier(node) && node.text === "undefined")) return true;
  if (ts.isArrayLiteralExpression(node)) return node.elements.every(isConstant);
  if (ts.isObjectLiteralExpression(node)) {
    return node.properties.every(prop => ts.isPropertyAssignment(prop) &&
      !ts.isComputedPropertyName(prop.name) && isConstant(prop.initializer));
  }
  return ts.isVoidExpression(node) && isConstant(node.expression);
}

function bogusBody(body) {
  if (!body) return true;
  if (!ts.isBlock(body)) return isConstant(body);
  return body.statements.every(stmt => ts.isEmptyStatement(stmt) ||
    ts.isThrowStatement(stmt) ||
    (ts.isReturnStatement(stmt) && isConstant(stmt.expression)));
}

function isExecutable(checker, declaration, seen = new Set()) {
  if (!declaration || declaration.getSourceFile().isDeclarationFile ||
      seen.has(declaration)) return false;
  seen.add(declaration);
  if (ts.isVariableDeclaration(declaration)) {
    const value = unwrap(declaration.initializer);
    if (!value) return false;
    if (ts.isIdentifier(value)) {
      const symbol = runtimeSymbol(checker, checker.getSymbolAtLocation(value));
      return isExecutable(checker, symbol?.valueDeclaration, seen);
    }
    if (ts.isArrowFunction(value) || ts.isFunctionExpression(value) ||
        ts.isClassExpression(value)) return isExecutable(checker, value, seen);
    return value.kind !== ts.SyntaxKind.NullKeyword &&
      !(ts.isObjectLiteralExpression(value) && !value.properties.length) &&
      !(ts.isArrayLiteralExpression(value) && !value.elements.length) &&
      !(ts.isVoidExpression(value) && isConstant(value.expression));
  }
  if (ts.isFunctionLike(declaration)) return !bogusBody(declaration.body);
  if (ts.isClassLike(declaration)) {
    return declaration.members.some(member => {
      if (ts.isMethodDeclaration(member) || ts.isGetAccessorDeclaration(member) ||
          ts.isSetAccessorDeclaration(member)) return !bogusBody(member.body);
      return ts.isPropertyDeclaration(member) && member.initializer &&
        !isConstant(member.initializer);
    });
  }
  return true;
}

function containsAny(checker, type, seen = new Set()) {
  if (seen.has(type)) return false;
  seen.add(type);
  if (type.flags & ts.TypeFlags.Any) return true;
  if (type.isUnionOrIntersection()) {
    return type.types.some(part => containsAny(checker, part, seen));
  }
  return !!(type.flags & ts.TypeFlags.Object &&
    type.objectFlags & ts.ObjectFlags.Reference &&
    checker.getTypeArguments(type).some(part => containsAny(checker, part, seen)));
}

function unusableType(checker, type, seen = new Set()) {
  if (seen.has(type)) return false;
  seen.add(type);
  if (type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown |
    ts.TypeFlags.Never | ts.TypeFlags.Undefined | ts.TypeFlags.Null)) return true;
  if (type.isUnionOrIntersection()) {
    return type.types.some(part => unusableType(checker, part, seen));
  }
  if (type.flags & ts.TypeFlags.Object &&
      type.objectFlags & ts.ObjectFlags.Reference) {
    return checker.getTypeArguments(type).some(part =>
      part.flags & ts.TypeFlags.Any ||
      (part.flags & ts.TypeFlags.Object && unusableType(checker, part, seen)));
  }
  return false;
}

function loadedNamespace(checker, load) {
  const declaration = load?.valueDeclaration;
  if (!declaration || !ts.isFunctionDeclaration(declaration) ||
      !declaration.body || declaration.body.statements.length !== 1) return;
  const [statement] = declaration.body.statements;
  if (!ts.isReturnStatement(statement) || !statement.expression ||
      !ts.isIdentifier(statement.expression)) return;
  const namespace = checker.getSymbolAtLocation(statement.expression);
  if (!namespace?.declarations?.some(ts.isNamespaceImport)) return;
  return checker.getAliasedSymbol(namespace);
}

function exposedBindings(checker, declaration, loaderSpecifier) {
  const bindings = new Set();
  const isLoadNative = expression => {
    expression = unwrap(expression);
    if (!expression || !ts.isCallExpression(expression) ||
        !ts.isIdentifier(expression.expression)) return false;
    const symbol = checker.getSymbolAtLocation(expression.expression);
    return !!symbol?.declarations?.some(alias => {
      if (!ts.isImportSpecifier(alias) ||
          (alias.propertyName ?? alias.name).text !== "loadNative") return false;
      const specifier = alias.parent.parent.parent.moduleSpecifier;
      return ts.isStringLiteralLike(specifier) && specifier.text === loaderSpecifier;
    });
  };
  const readsBindings = expression => {
    expression = unwrap(expression);
    if (!expression) return false;
    if (isLoadNative(expression)) return true;
    if (!ts.isIdentifier(expression)) return false;
    const value = checker.getSymbolAtLocation(expression)?.valueDeclaration;
    return value && ts.isVariableDeclaration(value) && isLoadNative(value.initializer);
  };
  const readWrittenBinding = (expression, body) => {
    if (readsBindings(expression)) return true;
    if (!ts.isIdentifier(expression)) return false;
    const symbol = checker.getSymbolAtLocation(expression);
    let assigned = false;
    function visit(node) {
      if (ts.isBinaryExpression(node) && ts.isIdentifier(node.left) &&
          checker.getSymbolAtLocation(node.left) === symbol &&
          (node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionEqualsToken ||
            node.operatorToken.kind === ts.SyntaxKind.EqualsToken) &&
          isLoadNative(node.right)) assigned = true;
      if (!assigned) ts.forEachChild(node, visit);
    }
    visit(body);
    return assigned;
  };
  const inspectSelector = invocation => {
    if (!ts.isIdentifier(invocation.expression) || invocation.arguments.length !== 1 ||
        !ts.isStringLiteralLike(invocation.arguments[0])) return;
    const fn = checker.getSymbolAtLocation(invocation.expression)?.valueDeclaration;
    if (!fn || !ts.isFunctionDeclaration(fn) || !fn.body || fn.parameters.length !== 1 ||
        fn.getSourceFile() !== invocation.getSourceFile()) return;
    const parameter = checker.getSymbolAtLocation(fn.parameters[0].name);
    function visit(node) {
      if (ts.isElementAccessExpression(node) &&
          ts.isIdentifier(node.argumentExpression) &&
          checker.getSymbolAtLocation(node.argumentExpression) === parameter &&
          readWrittenBinding(node.expression, fn.body)) {
        bindings.add(invocation.arguments[0].text);
      }
      ts.forEachChild(node, visit);
    }
    visit(fn.body);
  };
  function visit(node) {
    if (ts.isPropertyAccessExpression(node) && readsBindings(node.expression)) {
      bindings.add(node.name.text);
    } else if (ts.isElementAccessExpression(node) &&
        ts.isStringLiteralLike(node.argumentExpression) && readsBindings(node.expression)) {
      bindings.add(node.argumentExpression.text);
    } else if (ts.isCallExpression(node)) {
      inspectSelector(node);
    }
    ts.forEachChild(node, visit);
  }
  if (declaration) visit(declaration);
  return bindings;
}

function safeCompilerOptions() {
  return {
    allowJs: true, allowImportingTsExtensions: true, noEmit: true,
    strict: true, skipLibCheck: true, types: [],
    target: ts.ScriptTarget.ESNext,
    module: ts.ModuleKind.Preserve, moduleResolution: ts.ModuleResolutionKind.Bundler,
  };
}

function createContainedProgram(roots, sourceRoot, projectRoot) {
  const options = safeCompilerOptions();
  const host = ts.createCompilerHost(options);
  const lib = realpathSync(resolve(host.getDefaultLibLocation()));
  const rootsAllowed = [sourceRoot, projectRoot, lib];
  const decisions = new Map();
  function allowed(path) {
    const existing = decisions.get(path);
    if (existing !== undefined) return existing;
    let result = false;
    if (rootsAllowed.some(root => within(root, resolve(path)))) {
      try {
        const real = realpathSync(path);
        result = rootsAllowed.some(root => within(root, real));
      } catch (error) {
        if (error.code !== "ENOENT" && error.code !== "ENOTDIR") throw error;
      }
    }
    decisions.set(path, result);
    return result;
  }
  const { readFile, fileExists, directoryExists, getSourceFile, realpath } = host;
  host.getSourceFile = (path, ...args) =>
    allowed(path) ? getSourceFile(path, ...args) : undefined;
  host.readFile = path => allowed(path) ? readFile(path) : undefined;
  host.fileExists = path => allowed(path) && fileExists(path);
  host.directoryExists = path => allowed(path) && directoryExists(path);
  host.realpath = path => allowed(path) ? realpath(path) : path;
  return ts.createProgram([...roots], options, host);
}

export function checkSubstitutions({ sourceRoot, projectRoot, surface, caps,
  moduleMap, browserOverrides = {}, loaderState, issue }) {
  const mapped = new Map();
  const declared = new Map();
  const implementations = new Map();
  const roots = new Set();
  const inspect = (root, path, code, id, role) => {
    try {
      const file = containedFile(root, path);
      if (!statSync(file).size) throw new Error(`Empty ${role}: ${path}`);
      return file;
    } catch (error) {
      issue(code, id, error.message);
    }
  };
  const modules = new Map(surface.modules.map(mod => [mod.module, mod]));
  for (const specifier of new Set([...modules.keys(), ...surface.imports
    .map(edge => edge.module)])) {
    const mod = modules.get(specifier);
    const path = Object.hasOwn(moduleMap, specifier) ? moduleMap[specifier] : null;
    if (!mod || !path) {
      issue("missing-substitution", specifier, "No declared browser substitution");
      continue;
    }
    const overridden = Object.hasOwn(browserOverrides, specifier);
    const file = inspect(overridden ? projectRoot : sourceRoot,
      overridden ? browserOverrides[specifier] : path, "broken-substitution", specifier,
      "substitution target");
    if (!file) continue;
    if (mod.asset) {
      const expected = inspect(sourceRoot, mod.asset, "broken-substitution",
        specifier, "upstream asset");
      if (file !== expected) issue("broken-substitution", specifier,
        "Asset substitution does not resolve to the published upstream asset");
      continue;
    }
    mapped.set(specifier, file);
    roots.add(file);
    const declaration = inspect(sourceRoot, mod.declarations,
      "broken-substitution", specifier, "upstream declaration");
    if (declaration) {
      declared.set(specifier, declaration);
      roots.add(declaration);
    }
  }
  for (const specifier of new Set([...Object.keys(moduleMap), ...Object.keys(browserOverrides)])) {
    if (!modules.has(specifier)) issue("obsolete-substitution", specifier,
      "Mapped specifier is absent from upstream native package exports");
  }
  const loader = inspect(projectRoot, loaderState.path,
    "broken-substitution", loaderState.importSpecifier, "loader-state adapter");
  if (loader) roots.add(loader);
  for (const cap of caps.values()) {
    if (!cap.runtime || !cap.implementation || typeof cap.implementation !== "object") {
      continue;
    }
    const root = cap.implementation.source === "upstream" ? sourceRoot : projectRoot;
    const file = inspect(root, cap.implementation.path, "broken-adapter",
      cap.id, "browser implementation");
    if (!file) continue;
    if (!/\.[cm]?[jt]sx?$/.test(file) || /\.d\.[cm]?ts$/.test(file)) {
      issue("broken-adapter", cap.id, "Browser implementation is not executable TS/JS");
      continue;
    }
    implementations.set(cap.id, file);
    roots.add(file);
  }
  const program = createContainedProgram(roots, sourceRoot, projectRoot);
  const checker = program.getTypeChecker();
  for (const diag of program.getSyntacticDiagnostics()) {
    issue("invalid-source", relative(projectRoot, diag.file?.fileName ?? projectRoot),
      ts.flattenDiagnosticMessageText(diag.messageText, "\n"));
  }
  const load = valueSymbol(checker, loader && program.getSourceFile(loader), "loadNative");
  const loaded = loadedNamespace(checker, load);
  const bindings = new Map(loaded && checker.getExportsOfModule(loaded)
    .map(symbol => [symbol.getName(), runtimeSymbol(checker, symbol)]));
  if (!bindings.size) {
    issue("broken-substitution", loaderState.importSpecifier,
      "Browser loadNative must return its actual imported binding namespace");
  }
  for (const upstream of surface.exports) {
    if (!upstream.runtime) continue;
    const { id, module, name } = upstream;
    const mapping = mapped.get(module);
    if (!mapping) continue;
    const wrapper = program.getSourceFile(mapping);
    const wrapperExport = valueSymbol(checker, wrapper, name);
    if (!wrapperExport) {
      issue("broken-substitution", id, "Mapped module lacks the runtime export");
      continue;
    }
    const exposed = exposedBindings(checker, wrapperExport.valueDeclaration,
      loaderState.importSpecifier);
    const cap = caps.get(id);
    if (!cap || !implementations.has(id)) continue;
    const file = implementations.get(id);
    const adapter = valueSymbol(checker, program.getSourceFile(file),
      cap.implementation.export);
    if (!adapter?.valueDeclaration ||
        adapter.valueDeclaration.getSourceFile().isDeclarationFile ||
        (ts.getCombinedModifierFlags(adapter.valueDeclaration) & ts.ModifierFlags.Ambient)) {
      issue("broken-adapter", id, `No runtime export ${cap.implementation.export} in ${cap.implementation.path}`);
      continue;
    }
    const actual = checker.getTypeOfSymbol(adapter);
    const upstreamPassthrough = cap.implementation.source === "upstream" &&
      adapter === wrapperExport;
    if (cap.status !== "unsupported" &&
        (!isExecutable(checker, adapter.valueDeclaration) ||
          (!upstreamPassthrough && (unusableType(checker, actual) ||
            actual.getCallSignatures().some(signature =>
              containsAny(checker, checker.getReturnTypeOfSignature(signature))))))) {
      issue("fake-adapter", id, "Adapter is empty, trivial, declaration-only, or untyped");
      continue;
    }
    const declaration = declared.get(module);
    const expected = valueSymbol(checker,
      declaration && program.getSourceFile(declaration), name);
    if (cap.status !== "unsupported" && !upstreamPassthrough && (!expected ||
        !checker.isTypeAssignableTo(actual, checker.getTypeOfSymbol(expected)))) {
      issue("adapter-signature", id,
        `Expected ${expected ? checker.typeToString(checker.getTypeOfSymbol(expected), undefined, flags) : "a declared native value"}; got ${checker.typeToString(actual, undefined, flags)}`);
    }
    const same = adapter === wrapperExport ||
      [...exposed].some(name => adapter === bindings.get(name));
    if (!same) issue("unrouted-adapter", id,
      `Declared implementation is not the binding exposed as ${name}`);
  }
}
