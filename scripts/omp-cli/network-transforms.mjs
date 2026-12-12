export default function registerNetworkTransforms(transform, browser) {
  transform("coding-agent/src/tools/debug.ts", "browser-dap",
    "Reject desktop debugger sessions before loading a DAP adapter.", edit => {
      const execute = edit.method("DebugTool", "execute");
      const first = edit.declaration(execute, "earlier");
      edit.initializer(execute, "earlier", "earlierCalls(context, signal, everyCall)");
      edit.before(first.parent.parent,
        `if (${browser} && (typeof Bun.connect !== "function" || typeof Bun.listen !== "function")) {
			throw new ToolError("Debugging requires Linux mode. Switch to Linux mode to launch or attach a debugger.");
		}`,
        "\t\t");
    });

  transform("coding-agent/src/tools/browser/attach.ts", "browser-cdp-availability",
    "Do not attempt a desktop CDP connection when the raw socket client is unavailable.", edit => {
      const probe = edit.function("rawHttpGet");
      const guard = edit.condition(probe.body, "opts.signal?.aborted");
      edit.before(guard, `if (${browser} && typeof Bun.connect !== "function") return null;`);
      const wait = edit.function("waitForCdp");
      const deadline = edit.initializer(wait, "deadline", "Date.now() + timeoutMs");
      edit.before(deadline.parent.parent.parent,
        `if (${browser} && typeof Bun.connect !== "function") {
		throwIfAborted(signal);
		throw new ToolError("Desktop browser attachment requires Linux mode. Switch to Linux mode to connect to its CDP port.");
	}`);
    });

  transform("ai/src/providers/antigravity-cli.ts", "browser-antigravity-cli",
    "Reject the desktop CLI provider before staging credentials or starting its MCP bridge.", edit => {
      const runStep = edit.function("runStep");
      const credentials = edit.condition(runStep.body, "!options.apiKey");
      edit.before(credentials,
        `if (${browser}) throw new Error("Antigravity CLI requires Linux mode. Switch to Linux mode or choose another model provider.");`);
    });
}
