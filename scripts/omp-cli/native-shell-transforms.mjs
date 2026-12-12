import { guardedNativeBinding, importNativeCallGuard } from './native-call-transforms.mjs';

export default function registerNativeShellTransforms(transform, browser, capabilityModule) {
  transform('coding-agent/src/cli/native-shell.ts', 'standalone-shell-linux',
    'Require Linux for the process shell; project commands still use the browser Bash tool.', edit => {
      const { body } = edit.function('runNativeShell');
      const [binding, exit] = body.statements;
      edit.assert(body.statements.length === 2 &&
        binding.getText() === 'const { runShellMain } = await import("@oh-my-pi/pi-natives");' &&
        exit.getText() === 'process.exit(runShellMain(argv));', 'expected standalone native shell dispatch');
      edit.before(binding, `if (${browser}) throw new Error("The standalone OMP shell requires Linux mode; use the browser OMP Bash tool for project commands.");`);
    });

  transform('coding-agent/src/session/leftover-processes.ts', 'optional-leftover-scan',
    'Skip OS process cleanup only when the browser has no process-table binding.', edit => {
      const { body } = edit.method('LeftoverProcessTracker', '#list');
      const [scan] = body.statements;
      edit.assert(body.statements.length === 1 &&
        scan.tryBlock?.statements[0]?.getText() === 'return await this.#listRoots(sessionId);',
      'expected leftover process scan before OS cleanup');
      edit.before(edit.root.statements[0], 'import { listProcessesWithEnvPrefix } from "@oh-my-pi/pi-natives";', '');
      edit.before(scan, `if (${browser} && typeof listProcessesWithEnvPrefix !== "function") return undefined;`, '\t\t');
    });

  transform('coding-agent/src/modes/interactive-mode.ts', 'restart-requires-process-exec',
    'Do not close a browser session before attempting to replace its nonexistent OS process.', edit => {
      const { body } = edit.method('InteractiveMode', 'restart');
      const [shutdown] = body.statements;
      edit.assert(shutdown.expression?.getText() === 'this.#isShuttingDown' &&
        shutdown.thenStatement?.getText() === 'return;', 'expected the initial restart shutdown gate');
      edit.after(shutdown, `if (${browser}) {
			this.showError("Restarting OMP in place requires Linux mode. Start a new browser OMP session instead.");
			return;
		}`, '\t\t');
    });

  transform('coding-agent/src/daemon/client.ts', 'daemon-client-requires-ipc',
    'Reject daemon connections before touching credentials, dialing IPC, or attempting a detached spawn.', edit => {
      const { body } = edit.method('DaemonConnection', '#connectOnce');
      const [token, mode] = body.statements;
      edit.assert(token.getText() === 'let token: string;' &&
        mode.expression?.getText() === 'this.#options.spawn' &&
        mode.thenStatement?.statements[0]?.getText() === 'token = await readOrCreateToken();',
      'expected daemon credentials before connection attempts');
      importNativeCallGuard(edit, capabilityModule, ['IpcConnection']);
      edit.before(token, `${guardedNativeBinding('IpcConnection', 'The shared OMP daemon')};`, '\t\t');
    });
}
