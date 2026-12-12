import ts from "typescript";
import {
  assertNativeImport,
  guardedNativeBinding,
  importNativeCallGuard,
} from "./native-call-transforms.mjs";

const ca = (name, ext = "ts") => `coding-agent/src/${name}.${ext}`;
const statement = declaration => declaration.parent.parent;

function check(binding, name = binding) {
  return `${guardedNativeBinding(binding, name)};`;
}

export default function registerNativeIsolationTransforms(transform, _browser, capabilityModule) {
  const namespaceGuard = edit => {
    const anchor = edit.one(edit.root.statements.filter(node =>
      ts.isImportDeclaration(node) &&
      node.moduleSpecifier.text === "@oh-my-pi/pi-natives" &&
      node.importClause?.isTypeOnly === false &&
      node.importClause.namedBindings &&
      ts.isNamespaceImport(node.importClause.namedBindings) &&
      node.importClause.namedBindings.name.text === "natives"
    ), "natives namespace import");
    edit.before(anchor,
      `import { requireNativeCapability } from ${JSON.stringify(capabilityModule)};`, "");
  };

  transform(ca("archive/activity"), "native-transcript-scanner", "Reject a native-only archive operation before scanning session metadata.", edit => {
    const entries = [
      ["archiveCalls", "transcriptCalls"],
      ["archiveGrep", "transcriptGrep"],
      ["archiveStats", "transcriptStats"],
      ["readTranscript", "transcriptMessages"],
    ];
    importNativeCallGuard(edit, capabilityModule, entries.map(([, binding]) => binding));
    for (const [caller, binding] of entries) {
      const fn = edit.function(caller);
      const entry = caller === "readTranscript"
        ? edit.initializer(fn, "file", "await resolveSessionFile(idOrFile)")
        : edit.initializer(fn, "transcripts", "await transcriptsInScope(scope)");
      edit.before(statement(entry.parent), check(binding));
    }
  });

  transform(ca("tools/shell-viz"), "optional-restored-shell-viz", "Render the plain archived shell command when the native visualization class is absent.", edit => {
    assertNativeImport(edit, ["ShellVisualization"]);
    const fn = edit.function("restoreShellVisualization");
    const held = edit.initializer(fn, "held", "snapshot as VisualizedShellTrace");
    edit.before(statement(held.parent), 'if (typeof ShellVisualization !== "function") return Promise.resolve(undefined);');
  });

  transform(ca("ui/tools/shell-viz"), "optional-live-shell-viz", "Show the plain command when the optional live trace class is absent.", edit => {
    assertNativeImport(edit, ["RunTrace"]);
    const fn = edit.function("presentShellScript");
    const tryBlock = edit.one(fn.body.statements.filter(ts.isTryStatement), "shell presentation try");
    edit.before(tryBlock, 'if (typeof RunTrace !== "function") return undefined;');
  });

  transform(ca("debug/index", "tsx"), "native-work-profile", "Do not start a profiler or report misleading work-profile data when the native sampler is absent.", edit => {
    importNativeCallGuard(edit, capabilityModule, ["getWorkProfile"]);
    for (const method of ["#performanceReport", "#workReport"]) {
      const body = edit.method("DebugTools", method).body;
      const guarded = edit.one(body.statements.filter(ts.isTryStatement).filter(node =>
        method === "#workReport" || node.tryBlock.statements[0]?.getText() === "session = await startCpuProfile();"),
      `profile entry in ${method}`);
      edit.before(guarded.tryBlock.statements[0], check("getWorkProfile"), "\t\t\t");
    }
  });

  transform(ca("daemon/units"), "native-process-output-files", "Fail process adoption before probing or registering a host PID when output file discovery is unavailable.", edit => {
    importNativeCallGuard(edit, capabilityModule, ["processOutputFiles"]);
    const guarded = edit.method("UnitTable", "#adoptProc");
    const kill = edit.one(guarded.body.statements.filter(ts.isTryStatement)
      .filter(node => node.tryBlock.statements[0]?.getText() === "process.kill(pid, 0);"), "adoption liveness probe");
    edit.before(kill, check("processOutputFiles"), "\t\t");
  });

  transform(ca("task/worktree"), "native-task-isolation", "Require native isolation support before mutating task worktrees.", edit => {
    namespaceGuard(edit);
    const start = edit.function("ensureIsolation");
    const repo = edit.initializer(start, "repoRoot", "await getRepoRoot(baseCwd)");
    edit.before(statement(repo.parent), `${check("natives.isoResolve", "isoResolve")}\n\t${check("natives.isoStart", "isoStart")}`);
    const stop = edit.function("cleanupIsolation");
    const base = edit.initializer(stop, "baseDir", "path.dirname(handle.mergedDir)");
    edit.before(statement(base.parent), check("natives.isoStop", "isoStop"));
  });

  transform(ca("worktree/git-managed"), "native-retained-worktree-teardown", "Never traverse or remove a retained mount when native teardown is unavailable.", edit => {
    namespaceGuard(edit);
    const fn = edit.function("stopRetainedMount");
    const loop = edit.one(fn.body.statements.filter(ts.isForOfStatement), "retained mount search loop");
    const checkDirectory = edit.one(loop.statement.statements.filter(ts.isIfStatement), "retained mount directory check");
    const [stop] = checkDirectory.thenStatement.statements;
    edit.assert(stop.getText() === "await natives.isoStop(backend, candidate);", "expected native teardown before removal");
    edit.before(stop, check("natives.isoStop", "isoStop"), "\t\t\t");
  });
}
