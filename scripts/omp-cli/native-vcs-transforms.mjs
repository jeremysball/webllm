import ts from "typescript";

export default function registerNativeVcsTransforms(transform, browser, capabilityModule) {
  transform("natives/native/vcs.js", "browser-vcs-limits",
    "Reject Git checkout hooks and hunk validation where only a browser text snapshot is available.", edit => {
      const hook = edit.function("runPostCheckoutHook");
      const first = edit.initializer(hook, "nullOid", '"0".repeat(head.length)');
      edit.before(first.parent.parent.parent,
        `if (${browser}) throw vcsError("Unsupported", "Git checkout hooks require Linux mode");`);

      const [returned] = edit.function("validateHunkSelections").body.statements;
      const call = returned && ts.isReturnStatement(returned) ? returned.expression : undefined;
      edit.assert(call && ts.isCallExpression(call) && ts.isPropertyAccessExpression(call.expression) &&
        call.expression.name.text === "vcsValidateHunkSelections" &&
        call.expression.expression.getText() === "api()", "expected wrapper to call the native hunk validator");
      edit.before(edit.root.statements[0],
        `import { requireNativeCapability } from ${JSON.stringify(capabilityModule)};`, "");
      edit.replace(call.expression,
        `requireNativeCapability(${call.expression.getText()}, "Git hunk validation")`);
    });
}
