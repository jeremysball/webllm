import ts from "typescript";

import {
  assertNativeImport,
  guardNativeCalls,
  guardedNativeBinding,
  importNativeCallGuard,
} from "./native-call-transforms.mjs";

const ca = file => `coding-agent/src/${file}.ts`;

// Counts pin the affected sites so a changed import or an additional call is
// not silently left unguarded when the upstream version changes.
const calls = {
  [ca("cli/git-tui/state")]: { DiffStream: 1, rasterizeSvg: 1 },
  [ca("cli/ttsr-cli")]: { astMatch: 3 },
  [ca("daemon/modules/predict")]: { TextPredictor: 2 },
  [ca("export/ttsr")]: { astMatch: 1 },
  [ca("job-widgets/runtime")]: { LineMatcher: 1 },
  [ca("job-widgets/spec")]: { LineMatcher: 1 },
  [ca("markit/converters/docx")]: { renderHtml: 1 },
  [ca("markit/converters/epub")]: { renderHtml: 1 },
  [ca("markit/converters/pdf/index")]: { pdfToMarkdown: 1 },
  [ca("tools/ast-edit")]: { astEdit: 3 },
  [ca("tools/ast-grep")]: { astGrep: 2 },
  [ca("tools/browser/readable")]: { renderHtml: 3 },
  [ca("ui/transcript/figures/svg")]: { rasterizeSvg: 1 },
  [ca("utils/image-loading")]: { rasterizeSvg: 1 },
  [ca("utils/terminal-graphics")]: { decodeSixelToPngAsync: 1 },
  [ca("utils/video")]: { rasterizeSvg: 1 },
  "mnemopi/src/core/vector-index.ts": { vectorIndexTopK: 1 },
  "snapcompact/src/snapcompact.ts": { renderSnapcompactPng: 1, resolveSnapcompactFont: 3 },
};

function nodes(root, match) {
  const result = [];
  const visit = node => {
    if (match(node)) result.push(node);
    ts.forEachChild(node, visit);
  };
  visit(root);
  return result;
}

export default function registerNativeEditstoreTransforms(transform, _browser, capabilityModule) {
  for (const [file, bindings] of Object.entries(calls)) {
    transform(file, `required-native-${file.replace(/\.ts$/, "").replaceAll("/", "-")}`, "Require an optional native binding only at the operation that uses it, with an actionable Linux-mode error.", edit => {
      const specs = Object.entries(bindings).map(([symbol, count]) => ({ symbol, count }));
      guardNativeCalls(edit, capabilityModule, specs);
    });
  }

  transform(ca("async/notify"), "shell-notify-regex", "Report missing native line matching separately from invalid notify regex syntax.", edit => {
    const name = "LineMatcher";
    importNativeCallGuard(edit, capabilityModule, [name]);
    const { body } = edit.function("compileNotifyPattern");
    const [attempt] = body.statements;
    edit.assert(ts.isTryStatement(attempt), "expected notify syntax error handler");
    const matcher = edit.one(nodes(attempt.tryBlock, node => ts.isNewExpression(node) &&
      ts.isIdentifier(node.expression) && node.expression.text === name), "notify line matcher construction");
    edit.before(attempt, `const Matcher = ${guardedNativeBinding(name)};`);
    edit.replace(matcher.expression, "Matcher");
  });

  transform("mnemopi/src/core/mmr.ts", "mmr-reference-fallback", "Keep the upstream TypeScript reranking path when native acceleration is unavailable.", edit => {
    const name = "mmrRerankIndices";
    assertNativeImport(edit, [name]);
    const { body } = edit.function("mmrRerank");
    const branch = edit.condition(body, 'similarityFn === jaccardSimilarity && !Number.isNaN(limit) && sortedResults.every(result => (result.content ?? "").isWellFormed())');
    edit.before(branch.expression, `typeof ${name} === "function" &&`, "\t\t");
  });

  transform(ca("cli/update-cli"), "optional-binary-update-patch", "Retain the verified full-download fallback and the injected patcher when binary patching is not available.", edit => {
    const name = "applyBinaryPatch";
    importNativeCallGuard(edit, capabilityModule, [name]);
    const fallback = edit.one(nodes(edit.root, node => ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      node.left.getText() === "options.applyPatch" && node.right.getText() === name), "binary update patch fallback");
    edit.replace(fallback.right, guardedNativeBinding(name));
  });

  transform("tui/src/driver/images/store.ts", "lazy-sixel-encoder", "Check the optional SIXEL encoder only on a SIXEL encode; keep injected encoders and the existing rejected-encode fallback.", edit => {
    const name = "encodeSixelAsync";
    importNativeCallGuard(edit, capabilityModule, [name]);
    const assignment = edit.one(nodes(edit.root, node => ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.QuestionQuestionToken &&
      node.left.getText() === "options.encodeSixel" && node.right.getText() === name), "injected SIXEL encoder fallback");
    edit.replace(assignment.right, "browserSixelEncoder");
    const owner = edit.one(edit.root.statements.filter(node => ts.isClassDeclaration(node) && node.name?.text === "TerminalImages"), "TerminalImages class");
    edit.before(owner, `async function browserSixelEncoder(...args: Parameters<typeof ${name}>): ReturnType<typeof ${name}> {\n\treturn ${guardedNativeBinding(name)}(...args);\n}\n`, "");
  });
}
