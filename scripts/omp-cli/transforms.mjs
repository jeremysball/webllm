import { readFile } from "node:fs/promises";
import { join } from "node:path";
import ts from "typescript";
import { browserCapabilityModule } from "./module-map.mjs";
import registerNativeDesktopTransforms from "./native-desktop-transforms.mjs";
import registerNativeEditstoreTransforms from "./native-editstore-transforms.mjs";
import registerNativeIsolationTransforms from "./native-isolation-transforms.mjs";
import registerNativeShellTransforms from "./native-shell-transforms.mjs";
import registerNativeVcsTransforms from "./native-vcs-transforms.mjs";
import registerNetworkTransforms from "./network-transforms.mjs";

const browser = 'Bun.version.endsWith("-browser")';
// Target bun marks bun:* imports external before onResolve runs. Deliberately
// keep optional host APIs out of the static graph; do not emulate FFI/JSC.
const builtin = name => `import.meta.require("bun:" + ${JSON.stringify(name)})`;
const ast = (file, source) => ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
const matches = (node, guard) => node !== undefined && shape(node) === expectedShape(guard);

function tokens(node, output) {
  const children = node.getChildren();
  if (children.length) {
    for (const child of children) if (child.kind !== ts.SyntaxKind.JSDoc) tokens(child, output);
  } else if (node.kind !== ts.SyntaxKind.SyntaxList) {
    output.push([node.kind, ts.isStringLiteral(node) ? node.text : node.getText()]);
  }
}
function shape(node) {
  const output = [];
  tokens(node, output);
  return JSON.stringify(output);
}
const patterns = new Map();
function expectedShape(source) {
  let result = patterns.get(source);
  if (result === undefined) {
    const example = ast("expression.ts", `const __ = ${source};`);
    if (example.parseDiagnostics.length || example.statements.length !== 1) {
      throw new Error(`Invalid transform expression: ${source}`);
    }
    result = shape(example.statements[0].declarationList.declarations[0].initializer);
    patterns.set(source, result);
  }
  return result;
}

function all(scope, predicate) {
  const found = [];
  function visit(node) {
    if (predicate(node)) found.push(node);
    ts.forEachChild(node, visit);
  }
  visit(scope);
  return found;
}
const nameIs = (node, name) => node.name?.getText() === name;
const statementOf = decl => decl.parent.parent;

class Edit {
  constructor(file, id, source) {
    this.file = file;
    this.id = id;
    this.source = source;
    this.root = this.parse(source);
    this.edits = [];
  }
  assert(ok, message) {
    if (!ok) throw new Error(`[${this.id}] ${this.file}: ${message}`);
  }
  parse(source) {
    const parsed = ast(this.file, source);
    this.assert(!parsed.parseDiagnostics.length, parsed.parseDiagnostics[0]?.messageText);
    return parsed;
  }
  one(nodes, label) {
    this.assert(nodes.length === 1, `expected exactly one ${label}, found ${nodes.length}`);
    return nodes[0];
  }
  function(name) {
    return this.one(this.root.statements.filter(node => ts.isFunctionDeclaration(node) && nameIs(node, name) && node.body),
      `top-level ${name} function`);
  }
  method(owner, name) {
    const cls = this.one(this.root.statements.filter(node => ts.isClassDeclaration(node) && nameIs(node, owner)), `class ${owner}`);
    return this.one(cls.members.filter(node => ts.isMethodDeclaration(node) && nameIs(node, name) && node.body), `${owner}.${name} method`);
  }
  declaration(scope, name) {
    // Direct statements only; never apply a guard inside a different function,
    // callback, or branch just because it has the same variable name.
    const statements = scope.statements ?? scope.body.statements;
    const nodes = statements.filter(ts.isVariableStatement)
      .flatMap(node => [...node.declarationList.declarations]).filter(node => nameIs(node, name));
    const decl = this.one(nodes, `${name} declaration in ${scope.name?.getText() ?? "module"}`);
    this.assert(statementOf(decl).declarationList.declarations.length === 1 && decl.initializer,
      `expected a standalone initialized ${name} declaration`);
    return decl;
  }
  initializer(scope, name, expected) {
    const decl = this.declaration(scope, name);
    this.assert(matches(decl.initializer, expected), `expected ${name} initializer ${expected}`);
    return decl.initializer;
  }
  condition(scope, expected) {
    return this.one(scope.statements.filter(node => ts.isIfStatement(node) && matches(node.expression, expected)),
      `if (${expected}) in its owning block`);
  }
  namedImport(module, expected) {
    const dep = this.one(this.root.statements.filter(node => ts.isImportDeclaration(node) && node.moduleSpecifier.text === module),
      `${module} import declaration`);
    const clause = dep.importClause;
    const named = clause?.namedBindings;
    this.assert(clause && !clause.isTypeOnly && !clause.name && named && ts.isNamedImports(named), `expected named ${module} bindings`);
    const actual = named.elements.map(e => `${e.isTypeOnly ? "type " : ""}${e.propertyName ? `${e.propertyName.text} as ` : ""}${e.name.text}`);
    this.assert(actual.toSorted().join(", ") === expected.toSorted().join(", "),
      `expected ${module} bindings ${expected.join(", ")}; got ${actual.join(", ")}`);
    return dep;
  }
  range(start, end, code) {
    this.edits.push({ start, end, code });
  }
  replace(node, code) {
    this.range(node.getStart(), node.end, code);
  }
  before(node, code, indent = "\t") {
    const start = node.getStart();
    this.range(start, start, `${code}\n${indent}`);
  }
  after(node, code, indent = "\t") {
    this.range(node.end, node.end, `\n${indent}${code}`);
  }
  finish() {
    this.assert(this.edits.length > 0, "transform produced no edits");
    const parts = [];
    let position = 0;
    for (const { start, end, code } of this.edits.sort((a, b) => a.start - b.start)) {
      this.assert(start >= position && this.source.slice(start, end) !== code, "overlapping or ineffective edit");
      parts.push(this.source.slice(position, start), code);
      position = end;
    }
    parts.push(this.source.slice(position));
    const output = parts.join("");
    this.parse(output);
    return output;
  }
}

const ca = file => `coding-agent/src/${file}.ts`;
const transforms = new Map();
const transformIds = new Set();
function transform(file, id, reason, apply) {
  if (transformIds.has(id)) throw new Error(`Duplicate browser transform ID ${id}`);
  if (!reason?.trim()) throw new Error(`Browser transform ${id} needs a reason`);
  transformIds.add(id);
  let recipes = transforms.get(file);
  if (!recipes) transforms.set(file, recipes = []);
  recipes.push({ id, reason, apply });
}

transform(ca("cli"), "browser-cli", "Treat Run Bun's host suffix as metadata; reject the desktop daemon worker before IPC.", edit => {
  const semver = "Bun.semver.order(Bun.version, MIN_BUN_VERSION) < 0";
  const { expression } = edit.condition(edit.root, semver);
  edit.replace(expression.left.arguments[0], 'Bun.version.replace(/-browser$/, "")');
  const worker = edit.function("runWorkerEntrypoint");
  const { thenStatement } = edit.condition(worker.body, "arg === DAEMON_WORKER_ARG");
  edit.assert(ts.isBlock(thenStatement) && thenStatement.statements.length, "expected daemon branch body");
  edit.before(thenStatement.statements[0], `if (${browser}) throw new Error("The OMP daemon requires Linux mode.");`, "\t\t");
});

transform(ca("exec/bash-executor"), "browser-shell", "Use only the authorized VFS shell, not direnv/profile hooks, configured host shells, daemon tracking, or unregistered trace APIs.", edit => {
  const preflight = edit.function("applyDirenvPreflight");
  const prefix = edit.declaration(preflight, "withPrefix");
  edit.assert(ts.isArrowFunction(prefix.initializer), "expected command prefix function");
  edit.before(statementOf(prefix), `if (${browser}) {
		if (opts.commandPrefix) throw new Error("Configured shell prefixes are not available in browser OMP.");
		return { command, env: opts.callerEnv };
	}`);
  const run = edit.function("executeBash");
  const minimizer = edit.declaration(run, "minimizer");
  edit.assert(ts.isConditionalExpression(minimizer.initializer) && matches(minimizer.initializer.condition, "options?.minimize === false"),
    "expected minimizer branch after PTY selection");
  edit.before(statementOf(minimizer), `const browser = ${browser};
	if (browser && (cfgShellPath.get(settings) || usePty)) {
		throw new Error("Configured host shells and PTYs are not available in browser OMP.");
	}`);
  const final = edit.declaration(run, "finalCommand");
  const { initializer } = final;
  edit.assert(ts.isConditionalExpression(initializer) && matches(initializer.whenTrue, "buildUserShellCommand(shell, args, preflight.command)"),
    "expected login-shell wrapping branch");
  edit.before(statementOf(final), `const wrapUserShell = ${initializer.condition.getText()};
	if (browser && wrapUserShell && shell !== "sh") throw new Error("Host login shells are not available in browser OMP.");`);
  edit.replace(initializer.condition, "wrapUserShell && !browser");
  const tracking = edit.initializer(run, "touchTracked", "Boolean(options?.filesystem?.onFileChange)");
  edit.replace(tracking, `!browser && ${tracking.getText()}`);
  const controller = edit.initializer(run, "controller", "launch && shellJobController(launch.manager)");
  edit.replace(controller, `!browser && ${controller.getText()}`);
  const trace = edit.initializer(run, "runTrace", "options?.onTrace ? new RunTrace(finalCommand) : undefined");
  edit.replace(trace.condition, 'options?.onTrace && typeof RunTrace === "function"');
});

transform(ca("tools/bash"), "optional-pipe-taps", "Keep the real managed job and output journal when native per-pipe taps are absent.", edit => {
  const job = edit.method("BashTool", "#startManagedBashJob");
  const streams = edit.initializer(job, "streams", "new PipeStreams()");
  edit.replace(streams, `typeof PipeStreams === "function" ? ${streams.getText()} : undefined`);
  const pipeSources = edit.initializer(job, "pipeSources", "sanitizeOutput ? undefined : new PipeTextSources(streams)");
  edit.replace(pipeSources.condition, "sanitizeOutput || !streams");
});

transform(ca("utils/shell-snapshot"), "no-host-profile", "A browser directory grant does not authorize loading a host shell's login profile.", edit => {
  const snapshot = edit.function("getOrCreateSnapshot");
  const { expression } = edit.condition(snapshot.body, 'process.platform === "win32"');
  edit.replace(expression, `${expression.getText()} || ${browser}`);
});

transform(ca("debug/debug-request"), "no-debug-posix-signal", "Do not register a debug readiness marker: another process cannot signal a browser worker.", edit => {
  const register = edit.function("registerDebugSignal");
  const time = edit.initializer(register, "startedAt", "processStartTime(process.pid)");
  edit.before(statementOf(time.parent), `if (${browser}) return;`);
});

transform(ca("utils/grammars"), "linked-grammars-only", "Use stock linked WASI parsers, not external parsers requiring a native dynamic loader.", edit => {
  for (const name of ["ensureGrammar", "ensureGrammars"]) {
    const { body } = edit.function(name);
    edit.assert(body.statements.length, `missing ${name} implementation`);
    edit.before(body.statements[0], `if (${browser}) return false;`);
  }
  const note = edit.function("missingGrammarsNote");
  const output = 'Skipped ${languages.join(", ")} files: grammar could not be downloaded (offline?); results exclude them.';
  const result = edit.one(note.body.statements.filter(node => ts.isReturnStatement(node) && matches(node.expression, `\`${output}\``)), "missing parser return note");
  edit.before(result, `const reason = ${browser} ? "grammar is not built into browser OMP" : "grammar could not be downloaded (offline?)";`);
  edit.replace(result.expression, '`Skipped ${languages.join(", ")} files: ${reason}; results exclude them.`');
});

transform(ca("stream/publisher"), "no-host-stream-socket", "Browser workers cannot publish over the desktop stream IPC socket.", edit => {
  const { body } = edit.function("openStreamSocket");
  edit.assert(body.statements.length, "missing stream socket implementation");
  edit.before(body.statements[0], `if (${browser}) return null;`);
});

for (const [name, owner, binding, error] of [
  ["stream", "Stream", "{ flags }", 'new CliUsageError("omp stream requires Linux mode.")'],
  ["ps", "Ps", "{ args, flags }", 'new Error("omp ps requires Linux mode.")'],
]) {
  transform(ca(`commands/${name}`), `no-host-${name}`, "Preserve normal argument/help parsing, then reject desktop IPC before auth or connection.", edit => {
    const run = edit.method(owner, "run");
    const parse = edit.initializer(run, binding, `await this.parse(${owner})`);
    edit.after(statementOf(parse.parent), `if (${browser}) throw ${error};`, "\t\t");
  });
}

transform(ca("task/settings"), "browser-mesh-preference", "Keep stored preference, but suppress cross-instance behavior in all browser reads/listeners via the upstream setting's map().", edit => {
  const setting = edit.declaration(edit.root, "cfgTaskCrossInstance");
  const stmt = statementOf(setting);
  const { initializer: call } = setting;
  const object = call.arguments?.[0];
  edit.assert(ts.isCallExpression(call) && matches(call.expression, "register") && call.arguments.length === 1 && ts.isObjectLiteralExpression(object),
    "expected registered cross-instance setting metadata");
  const property = name => edit.one(object.properties.filter(node => ts.isPropertyAssignment(node) && nameIs(node, name)), `${name} setting property`);
  edit.assert(matches(property("id").initializer, '"task.crossInstance"') && matches(property("type").initializer, '"boolean"') &&
    matches(property("default").initializer, "true"), "unexpected cross-instance setting identity/type/default");
  const { initializer: ui } = property("ui");
  edit.assert(ts.isObjectLiteralExpression(ui), "expected cross-instance setting UI metadata");
  const exported = edit.one(stmt.modifiers?.filter(node => node.kind === ts.SyntaxKind.ExportKeyword) ?? [], "export modifier");
  edit.range(exported.getStart(), stmt.declarationList.getStart(), "");
  edit.replace(setting.name, "taskCrossInstance");
  edit.replace(ui, `${browser} ? undefined : ${ui.getText()}`);
  edit.after(stmt, `export const cfgTaskCrossInstance = ${browser} ? taskCrossInstance.map(() => false) : taskCrossInstance;`, "");
});

transform(ca("internal-urls/agent-protocol"), "browser-agent-addresses", "Route same-session/PID addresses and reject desktop peers without touching the local artifact supersession helper.", edit => {
  const owner = "AgentProtocolHandler";
  const locate = edit.method(owner, "locate");
  const [url, context] = locate.parameters;
  edit.assert(url && nameIs(url, "url") && context && nameIs(context, "context"), "expected locate URL and context bindings");
  // Reuse the lookup expression without moving the desktop path.
  const registry = edit.initializer(locate, "registry", "context?.agentRegistry ?? AgentRegistry.global()");
  const guard = edit.condition(locate.body, 'outputId === "all" || hasPathExtraction(url)');
  edit.before(guard, `if (${browser} && browserLocalPidTarget(url, ${registry.getText()})) return null;`, "\t\t");
  for (const [method, enabled] of [["write", "cfgTaskCrossInstance.get(session.settings)"], ["resolve", "crossInstance"]]) {
    const pid = edit.initializer(edit.method(owner, method), "pid", `${enabled} ? pidTarget(url) : undefined`);
    edit.replace(pid.whenFalse, "browserLocalPidTarget(url, registry)");
  }
  edit.before(edit.function("pidTarget"), `function browserLocalPidTarget(url: InternalUrl, registry: AgentRegistryApi): PidTarget | undefined {
	if (!${browser}) return undefined;
	const host = url.rawHost || url.hostname;
	if (registry.get(host)) return undefined;
	const target = pidTarget(url);
	if (host === "peers" || (target && !target.local)) {
		throw new Error("Cross-instance agent messaging requires Linux mode; use a same-session agent ID instead.");
	}
	return target;
}
`, "");
});

// All twelve dlopen calls have a tracked owning function and a local `const`.
// Move the exact FFI bindings into those already platform-specific blocks.
const ffi = [
  ["ai/src/auth/credential-cipher.ts", ["FFIType", "ptr"], "teamSigned"],
  [ca("cli/gc-compress"), ["FFIType", "ptr"], "isCompressingNtfsVolume"],
  [ca("eval/py/spawn-options"), ["FFIType"], "probeWindowsConsoleWindow"],
  [ca("eval/py/windows-interrupt"), ["FFIType"], "loadKernel32"],
  [ca("utils/title-generator"), ["FFIType", "ptr"], "getWindowsConsoleTitleApi"],
  [ca("utils/ttyid"), ["CString", "FFIType"], "getTtyPath"],
  ["utils/src/dataless-files.ts", ["FFIType"], "materializeDatalessFiles"],
  ["utils/src/process-name.ts", ["FFIType", "ptr"], "setProcessName"],
  ["utils/src/process-qos.ts", ["FFIType", "ptr"], "raiseInteractiveQos"],
  ["utils/src/terminal-output-guard.ts", ["FFIType"], "libcFdOps"],
  ["utils/src/unset-env.ts", ["FFIType", "ptr"], "unsetLibcEnv", "unsetWindowsEnv"],
];
for (const [file, extras, ...owners] of ffi) {
  transform(file, `lazy-ffi:${owners[0]}`, "Keep native FFI out of browser startup while retaining stock host guards and optional call handling.", edit => {
    const dep = edit.namedImport("bun:ffi", ["dlopen", ...extras]);
    edit.replace(dep, "");
    const calls = all(edit.root, node => ts.isCallExpression(node) && ts.isIdentifier(node.expression) && node.expression.text === "dlopen");
    edit.assert(calls.length === owners.length, `expected ${owners.length} dlopen calls; found ${calls.length}`);
    const loads = [];
    for (const owner of owners) {
      const fn = edit.function(owner);
      const call = edit.one(calls.filter(node => {
        let parent = node.parent;
        while (parent && !ts.isFunctionLike(parent)) parent = parent.parent;
        return parent === fn;
      }), `dlopen call in ${owner}`);
      const decl = call.parent;
      edit.assert(ts.isVariableDeclaration(decl) && decl.initializer === call && (decl.parent.flags & ts.NodeFlags.Const) &&
        decl.parent.declarations.length === 1 && ts.isVariableStatement(statementOf(decl)) && ts.isBlock(statementOf(decl).parent),
      "dlopen must initialize a standalone local const");
      const stmt = statementOf(decl);
      const start = stmt.getStart();
      loads.push([start, stmt.parent.end]);
      const indent = edit.source.slice(edit.source.lastIndexOf("\n", start) + 1, start);
      edit.assert(/^\s*$/.test(indent), "dlopen declaration must start a line");
      edit.before(stmt, `const ${dep.importClause.namedBindings.getText()} = ${builtin("ffi")};`, indent);
    }
    // Do not remove a static import if any imported identifiers would escape
    // the new binding scopes (e.g. a later release uses ptr at module level).
    const bindings = new Set(["dlopen", ...extras]);
    const importStart = dep.getStart();
    for (const ref of all(edit.root, node => ts.isIdentifier(node) && bindings.has(node.text))) {
      const start = ref.getStart();
      edit.assert((start >= importStart && ref.end <= dep.end) || loads.some(([from, to]) => start >= from && ref.end <= to),
        `${ref.text} escapes the tracked lazy FFI blocks`);
    }
  });
}

for (const file of [ca("config/model-registry"), ca("task/discovery-cache")]) {
  transform(file, `structured-clone:${file}`, "Run Bun supports serialization through node:v8, not bun:jsc.", edit => {
    const dep = edit.namedImport("bun:jsc", ["serialize", "deserialize"]);
    edit.replace(dep.moduleSpecifier, '"node:v8"');
  });
}

transform("tui/src/diag/loop-sampler.ts", "optional-jsc-loop-sampler", "Retain stock event-loop watchdog without a JavaScriptCore sampling profiler.", edit => {
  const dep = edit.namedImport("bun:jsc", ["profile", "type SamplingProfileStackTraces", "samplingProfilerStackTraces", "startSamplingProfiler"]);
  edit.replace(dep, 'import type { SamplingProfileStackTraces } from "bun:jsc";\n\ntype Jsc = typeof import("bun:jsc");\nlet sampling: Jsc | undefined;');
  const hold = edit.function("holdLoopSampling");
  const release = edit.one(hold.body.statements.filter(node => ts.isReturnStatement(node) && node.expression &&
    ts.isArrowFunction(node.expression) && ts.isBlock(node.expression.body)), "sampling release callback").expression;
  const { expression } = edit.condition(release.body, "--holds > 0 || runningSamplers === 0");
  edit.replace(expression, `${expression.getText()} || !sampling`);
  for (const [name, args] of [["startSamplingProfiler", "undefined, SAMPLE_INTERVAL_US"], ["samplingProfilerStackTraces", ""]]) {
    const call = edit.one(release.body.statements.filter(node => ts.isExpressionStatement(node) && matches(node.expression, `${name}(${args})`)),
      `${name} call in release callback`).expression;
    edit.replace(call.expression, `sampling.${name}`);
  }
  const sample = edit.function("createJscLoopSampler");
  const running = edit.initializer(sample, "running", "false");
  edit.before(statementOf(running.parent), `try {
		sampling ??= ${builtin("jsc")};
	} catch {
		return null;
	}
	const { profile, samplingProfilerStackTraces, startSamplingProfiler } = sampling!;`);
});

transform(ca("debug/profiler"), "lazy-jsc-heap-stats", "Defer native heap statistics until the actual diagnostics request.", edit => {
  const dep = edit.namedImport("bun:jsc", ["type HeapStats", "heapStats"]);
  edit.replace(dep, 'import type { HeapStats } from "bun:jsc";');
  const heap = edit.initializer(edit.function("collectMemoryStats"), "heap", "heapStats()");
  edit.replace(heap.expression, `${builtin("jsc")}.heapStats`);
});

transform(ca("debug/remote-debugger"), "lazy-jsc-remote-debugger", "Defer the native debugger until requested and keep the upstream injected starter seam.", edit => {
  const dep = edit.namedImport("bun:jsc", ["startRemoteDebugger"]);
  edit.replace(dep, "");
  const { parameters } = edit.function("launch");
  const { name } = edit.one(parameters.filter(node => ts.isObjectBindingPattern(node.name)), "launch argument destructuring");
  const start = edit.one(name.elements.filter(node => nameIs(node, "start") && matches(node.initializer, "startRemoteDebugger")), "JSC debugger default");
  edit.replace(start.initializer, `${builtin("jsc")}.startRemoteDebugger`);
});

transform("natives/native/index.js", "optional-root-desktop-session", "Preserve the real desktop class adapter only when a native DesktopSession is registered; unsupported classes must be detectably absent.", edit => {
  const desktop = edit.initializer(edit.root, "DesktopSession", "adaptDesktopSession(nativeBindings.DesktopSession)");
  edit.replace(desktop, `nativeBindings.DesktopSession && ${desktop.getText()}`);
});

for (const register of [
  registerNativeDesktopTransforms,
  registerNativeEditstoreTransforms,
  registerNativeIsolationTransforms,
  registerNativeShellTransforms,
  registerNativeVcsTransforms,
  registerNetworkTransforms,
]) register(transform, browser, browserCapabilityModule);

export const browserTransformFiles = Object.freeze([...transforms.keys()]);

export function adaptBrowserSource(file, source) {
  const recipes = transforms.get(file);
  if (!recipes) throw new Error(`No declared browser source transform for ${file}`);
  let output = source;
  for (const { id, apply } of recipes) {
    const edit = new Edit(file, id, output);
    apply(edit);
    output = edit.finish();
  }
  return output;
}

export async function validateBrowserTransforms(upstreamRoot) {
  const groups = await Promise.all(browserTransformFiles.map(async file => {
    const recipes = transforms.get(file);
    const source = await readFile(join(upstreamRoot, "packages", file), "utf8").catch(error => {
      throw new Error(`[${recipes[0].id}] ${file}: ${error.message}`, { cause: error });
    });
    adaptBrowserSource(file, source);
    return recipes.map(({ id, reason }) => ({ id, file: `packages/${file}`, reason }));
  }));
  return groups.flat();
}
