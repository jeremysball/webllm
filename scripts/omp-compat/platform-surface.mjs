import { existsSync, readdirSync, readFileSync } from "node:fs";
import { builtinModules } from "node:module";
import { join, relative } from "node:path";
import ts from "typescript";

const builtin = new Set(builtinModules.map(name => name.replace(/^node:/, "")));
const globals = new Set(["Bun", "Deno", "process", "require", "__dirname",
  "__filename", "module", "exports"]);
const sourceFile = /\.(?:[cm]?[jt]sx?)$/;
const testFile = /\.(?:bench|spec|test)\.[cm]?[jt]sx?$/;
const runtimeDependencies = ["dependencies", "optionalDependencies", "peerDependencies"];

function jsonc(path) {
  const { config, error } = ts.parseConfigFileTextToJson(path,
    readFileSync(path, "utf8"));
  if (error) throw new Error(`Invalid upstream metadata: ${path}`);
  return config;
}

function packageDirs(root) {
  const packages = join(root, "packages");
  return [root, ...readdirSync(packages, { withFileTypes: true })
    .filter(entry => entry.isDirectory())
    .map(entry => join(packages, entry.name))];
}

function readSourceDirs(path, files) {
  if (!existsSync(path)) return;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (["node_modules", "fixtures", "__fixtures__", "__tests__", "tests",
      "bench"].includes(entry.name)) continue;
    const file = join(path, entry.name);
    if (entry.isDirectory()) readSourceDirs(file, files);
    if (entry.isFile() && sourceFile.test(file) && !testFile.test(file) &&
      !/\.d\.[cm]?ts$/.test(file)) files.add(file);
  }
}

function add(collection, id, path) {
  let paths = collection.get(id);
  if (!paths) collection.set(id, paths = new Set());
  paths.add(path);
}

function rows(collection) {
  return Array.from(collection, ([id, paths]) => ({
    id, paths: [...paths].sort(),
  })).sort((a, b) => a.id.localeCompare(b.id, "en"));
}

function staticText(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    const left = staticText(node.left);
    const right = staticText(node.right);
    if (left !== undefined && right !== undefined) return left + right;
  }
}

function property(node) {
  const parent = node.parent;
  if (ts.isPropertyAccessExpression(parent) && parent.expression === node) {
    return parent.name.text;
  }
  if (ts.isElementAccessExpression(parent) && parent.expression === node) {
    return staticText(parent.argumentExpression) ?? "[dynamic]";
  }
}

function moduleId(specifier) {
  if (specifier.startsWith("bun:") || specifier.startsWith("node:") ||
      specifier === "bun") return specifier;
  if (builtin.has(specifier)) return `node:${specifier}`;
  if (/\.(?:node|dylib|so|dll)(?:$|[?#])/.test(specifier)) {
    return `addon:${specifier}`;
  }
}

function importIsRuntime(clause) {
  if (!clause) return true;
  if (clause.isTypeOnly) return false;
  return !!(clause.name || !clause.namedBindings ||
    ts.isNamespaceImport(clause.namedBindings) ||
    clause.namedBindings.elements.some(binding => !binding.isTypeOnly));
}

function platformPackages(lock, seeds, dependencies) {
  const packages = lock.packages ?? {};
  const visited = new Set();
  // A nested Bun lock key is <parent lock key>/<dependency name>; package
  // names can themselves be scoped. Follow matching parents before root.
  function visit(name, parent) {
    let key;
    while (parent) {
      const nested = `${parent}/${name}`;
      if (Object.hasOwn(packages, nested)) {
        key = nested;
        break;
      }
      parent = parent.replace(/(?:^|\/)(?:@[^/]+\/)?[^/]+$/, "");
    }
    key ??= name;
    const record = packages[key];
    if (!Array.isArray(record) || visited.has(key)) return;
    visited.add(key);
    const metadata = record[2];
    if (!metadata || typeof metadata !== "object") return;
    if (metadata.cpu || metadata.os || metadata.libc || metadata.gypfile ||
      metadata.binary || metadata.napi || metadata.hasInstallScript) {
      add(dependencies, `platform-package:${name}`, "bun.lock");
    }
    for (const field of runtimeDependencies) {
      for (const child of Object.keys(metadata[field] ?? {})) visit(child, key);
    }
  }
  for (const name of seeds) visit(name, "");
}

function inspectSource(source, checker, path, apis, dependencies) {
  const namespaceImports = new Map();
  const namespaceNames = new Set(globals);
  namespaceNames.add("globalThis");
  const addApi = (module, name) => {
    if (module.startsWith("addon:")) add(dependencies, module, path);
    else add(apis, `${module}#${name}`, path);
  };
  function recordImport(specifier, clause) {
    const module = moduleId(specifier);
    if (!module || !importIsRuntime(clause)) return;
    if (!clause) {
      addApi(module, "*");
      return;
    }
    if (clause.name) {
      addApi(module, "default");
      namespaceNames.add(clause.name.text);
      namespaceImports.set(checker.getSymbolAtLocation(clause.name), module);
    }
    const bindings = clause.namedBindings;
    if (!bindings) return;
    if (ts.isNamespaceImport(bindings)) {
      addApi(module, "*");
      namespaceNames.add(bindings.name.text);
      namespaceImports.set(checker.getSymbolAtLocation(bindings.name), module);
    } else {
      for (const binding of bindings.elements) {
        if (!binding.isTypeOnly) {
          addApi(module, (binding.propertyName ?? binding.name).text);
        }
      }
    }
  }
  for (const statement of source.statements) {
    if (ts.isImportDeclaration(statement) &&
        ts.isStringLiteralLike(statement.moduleSpecifier)) {
      recordImport(statement.moduleSpecifier.text, statement.importClause);
    }
  }
  function globalName(node, name) {
    return ts.isIdentifier(node) && node.text === name &&
      !checker.getSymbolAtLocation(node);
  }
  function isMetaRequire(node) {
    return ts.isPropertyAccessExpression(node) && node.name.text === "require" &&
      ts.isMetaProperty(node.expression) &&
      node.expression.keywordToken === ts.SyntaxKind.ImportKeyword &&
      node.expression.name.text === "meta";
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isTypeNode(node)) return;
    if (ts.isExportDeclaration(node)) {
      if (!node.isTypeOnly && node.moduleSpecifier &&
          ts.isStringLiteralLike(node.moduleSpecifier)) {
        const module = moduleId(node.moduleSpecifier.text);
        if (module) {
          if (node.exportClause && ts.isNamedExports(node.exportClause)) {
            for (const element of node.exportClause.elements) {
              if (!element.isTypeOnly) {
                addApi(module, (element.propertyName ?? element.name).text);
              }
            }
          } else addApi(module, "*");
        }
      }
      return;
    }
    if (ts.isCallExpression(node) && node.arguments.length &&
        (node.expression.kind === ts.SyntaxKind.ImportKeyword ||
          globalName(node.expression, "require") ||
          isMetaRequire(node.expression))) {
      const text = staticText(node.arguments[0]);
      if (text !== undefined) {
        const module = moduleId(text);
        if (module) addApi(module, "*");
      } else {
        addApi("loader", isMetaRequire(node.expression) ? "import.meta.require" :
          node.expression.kind === ts.SyntaxKind.ImportKeyword ? "import" :
            "require");
      }
    }
    if (ts.isIdentifier(node) && namespaceNames.has(node.text) &&
        !ts.isDeclarationName(node) && ts.isExpressionNode(node)) {
      const symbol = checker.getSymbolAtLocation(node);
      const imported = symbol && namespaceImports.get(symbol);
      const member = property(node);
      if (imported && member) addApi(imported, member);
      if (!symbol && globals.has(node.text)) {
        addApi(`global:${node.text}`, member ?? "*");
      }
      if (!symbol && node.text === "globalThis" && member &&
          globals.has(member)) {
        addApi(`global:${member}`, property(node.parent) ?? "*");
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}

export function inventoryPlatform(root, nativeModules) {
  // Upstream publishes the native JS wrappers outside its usual src trees.
  // The native inventory provides the exact runtime entrypoints, not .d.ts
  // declarations or the Bun host loader that the browser replaces.
  const files = new Set(nativeModules.flatMap(({ runtime }) =>
    runtime ? [join(root, runtime)] : []));
  const dependencies = new Map();
  const platformApis = new Map();
  const seeds = new Set();
  for (const dir of packageDirs(root)) {
    const manifest = join(dir, "package.json");
    const pkg = jsonc(manifest);
    const path = relative(root, manifest);
    readSourceDirs(join(dir, "src"), files);
    // A dependency without native metadata can still load a binary at runtime.
    // Inventory all direct production dependencies rather than assume it is JS.
    for (const field of runtimeDependencies) {
      for (const name of Object.keys(pkg[field] ?? {})) {
        add(dependencies, `dependency:${name}`, path);
        seeds.add(name);
      }
    }
    if (pkg.gypfile || pkg.binary || pkg.napi || pkg.os || pkg.cpu || pkg.libc) {
      add(dependencies, `platform-package:${pkg.name}`, path);
    }
  }
  const lockPath = join(root, "bun.lock");
  if (existsSync(lockPath)) {
    platformPackages(jsonc(lockPath), seeds, dependencies);
  }
  const program = ts.createProgram([...files], {
    allowJs: true, noLib: true, noResolve: true, types: [],
    target: ts.ScriptTarget.ESNext, module: ts.ModuleKind.ESNext,
  });
  const checker = program.getTypeChecker();
  for (const source of program.getSourceFiles()) {
    inspectSource(source, checker, relative(root, source.fileName), platformApis,
      dependencies);
  }
  return { dependencies: rows(dependencies), platformApis: rows(platformApis) };
}
