import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { dirname, join, relative, resolve, sep } from "node:path";
import { pathToFileURL } from "node:url";
import ts from "typescript";

const compare = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const by = key => (a, b) => compare(a[key], b[key]);
const flags = ts.ModifierFlags;
const printer = ts.createPrinter({ removeComments: true });
const sourceExtension = /\.[cm]?[jt]sx?$/;
const declarationExtension = /\.d\.[cm]?ts$/;
const ignored = new Set([".git", "node_modules", "dist", "target", "vendor"]);

function files(dir) {
  if (!existsSync(dir)) return [];
  return readdirSync(dir, { withFileTypes: true }).flatMap(entry => {
    const path = join(dir, entry.name);
    if (entry.isDirectory() && !ignored.has(entry.name)) return files(path);
    return entry.isFile() && sourceExtension.test(entry.name) ? [path] : [];
  });
}

function modulesOf(root, pkg, manifest) {
  if (!manifest.exports || typeof manifest.exports !== "object") {
    throw new Error(`Missing exports map in ${pkg}/package.json`);
  }
  const path = (value, module) => {
    if (typeof value !== "string" || !value.startsWith("./")) {
      throw new Error(`Unsupported package export target for ${module}`);
    }
    const target = resolve(root, pkg, value);
    if (!target.startsWith(join(root, pkg) + sep) || !existsSync(target)) {
      throw new Error(`Missing package export target for ${module}: ${value}`);
    }
    return relative(root, target).split(sep).join("/");
  };
  return Object.entries(manifest.exports).map(([key, spec]) => {
    if (key !== "." && (!key.startsWith("./") || key.includes("*"))) {
      throw new Error(`Unsupported native package export key: ${key}`);
    }
    const module = manifest.name + key.slice(1);
    if (typeof spec === "string" && !sourceExtension.test(spec)) {
      return { module, declarations: null, runtime: null, asset: path(spec, module) };
    }
    if (!spec || typeof spec !== "object" ||
        Object.keys(spec).some(key => !["types", "import", "default"].includes(key)) ||
        (spec.import && spec.default && spec.import !== spec.default)) {
      throw new Error(`Unsupported native export conditions for ${module}`);
    }
    return { module, declarations: path(spec.types, module),
      runtime: path(spec.import ?? spec.default, module) };
  }).sort(by("module"));
}

function sourceCommit(root, expected) {
  let commit = expected;
  if (existsSync(join(root, ".git"))) {
    commit = execFileSync("git", ["-C", root, "rev-parse", "HEAD"],
      { encoding: "utf8" }).trim();
    if (expected && expected !== commit) {
      throw new Error(`Expected upstream commit ${expected}; checkout is ${commit}`);
    }
  }
  if (!/^[0-9a-f]{40}$/.test(commit ?? "")) {
    throw new Error("An extracted source archive requires its verified upstream commit");
  }
  return commit;
}

function alias(checker, symbol) {
  return symbol && symbol.flags & ts.SymbolFlags.Alias
    ? checker.getAliasedSymbol(symbol) : symbol;
}

function printed(node) {
  return printer.printNode(ts.EmitHint.Unspecified, node, node.getSourceFile()).trim();
}

function kindOf(node) {
  if (!node) return "value";
  if (ts.isClassDeclaration(node)) return "class";
  if (ts.isInterfaceDeclaration(node)) return "interface";
  if (ts.isTypeAliasDeclaration(node)) return "type";
  if (ts.isEnumDeclaration(node)) return "enum";
  if (ts.isFunctionDeclaration(node)) return "function";
  if (ts.isModuleDeclaration(node)) return "namespace";
  return "value";
}

function declarationShape(nodes, checker) {
  let kind = "value";
  const signatures = [];
  const members = new Map();
  for (const node of nodes) {
    kind = kindOf(node);
    if (ts.isVariableDeclaration(node) || ts.isBindingElement(node)) {
      const type = node.type ? printed(node.type) : checker.typeToString(
        checker.getTypeAtLocation(node), node, ts.TypeFormatFlags.NoTruncation);
      signatures.push(`${node.name.getText()}: ${type}`);
    } else if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
      const { factory } = ts;
      const head = ts.isClassDeclaration(node)
        ? factory.updateClassDeclaration(node, node.modifiers, node.name,
          node.typeParameters, node.heritageClauses, [])
        : factory.updateInterfaceDeclaration(node, node.modifiers, node.name,
          node.typeParameters, node.heritageClauses, []);
      signatures.push(printed(head));
      for (const member of node.members) {
        const modifiers = ts.getCombinedModifierFlags(member);
        if (modifiers & flags.Private || (member.name && ts.isPrivateIdentifier(member.name))) continue;
        const name = member.name?.getText() ?? (ts.isConstructorDeclaration(member)
          ? "constructor" : ts.SyntaxKind[member.kind]);
        const kind = ts.SyntaxKind[member.kind];
        const isStatic = !!(modifiers & flags.Static);
        const key = `${name}:${kind}:${isStatic}`;
        const entry = members.get(key) ?? { name, kind, static: isStatic, signatures: [] };
        entry.signatures.push(printed(member));
        members.set(key, entry);
      }
    } else {
      signatures.push(printed(node));
    }
  }
  return { kind, signatures, members: [...members].sort(([a], [b]) => compare(a, b)).map(([, value]) => value) };
}

function compiler(root, moduleList, input, nativeFiles) {
  const declarations = new Map(moduleList.filter(item => item.declarations)
    .map(item => [item.module, join(root, item.declarations)]));
  const options = { allowJs: true, noEmit: true, noResolve: true, strict: true,
    skipLibCheck: true, target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.Preserve,
    moduleResolution: ts.ModuleResolutionKind.Bundler, types: [] };
  const host = ts.createCompilerHost(options);
  host.resolveModuleNames = (names, importer) => names.map(name => {
    const file = declarations.get(name);
    return file ? { resolvedFileName: file, extension: ts.Extension.Dts }
      : ts.resolveModuleName(name, importer, options, host).resolvedModule;
  });
  // JS and .d.ts share the upstream filenames; each needs its own TS program
  // because the compiler prefers declarations when it deduplicates inputs.
  const typeProgram = ts.createProgram([...input, ...nativeFiles.filter(path =>
    declarationExtension.test(path))], options, host);
  const runtimeProgram = ts.createProgram(nativeFiles.filter(path =>
    !declarationExtension.test(path)), options, host);
  return { typeProgram, runtimeProgram };
}

function exportsOf(program, root, file) {
  const source = program.getSourceFile(join(root, file));
  const checker = program.getTypeChecker();
  const symbol = source && checker.getSymbolAtLocation(source);
  if (!symbol) throw new Error(`Compiler cannot identify native module: ${file}`);
  const errors = program.getSyntacticDiagnostics(source);
  if (errors.length) throw new Error(`${file}: ${ts.flattenDiagnosticMessageText(errors[0].messageText, "\n")}`);
  return new Map(checker.getExportsOfModule(symbol).map(symbol => [symbol.name, symbol]));
}

function importedModule(expression) {
  if (!ts.isCallExpression(expression)) return null;
  const literal = expression.arguments[0];
  if (!literal || !ts.isStringLiteralLike(literal)) return null;
  const callee = expression.expression;
  if (callee.kind === ts.SyntaxKind.ImportKeyword) return { literal, kind: "dynamic-import" };
  if (expression.arguments.length !== 1) return null;
  if ((ts.isIdentifier(callee) && callee.text === "require") ||
      (ts.isPropertyAccessExpression(callee) && callee.name.text === "require" &&
       ts.isMetaProperty(callee.expression) && callee.expression.keywordToken === ts.SyntaxKind.ImportKeyword)) {
    return { literal, kind: "require" };
  }
  return null;
}

function useKind(node) {
  let child = node;
  for (let outer = node.parent; outer; child = outer, outer = outer.parent) {
    if (ts.isExpressionWithTypeArguments(outer) && ts.isHeritageClause(outer.parent)) {
      return outer.parent.token === ts.SyntaxKind.ExtendsKeyword &&
        ts.isClassLike(outer.parent.parent) ? "read" : "type";
    }
    if (ts.isTypeNode(outer)) return "type";
    if (ts.isCallExpression(outer)) return outer.expression === child ? "call" : "read";
    if (ts.isNewExpression(outer)) return outer.expression === child ? "construct" : "read";
    if (!ts.isQualifiedName(outer) && !ts.isParenthesizedExpression(outer) &&
        !ts.isNonNullExpression(outer) && !ts.isAsExpression(outer) &&
        !ts.isTypeAssertionExpression(outer) && !ts.isSatisfiesExpression(outer)) break;
  }
  return "read";
}

function recordUsage(root, program, files, modules, pkg, records, declaredOwners) {
  const checker = program.getTypeChecker();
  const edges = new Map();
  const assets = new Set(modules.filter(item => item.asset).map(item => item.module));
  const tracked = module => module === pkg || module.startsWith(`${pkg}/`);
  for (const file of files) {
    const source = program.getSourceFile(file);
    if (!source) throw new Error(`Compiler did not load native consumer: ${file}`);
    const path = relative(root, file).split(sep).join("/");
    const scope = /(?:^|\/)(?:tests?|bench|examples|fixtures)(?:\/|$)|\.(?:test|spec)\./.test(path)
      ? "test" : /^packages\/[^/]+\/src\//.test(path) ? "production" : "tooling";
    const line = node => source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
    const local = new Map();
    const namespace = new Map();
    const moduleCalls = new Set();
    const record = (id, node, kind, member) => {
      const target = records.get(id);
      if (!target) return;
      const key = `${path}:${kind}:${member ?? ""}`;
      const old = target.get(key);
      const at = line(node);
      if (!old || at < old.line) {
        target.set(key, { path, line: at, kind, scope, ...(member && { member }) });
      }
    };
    const edge = (module, node, kind) => {
      const at = line(node);
      edges.set(`${path}:${at}:${kind}:${module}`, { module, path, line: at, kind, scope });
    };
    function bind(module, name, node, kind) {
      const id = `${module}#${name}`;
      if (!records.has(id) && !assets.has(module)) {
        throw new Error(`Unknown native export ${id} imported by ${path}:${line(node)}`);
      }
      record(id, node, kind);
      const symbol = checker.getSymbolAtLocation(node);
      if (symbol) local.set(symbol, id);
    }
    function moduleBinding(module, name, kind) {
      if (ts.isIdentifier(name)) {
        const symbol = checker.getSymbolAtLocation(name);
        if (symbol) namespace.set(symbol, module);
      } else if (ts.isObjectBindingPattern(name)) {
        for (const item of name.elements) {
          if (item.dotDotDotToken) continue;
          const property = item.propertyName ?? item.name;
          if (ts.isIdentifier(item.name) &&
              (ts.isIdentifier(property) || ts.isStringLiteralLike(property))) {
            bind(module, property.text, item.name, kind);
          }
        }
      }
    }
    function bindings(node) {
      if (ts.isImportDeclaration(node) && ts.isStringLiteralLike(node.moduleSpecifier)) {
        const module = node.moduleSpecifier.text;
        const clause = node.importClause;
        if (tracked(module)) {
          const named = clause?.namedBindings;
          const namedOnlyTypes = !clause?.name && named && ts.isNamedImports(named) &&
            named.elements.length > 0 && named.elements.every(item => item.isTypeOnly);
          const kind = clause?.isTypeOnly || namedOnlyTypes ? "type-import" : "import";
          edge(module, node, clause ? kind : "side-effect");
          if (clause?.name) bind(module, "default", clause.name, kind);
          if (named && ts.isNamespaceImport(named)) moduleBinding(module, named.name, kind);
          if (named && ts.isNamedImports(named)) for (const item of named.elements) {
            bind(module, (item.propertyName ?? item.name).text, item.name,
              item.isTypeOnly ? "type-import" : kind);
          }
        }
      } else if (ts.isExportDeclaration(node) && node.moduleSpecifier && ts.isStringLiteralLike(node.moduleSpecifier)) {
        const module = node.moduleSpecifier.text;
        if (tracked(module)) {
          const named = node.exportClause;
          const namedOnlyTypes = named && ts.isNamedExports(named) &&
            named.elements.length > 0 && named.elements.every(item => item.isTypeOnly);
          edge(module, node, node.isTypeOnly || namedOnlyTypes ? "type-reexport" : "reexport");
          if (node.exportClause && ts.isNamedExports(node.exportClause)) for (const item of node.exportClause.elements) {
            record(`${module}#${(item.propertyName ?? item.name).text}`, item,
              item.isTypeOnly || node.isTypeOnly ? "type-reexport" : "reexport");
          } else if (!node.exportClause) for (const id of records.keys()) {
            if (id.startsWith(`${module}#`)) record(id, node, node.isTypeOnly ? "type-reexport" : "reexport");
          }
        }
      } else if (ts.isImportEqualsDeclaration(node) && ts.isExternalModuleReference(node.moduleReference) &&
          node.moduleReference.expression && ts.isStringLiteralLike(node.moduleReference.expression) &&
          tracked(node.moduleReference.expression.text)) {
        const module = node.moduleReference.expression.text;
        const kind = node.isTypeOnly ? "type-import" : "require";
        edge(module, node, kind);
        moduleBinding(module, node.name, kind);
      } else if (ts.isImportTypeNode(node) && ts.isLiteralTypeNode(node.argument) &&
          ts.isStringLiteralLike(node.argument.literal) && tracked(node.argument.literal.text)) {
        const module = node.argument.literal.text;
        edge(module, node, "type-import");
        if (node.qualifier) {
          let name = node.qualifier;
          while (ts.isQualifiedName(name)) name = name.left;
          record(`${module}#${name.text}`, name, "type");
        }
      } else {
        const imported = importedModule(node);
        if (imported && tracked(imported.literal.text)) {
          const module = imported.literal.text;
          moduleCalls.add(node);
          edge(module, node, imported.kind);
          let value = node;
          while (ts.isParenthesizedExpression(value.parent) || ts.isAwaitExpression(value.parent)) value = value.parent;
          if (ts.isVariableDeclaration(value.parent)) moduleBinding(module, value.parent.name, "import");
          if (ts.isPropertyAccessExpression(value.parent)) {
            const property = value.parent;
            record(`${module}#${property.name.text}`, property, useKind(property));
          }
        }
      }
      ts.forEachChild(node, bindings);
    }
    function references(node) {
      if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node) || moduleCalls.has(node)) return;
      if (ts.isIdentifier(node)) {
        const symbol = checker.getSymbolAtLocation(node);
        const id = local.get(symbol);
        const parent = node.parent;
        if (id && !ts.isBindingElement(parent) && !ts.isVariableDeclaration(parent)) {
          record(id, node, useKind(node));
        } else if (id && ts.isVariableDeclaration(parent) && parent.initializer === node) {
          record(id, node, "read");
        }
        const module = namespace.get(symbol);
        if (module && ts.isPropertyAccessExpression(parent) && parent.expression === node) {
          record(`${module}#${parent.name.text}`, node, useKind(parent));
        } else if (module && ts.isQualifiedName(parent) && parent.left === node) {
          record(`${module}#${parent.right.text}`, node, "type");
        } else if (module && ts.isElementAccessExpression(parent) && ts.isStringLiteralLike(parent.argumentExpression)) {
          record(`${module}#${parent.argumentExpression.text}`, node, useKind(parent));
        }
        if ((ts.isPropertyAccessExpression(parent) && parent.name === node) || ts.isPropertyAssignment(parent)) {
          for (const declaration of symbol?.declarations ?? []) {
            const owner = declaredOwners.get(declaration.parent);
            if (!owner) continue;
            for (const id of owner) record(id, node, useKind(parent), node.text);
          }
        }
      }
      ts.forEachChild(node, references);
    }
    bindings(source);
    references(source);
  }
  return [...edges.values()].sort(locationOrder);
}

const locationOrder = (a, b) => compare(a.path, b.path) || a.line - b.line ||
  compare(a.kind, b.kind) || compare(a.module ?? a.member ?? "", b.module ?? b.member ?? "");

export function inventory(sourceRoot, { commit } = {}) {
  const root = resolve(sourceRoot);
  const pkg = "packages/natives";
  const manifest = JSON.parse(readFileSync(join(root, pkg, "package.json"), "utf8"));
  const upstream = { package: manifest.name, version: manifest.version, commit: sourceCommit(root, commit) };
  const modules = modulesOf(root, pkg, manifest);
  const native = join(root, pkg, "native");
  const upstreamFiles = ["packages", "scripts"].flatMap(dir => files(join(root, dir)));
  const consumers = upstreamFiles.filter(file => !file.startsWith(native + sep) &&
    !declarationExtension.test(file) && readFileSync(file, "utf8").includes(upstream.package));
  const { typeProgram, runtimeProgram } = compiler(root, modules, consumers, files(native));
  const checker = typeProgram.getTypeChecker();
  // Record static references in direct consumers, not a runtime call graph.
  const declaredOwners = new Map();
  const records = new Map();
  const exports = [];
  for (const { module, declarations, runtime } of modules) {
    if (!declarations) continue;
    const types = exportsOf(typeProgram, root, declarations);
    const values = exportsOf(runtimeProgram, root, runtime);
    for (const name of new Set([...types.keys(), ...values.keys()])) {
      const id = `${module}#${name}`;
      const symbol = alias(checker, types.get(name));
      const isRuntime = values.has(name);
      if (isRuntime && !symbol) throw new Error(`Native runtime export ${id} lacks a declaration`);
      const nodes = symbol?.getDeclarations() ?? [];
      if (!nodes.length) throw new Error(`Compiler cannot resolve native export ${id}`);
      if (!isRuntime && symbol.flags & ts.SymbolFlags.Value) throw new Error(`Native value declaration ${id} lacks a runtime export`);
      for (const node of nodes) {
        if (ts.isClassDeclaration(node) || ts.isInterfaceDeclaration(node)) {
          const owners = declaredOwners.get(node) ?? [];
          owners.push(id);
          declaredOwners.set(node, owners);
        }
      }
      records.set(id, new Map());
      exports.push({ id, module, name, ...declarationShape(nodes, checker), runtime: isRuntime });
    }
  }
  const imports = recordUsage(root, typeProgram, consumers, modules, upstream.package, records, declaredOwners);
  exports.sort(by("id"));
  for (const item of exports) item.usage = [...records.get(item.id).values()].sort(locationOrder);
  return { schemaVersion: 1, upstream, modules, exports, imports };
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const [root, commit, ...extra] = process.argv.slice(2);
  if (!root || extra.length) throw new Error("Usage: node scripts/omp-compat/surface.mjs <upstream-root> [commit]");
  process.stdout.write(`${JSON.stringify(inventory(root, { commit }), null, 2)}\n`);
}
