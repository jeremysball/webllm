import ts from 'typescript';

const files = process.argv.slice(2);
const config = ts.readConfigFile('tsconfig.json', ts.sys.readFile);
if (config.error) throw new Error(ts.flattenDiagnosticMessageText(config.error.messageText, '\n'));
const {options, fileNames, errors} = ts.parseJsonConfigFileContent(config.config, ts.sys, '.');
if (!files.length && errors.length) {
  throw new Error(errors.map(error => ts.flattenDiagnosticMessageText(error.messageText, '\n')).join('\n'));
}
const program = ts.createProgram(files.length ? files : fileNames, options);
const checker = program.getTypeChecker();
const violations = new Set();

function anyIn(type, seen = new Set()) {
  if (seen.has(type)) return false;
  seen.add(type);
  if (type.flags & ts.TypeFlags.Any) return true;
  if (type.isUnionOrIntersection() && type.types.some(part => anyIn(part, seen))) return true;
  if (type.aliasTypeArguments?.some(part => anyIn(part, seen))) return true;
  if (type.flags & ts.TypeFlags.Object && type.objectFlags & ts.ObjectFlags.Reference) {
    return checker.getTypeArguments(type).some(part => anyIn(part, seen));
  }
  return false;
}

function isValueExpression(node) {
  // isExpression only checks the syntax kind, not the node's role.
  return (ts.isExpressionNode(node) && !ts.isDeclarationName(node))
    || (ts.isIdentifier(node) && ts.isShorthandPropertyAssignment(node.parent)
      && node.parent.name === node);
}

function inspect(file) {
  function warn(node, message) {
    const offset = typeof node === 'number' ? node : node.getStart(file);
    const {line, character} = file.getLineAndCharacterOfPosition(offset);
    violations.add(`${file.fileName}:${line + 1}:${character + 1} ${message}`);
  }
  for (const [index, line] of file.text.split(/\r?\n/).entries()) {
    const prefix = Array.from(line).slice(0, 80).join('');
    if (line.length > prefix.length) {
      const position = file.getPositionOfLineAndCharacter(index, prefix.length);
      warn(position, 'line exceeds 80 characters');
    }
  }
  function visit(node) {
    if (ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) return;
    if (node.kind === ts.SyntaxKind.AnyKeyword) warn(node, 'explicit any');
    else if (isValueExpression(node) && anyIn(checker.getTypeAtLocation(node))) {
      warn(node, 'expression resolves to any');
    } else if ((ts.isVariableDeclaration(node) || ts.isParameter(node) || ts.isBindingElement(node)
      || ts.isPropertyDeclaration(node)) && ts.isIdentifier(node.name)
      && anyIn(checker.getTypeAtLocation(node.name))) {
      warn(node, 'declaration resolves to any');
    }
    ts.forEachChild(node, visit);
  }
  visit(file);
}

const roots = program.getRootFileNames();
for (const root of roots) {
  const file = program.getSourceFile(root);
  if (file) inspect(file);
  else violations.add('TypeScript root could not be loaded: ' + root);
}
for (const failure of violations) console.error(failure);
if (violations.size) process.exitCode = 1;
