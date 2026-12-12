// Active Run Bun patch plan. Source perimeters span the runtime protocols
// listed in each row's dependencies; they cannot be configured through Vite.
// AST-token anchors ignore formatting/comments; literal anchors intentionally
// retain the upstream comments where they disambiguate otherwise identical
// partial methods. Each selector must match exactly once before it edits.
export const runtimeConfigChecks = [
  {
    "id": "vite.factory",
    "file": "apps/playground/vite.config.ts",
    "selector": "export default defineConfig(({ mode }) => ({",
    "reason": "The frame-only Vite config must replace the intended upstream playground hooks without disabling the runtime worker or notices."
  },
  {
    "id": "vite.runtime-plugins",
    "file": "apps/playground/vite.config.ts",
    "selector": "serviceWorker(), configureDist(), workerRoutesDev(), unkernelImages(), pageReportDev()",
    "reason": "The frame-only Vite config must replace the intended upstream playground hooks without disabling the runtime worker or notices."
  },
  {
    "id": "vite.examples-hook",
    "file": "apps/playground/vite.config.ts",
    "selector": "examplesSubmodule(), configSchema()",
    "reason": "The frame-only Vite config must replace the intended upstream playground hooks without disabling the runtime worker or notices."
  },
  {
    "id": "vite.notices-hook",
    "file": "apps/playground/vite.config.ts",
    "selector": "pageReportDev(), thirdPartyLicenses()]",
    "reason": "The frame-only Vite config must replace the intended upstream playground hooks without disabling the runtime worker or notices."
  },
  {
    "id": "vite.frame-entry",
    "file": "apps/playground/vite.config.ts",
    "selector": "input: { index: \"index.html\", embed: \"embed.html\", configure: \"configure.html\", host: \"host.html\", element: \"embed-element/index.ts\" }",
    "reason": "The frame-only Vite config must replace the intended upstream playground hooks without disabling the runtime worker or notices."
  },
  {
    id: 'plugin.unresolved-file-still-throws',
    file: 'apps/playground/src/worker/plugins.ts',
    selector: 'if (normal === null) throw new ResolveMessage(spec, importer);',
    reason: 'Only actual resolvable file paths reach the file-namespace plugin hooks, matching Bun.',
  },
];

export const runtimeEdits = [
  {
    "id": "vite.no-generated-rust-notices",
    "file": "apps/playground/vite.config.ts",
    "selector": ", ...rustNotices(BUN_VERSION)",
    "code": "",
    "reason": "Use the release archive's shipped Wasm notices rather than generating notices during this trimmed build.",
    "dependencies": [
      "release.wasm"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.start-timeout",
    "file": "apps/playground/src/runner.ts",
    "selector": "const START_TIMEOUT = 15000;",
    "code": "const START_TIMEOUT = 240000;",
    "reason": "Allow stock CLI module processing and startup up to four minutes instead of 15 seconds.",
    "dependencies": [
      "runner.surface",
      "sw.deadline"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.surface",
    "file": "apps/playground/src/runner.ts",
    "selector": "export class Runner {",
    "code": "export interface OmpBoot {\n  cwd: string;\n  env: Record<string, string>;\n  projectScripts: boolean;\n}\n\nexport class Runner {\n  ompBoot?: OmpBoot;\n  onOmpOutput?: (fd: 1 | 2, bytes: Uint8Array) => void;\n  onOmpFetch?: (request: unknown, reply: MessagePort) => void;",
    "reason": "Carry exact cwd, host-provided environment and project-script grant plus hooks for raw stdio and model RPC.",
    "dependencies": [
      "overlay.frame",
      "worker.host-boot"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.stdio",
    "file": "apps/playground/src/runner.ts",
    "selector": "      else if (m.type === \"stdin-wait\") {",
    "code": "      else if (m.type === \"stdio\") this.onOmpOutput?.(m.fd, m.data);\n      else if (m.type === \"stdin-wait\") {",
    "reason": "Deliver byte-preserving stdout/stderr to the host rather than reconstructing terminal output from log lines.",
    "dependencies": [
      "runner.surface",
      "worker.host-boot"
    ],
    "validation": [
      "runbun-build",
      "runbun-input",
      "omp-real-browser"
    ]
  },
  {
    "id": "runner.forward-boot",
    "file": "apps/playground/src/runner.ts",
    "selector": "debug, tty: this.ttySize });",
    "code": "debug, tty: this.ttySize, ompBoot: this.ompBoot });",
    "reason": "Pass OMP-specific boot settings on the top-level Worker start message.",
    "dependencies": [
      "runner.surface",
      "worker.host-boot"
    ],
    "validation": [
      "runbun-build",
      "runbun-input",
      "omp-real-browser",
      "omp-session"
    ]
  },
  {
    "id": "runner.forward-model-rpc",
    "file": "apps/playground/src/runner.ts",
    "selector": "    if (m.type === \"lazy-read\")",
    "code": "    if (m.type === \"omp-fetch\") this.onOmpFetch?.(m.request, m.reply);\n    else if (m.type === \"lazy-read\")",
    "reason": "Forward a worker model fetch and transferable reply port to the embedding frame before other control messages.",
    "dependencies": [
      "runner.surface",
      "worker.model-origin"
    ],
    "validation": [
      "runbun-build",
      "omp-real-browser"
    ]
  },
  {
    "id": "runner.child-boot",
    "file": "apps/playground/src/runner.ts",
    "selector": "cwd: m.cwd, env: m.env }, ...thread",
    "code": "cwd: m.cwd, env: m.env }, ompBoot: this.ompBoot, ...thread",
    "reason": "Preserve the OMP boot policy in Runner-dispatched child starts.",
    "dependencies": [
      "runner.surface",
      "worker.project-preload-global"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.propagate-error",
    "file": "apps/playground/src/runner.ts",
    "selector": "this.log(\"error\", \"worker start timed out\");\n      }",
    "code": "this.log(\"error\", \"worker start timed out\");\n      } else if (o.kind === \"error\") {\n        throw new Error(o.message);\n      }",
    "reason": "Surface an explicit worker startup error rather than reporting a generic timeout or successful start.",
    "dependencies": [
      "upstream Runner start outcome protocol"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "worker.import-adapters",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "import { BASE } from \"../base\";",
    "code": "import { BASE } from \"../base\";\nimport { bootOmpRuntime } from \"./omp-boot\";\nimport { fileURLToPath } from \"./node/url\";\nimport { statBunFile } from \"./node/fs\";\nimport { installOmpShell } from \"./omp-shell\";\nimport { modelOrigin, fetchLocalModel } from \"../omp-model.js\";",
    "reason": "Bring in Bun globals, URL helpers, VFS stats and SQLite handle queries, shell restrictions and model transport.",
    "dependencies": [
      "overlay.globals",
      "overlay.shell",
      "overlay.model",
      "sqlite.expose-engine-query",
      "node-fs.bun-file-stat-helper"
    ],
    "validation": [
      "runbun-build",
      "runbun-help",
      "globals-local"
    ]
  },
  {
    "id": "worker.bun-write-destination",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "const path = dest instanceof BunFile ? dest.name : dest instanceof URL ? decodeURIComponent(dest.pathname) : dest;",
    "code": "const path = dest instanceof BunFile ? \"/\" + dest.name : dest instanceof URL ? fileURLToPath(dest) : dest;\n  if (typeof path !== \"string\")\n    throw codeError(TypeError, \"ERR_INVALID_ARG_TYPE\", \"Bun.write destination must be a path, file URL, or BunFile\");",
    "reason": "BunFile.name is a VFS key normalized from an absolute path; preserve its root when writing from a non-root cwd instead of reporting success at a different location. Validate URL scheme and reject unsupported destinations before touching the VFS.",
    "dependencies": [
      "Run Bun BunFile constructor and node:path.resolve",
      "worker.import-adapters"
    ],
    "validation": [
      "runbun-build",
      "platform-fs-bun-write-destination"
    ]
  },
  {
    "id": "worker.model-origin",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "  if (url.startsWith(\"s3:\")) return s3.fetchUrl(url, init);",
    "code": "  if (new URL(url).hostname === new URL(modelOrigin).hostname) {\n    return fetchLocalModel(new Request(input, init), post);\n  }\n  if (url.startsWith(\"s3:\")) return s3.fetchUrl(url, init);",
    "reason": "Intercept only the synthetic model hostname and forward through the host transport before Run Bun's regular fetch branches.",
    "dependencies": [
      "overlay.model",
      "runner.forward-model-rpc"
    ],
    "validation": [
      "runbun-build",
      "omp-real-browser"
    ]
  },
  {
    "id": "worker.bun-file-stat",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "  #read() {\n    const d = vfs.readBytes(this.name);",
    "code": "  stat() {\n    return statBunFile(this.name, this.#given);\n  }\n  #read() {\n    const d = vfs.readBytes(this.name);",
    "reason": "Expose async Bun.file stat from Run Bun VFS, preserving original error path even for sliced files and URL input.",
    "dependencies": [
      "node-fs.bun-file-stat-helper"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs",
      "omp-real-browser"
    ]
  },
  {
    "id": "worker.install-runtime",
    "file": "apps/playground/src/worker/runtime.ts",
    "literal": "  if (proc) {\n    // A child process:",
    "code": "  const omp = e.data.ompBoot;\n  ompProjectScripts = !omp || omp.projectScripts;\n  try {\n    await bootOmpRuntime(vfs, g.Bun, !e.data.thread, !proc,\n      e.data.thread?.ompProcessStartTime ?? performance.timeOrigin, async () => {\n        installOmpShell(shellHost(await loadShellWasm()), process,\n          ({ argv, shell, env }) => \"script\" in launchOf(argv, shell.cwd, has, read, env.PATH, listDirs));\n      });\n  } catch (err) {\n    uncaught(err, \"uncaughtException\");\n    return;\n  }\n  if (proc) {\n    // A child process:",
    "reason": "Install globals before CLI import, compile five staged native Wasm modules, expose process time/SQLite ownership, and install guarded shell on the real Run Bun host.",
    "dependencies": [
      "worker.import-adapters",
      "process.thread-start-time",
      "process.reject-uri-file",
      "upstream launchOf and loadShellWasm",
      "OMP CLI native assets",
      "scripts/runbun/boot.ts"
    ],
    "validation": [
      "runbun-build",
      "runbun-help",
      "runbun-input",
      "omp-real-browser",
      "globals-local"
    ]
  },
  {
    "id": "worker.host-boot",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "    Object.assign(env, readConfig((path) => vfs.readText(path)).env);",
    "code": "    if (!omp || omp.projectScripts) {\n      Object.assign(env, readConfig((path) => vfs.readText(path)).env);\n    }\n    if (omp) {\n      Object.assign(env, omp.env);\n      process.chdir(omp.cwd);\n      setRawStdio((fd, data) => post({ type: \"stdio\", fd, data }, [data.buffer]));\n    }",
    "reason": "Respect script config consent; apply the explicit host environment and cwd and attach raw stdio for OMP launches.",
    "dependencies": [
      "runner.forward-boot",
      "runner.stdio"
    ],
    "validation": [
      "runbun-build",
      "runbun-input",
      "omp-real-browser",
      "omp-session"
    ]
  },
  {
    "id": "worker.project-shell-entry",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "  if (!proc && isShellCommand(e.data.entry,",
    "code": "  if (!proc && (!omp || omp.projectScripts) && isShellCommand(e.data.entry,",
    "reason": "Do not automatically interpret an entry as a shell command unless the embedding OMP grant allows project scripts.",
    "dependencies": [
      "runner.forward-boot",
      "upstream isShellCommand"
    ],
    "validation": [
      "runbun-build",
      "omp-session"
    ]
  },
  {
    "id": "worker.project-preload-start",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "        const bunfig = bunfigPreloadSpecs(false);",
    "code": "        const bunfig = !omp || omp.projectScripts ? bunfigPreloadSpecs(false) : [];",
    "reason": "Do not resolve bunfig preload hooks for an untrusted OMP launch.",
    "dependencies": [
      "runner.forward-boot",
      "upstream bunfigPreloadSpecs"
    ],
    "validation": [
      "runbun-build",
      "omp-session"
    ]
  },
  {
    "id": "worker.project-preload-global",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "function bunfigPreloadSpecs(test: boolean): string[] {",
    "code": "let ompProjectScripts = true;\nfunction bunfigPreloadSpecs(test: boolean): string[] {\n  if (!ompProjectScripts) return [];",
    "reason": "Guard all preload call sites, including nested/test paths using the shared helper.",
    "dependencies": [
      "worker.install-runtime",
      "runner.child-boot",
      "upstream bunfigPreloadSpecs"
    ],
    "validation": [
      "runbun-build",
      "omp-session"
    ]
  },
  {
    "id": "worker.avoid-implicit-bin-discovery",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "  if (e.data.entry.startsWith(\"node_modules/\") &&",
    "code": "  if (!omp && e.data.entry.startsWith(\"node_modules/\") &&",
    "reason": "Do not take the playground package-bin discovery branch on a pinned OMP launch.",
    "dependencies": [
      "runner.forward-boot",
      "upstream runtime entry dispatch"
    ],
    "validation": [
      "runbun-build",
      "runbun-help",
      "omp-real-browser"
    ]
  },
  {
    "id": "process.reject-uri-file",
    "file": "apps/playground/src/worker/processes.ts",
    "selector": "  const file = (p: string) => {\n    const path = projectPath(cwd, p);",
    "code": "  const file = (p: string) => {\n    if (/(?:^|\\/)[a-z][a-z\\d+.-]*:(?:\\/|$)/i.test(p)) return undefined;\n    const path = projectPath(cwd, p);",
    "reason": "Do not reinterpret URI-like commands as local VFS executable names in launchOf; shell policy depends on launch classification.",
    "dependencies": [
      "upstream launchOf projectPath and candidate callbacks",
      "overlay.shell"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "process.thread-start-time",
    "file": "apps/playground/src/worker/processes.ts",
    "selector": "cwd: opts.cwd, env: opts.env, thread, port }, [port, ...transfer]);",
    "code": "cwd: opts.cwd, env: opts.env, thread: { ...thread, ompProcessStartTime: (globalThis as typeof globalThis & { ompNativeProcessStartTime?: number }).ompNativeProcessStartTime }, port }, [port, ...transfer]);",
    "reason": "Give nested threads the same process identity time as their parent for OMP process/lease behavior.",
    "dependencies": [
      "worker.install-runtime",
      "OMP process compatibility adapter"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "shell.options-resolver",
    "file": "apps/playground/src/shell/interp.ts",
    "selector": "  home?: string;",
    "code": "  resolvePath?: (cwd: string, path: string) => string;\n  home?: string;",
    "reason": "Allow a caller to enforce path access centrally instead of using the interpreter's default resolver at every call site.",
    "dependencies": [
      "overlay.shell"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "shell.glob-resolver-signature",
    "file": "apps/playground/src/shell/interp.ts",
    "selector": "function globMatch(fs: ShellFs, cwd: string, { pattern, meta }: Glob): string[] {",
    "code": "function globMatch(fs: ShellFs, cwd: string, { pattern, meta }: Glob, resolve: typeof resolvePath = resolvePath): string[] {",
    "reason": "Allow glob traversal to use the embedding shell's guarded path resolver.",
    "dependencies": [
      "shell.options-resolver"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "shell.glob-prefix",
    "file": "apps/playground/src/shell/interp.ts",
    "selector": "  const root = resolvePath(cwd, prefix || \".\");",
    "code": "  const root = resolve(cwd, prefix || \".\");",
    "reason": "Resolve the glob traversal prefix through the supplied resolver before accessing VFS.",
    "dependencies": [
      "shell.glob-resolver-signature"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "shell.test-resolver",
    "file": "apps/playground/src/shell/interp.ts",
    "selector": "this.opts.fs.stat(resolvePath(env.cwd, a))",
    "code": "this.opts.fs.stat((this.opts.resolvePath ?? resolvePath)(env.cwd, a))",
    "reason": "Apply the guarded resolver to the interpreter's conditional filesystem stat.",
    "dependencies": [
      "shell.options-resolver"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "shell.script-resolver",
    "file": "apps/playground/src/shell/interp.ts",
    "selector": "const file = resolvePath(env.cwd, words[0]!);",
    "code": "const file = (this.opts.resolvePath ?? resolvePath)(env.cwd, words[0]!);",
    "reason": "Use the guarded resolver to resolve interpreter script file operands.",
    "dependencies": [
      "shell.options-resolver",
      "overlay.shell"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "shell.command-path-resolver",
    "file": "apps/playground/src/shell/interp.ts",
    "selector": "path: (p) => resolvePath(env.cwd, p),",
    "code": "path: (p) => (this.opts.resolvePath ?? resolvePath)(env.cwd, p),",
    "reason": "Use the guarded resolver for CommandCtx path queries such as redirects and builtins.",
    "dependencies": [
      "shell.options-resolver",
      "overlay.shell"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "shell.forward-glob-resolver",
    "file": "apps/playground/src/shell/interp.ts",
    "selector": "globMatch(this.opts.fs, env.cwd, g)",
    "code": "globMatch(this.opts.fs, env.cwd, g, this.opts.resolvePath)",
    "reason": "Pass the custom resolver into glob expansion rather than silently using the default.",
    "dependencies": [
      "shell.glob-resolver-signature",
      "shell.glob-prefix"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "vfs.mode-state",
    "file": "packages/vfs/vfs.ts",
    "selector": "  readonly dirs = new Set<string>();",
    "code": "  readonly dirs = new Set<string>();\n  readonly modes = new Map<string, number>();\n  private modeListeners = new Set<(path: string, mode: number) => void>();\n  onMode(fn: (path: string, mode: number) => void) {\n    this.modeListeners.add(fn);\n    return () => void this.modeListeners.delete(fn);\n  }\n  setMode(path: string, mode: number) {\n    const key = norm(path);\n    this.modes.set(key, mode);\n    for (const fn of this.modeListeners) fn(key, mode);\n  }",
    "reason": "Store normalized-path virtual permissions and emit mode changes so OMP ownership leases see secure modes.",
    "dependencies": [
      "upstream VFS normalize",
      "node-fs.stats-mode"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "vfs.clear-modes",
    "file": "packages/vfs/vfs.ts",
    "selector": "    this.mtimes.clear();",
    "code": "    this.mtimes.clear();\n    this.modes.clear();",
    "reason": "Clear mode metadata with VFS file and directory state to avoid bleeding old permissions into a new session.",
    "dependencies": [
      "vfs.mode-state"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "vfs.load-modes-interface",
    "file": "packages/vfs/vfs.ts",
    "selector": "  load(files: Map<string, FileData>, dirs: Set<string>) {",
    "code": "  load(files: Map<string, FileData>, dirs: Set<string>, modes: Map<string, number> = new Map()) {",
    "reason": "Receive a mode map on initial VFS load while preserving non-OMP callers.",
    "dependencies": [
      "vfs.mode-state",
      "worker.load-modes"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "vfs.load-modes-state",
    "file": "packages/vfs/vfs.ts",
    "selector": "    for (const d of dirs) this.dirs.add(d);",
    "code": "    for (const d of dirs) this.dirs.add(d);\n    for (const [k, mode] of modes) this.modes.set(k, mode);",
    "reason": "Restore mode metadata along with file/directory snapshots.",
    "dependencies": [
      "vfs.load-modes-interface",
      "worker.load-modes"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "vfs.remove-modes",
    "file": "packages/vfs/vfs.ts",
    "selector": "    const pre = p + \"/\";\n    for (const k of [...this.files.keys()]) {",
    "code": "    const pre = p + \"/\";\n    for (const key of this.modes.keys()) if (key === p || key.startsWith(pre)) this.modes.delete(key);\n    for (const k of [...this.files.keys()]) {",
    "reason": "Delete stale permissions for a removed path and descendants.",
    "dependencies": [
      "vfs.mode-state",
      "upstream VFS removal traversal"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "vfs.rename-mode-capture",
    "file": "packages/vfs/vfs.ts",
    "literal": "    const pre = a + \"/\";\n    // The directories to move",
    "code": "    const pre = a + \"/\";\n    const modes = [...this.modes].filter(([key]) => key === a || key.startsWith(pre));\n    for (const [key] of modes) this.modes.delete(key);\n    // The directories to move",
    "reason": "Capture/remove mode metadata from the old subtree before its files are moved.",
    "dependencies": [
      "vfs.mode-state",
      "vfs.rename-mode-restore"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "vfs.rename-mode-restore",
    "file": "packages/vfs/vfs.ts",
    "selector": "    }\n  }\n\n  mkdir(path: string) {",
    "code": "    }\n    for (const [key, mode] of modes) this.setMode(b + key.slice(a.length), mode);\n  }\n\n  mkdir(path: string) {",
    "reason": "Remap saved permissions onto destination paths and notify listeners after rename.",
    "dependencies": [
      "vfs.rename-mode-capture",
      "runner.observe-modes"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.mirror-mode-op",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "type Mirror = (op: \"write\" | \"mkdir\" | \"remove\" | \"rename\",",
    "code": "type Mirror = (op: \"write\" | \"mkdir\" | \"remove\" | \"rename\" | \"mode\",",
    "reason": "Extend worker filesystem mirror protocol to carry a numeric mode update.",
    "dependencies": [
      "vfs.mode-state",
      "runner.receive-mode"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "node-fs.stats-mode",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "    this.mode = dir ? 0o40755 : 0o100644;",
    "code": "    this.mode = (dir ? 0o40000 : 0o100000) | (vfs.modes.get(key) ?? (dir ? 0o755 : 0o644));",
    "reason": "Report file/directory type unioned with explicit VFS permission bits and conventional defaults.",
    "dependencies": [
      "vfs.mode-state"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.bun-file-stat-helper",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "class Dirent {",
    "code": "export function statBunFile(key: string, path: string): Promise<Stats> {\n  return tracked((async () => {\n    const stats = statOf(key);\n    if (!stats) throw asyncError(fsError(\"ENOENT\", \"stat\", path));\n    return stats;\n  })());\n}\n\nclass Dirent {",
    "reason": "Return the tracked VFS Stats used by node:fs or proper async ENOENT on missing paths.",
    "dependencies": [
      "node-fs.stats-mode",
      "upstream statOf tracked and fsError"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.open-mode-signature",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "function openSync(p: unknown, flags?: string | number, _mode?: number): number {",
    "code": "function openSync(p: unknown, flags?: string | number, mode = 0o666): number {",
    "reason": "Use Bun-compatible default mode for new files rather than ignoring the supplied argument.",
    "dependencies": [
      "node-fs.open-created-mode"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.open-created-mode",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "    put(k, \"\");\n  }\n  const fd = nextFd++;",
    "code": "    put(k, \"\");\n    vfs.setMode(k, mode & 0o7777 & ~0o22);\n    mirror(\"mode\", k, vfs.modes.get(k));\n  }\n  const fd = nextFd++;",
    "reason": "Apply umask 022 and publish permission metadata only when open creates a file.",
    "dependencies": [
      "node-fs.open-mode-signature",
      "node-fs.mirror-mode-op"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.write-created-mode",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "  put(k, out);\n}\n\nconst appendFileSync",
    "code": "  put(k, out);\n  if (cur === undefined) {\n    vfs.setMode(k, (o.mode ?? 0o666) & 0o7777 & ~0o22);\n    mirror(\"mode\", k, vfs.modes.get(k));\n  }\n}\n\nconst appendFileSync",
    "reason": "Apply requested mode/umask on writeFile creation and preserve existing permissions on rewrite.",
    "dependencies": [
      "node-fs.mirror-mode-op"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.mkdir-mode",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "  const recursive = typeof opts === \"object\" && !!opts?.recursive;",
    "code": "  const recursive = typeof opts === \"object\" && !!opts?.recursive;\n  const mode = (typeof opts === \"number\" ? opts : opts?.mode ?? 0o777) & 0o7777 & ~0o22;",
    "reason": "Honor numeric or option mode for mkdir with the virtual umask.",
    "dependencies": [
      "node-fs.mkdir-recursive-mode",
      "node-fs.mkdir-single-mode"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.mkdir-track-new",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "    let first: string | undefined;\n    for (let i = 1;",
    "code": "    let first: string | undefined;\n    const created: string[] = [];\n    for (let i = 1;",
    "reason": "Track newly created recursive directory components separately from existing directories.",
    "dependencies": [
      "node-fs.mkdir-mark-new",
      "node-fs.mkdir-recursive-mode"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.mkdir-mark-new",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "      if (!isDir(sub)) first ??= sub;",
    "code": "      if (!isDir(sub)) { first ??= sub; created.push(sub); }",
    "reason": "Add each missing component to the list that receives requested mode; retain return value of first created path.",
    "dependencies": [
      "node-fs.mkdir-track-new",
      "node-fs.mkdir-recursive-mode"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.mkdir-recursive-mode",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "    makeDir(k);\n    return \"/\" + first;",
    "code": "    makeDir(k);\n    for (const sub of created) { vfs.setMode(sub, mode); mirror(\"mode\", sub, mode); }\n    return \"/\" + first;",
    "reason": "Assign mode to each created component and mirror it without altering existing ancestors.",
    "dependencies": [
      "node-fs.mkdir-mode",
      "node-fs.mkdir-mark-new",
      "node-fs.mirror-mode-op"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.mkdir-single-mode",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "  makeDir(k);\n}\n\nfunction rmSync",
    "code": "  makeDir(k);\n  vfs.setMode(k, mode);\n  mirror(\"mode\", k, mode);\n}\n\nfunction rmSync",
    "reason": "Store and mirror nonrecursive mkdir's requested mode.",
    "dependencies": [
      "node-fs.mkdir-mode",
      "node-fs.mirror-mode-op"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.chmod",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "  chmodSync: touchSync(\"chmod\"),",
    "code": "  chmodSync: (p: unknown, mode: number) => {\n    const pth = toPath(p);\n    const k = keyOf(pth);\n    if (!exists(k)) throw fsError(\"ENOENT\", \"chmod\", pth);\n    vfs.setMode(k, mode & 0o7777);\n    mirror(\"mode\", k, mode & 0o7777);\n  },",
    "reason": "Implement path chmod, including ENOENT and mirrored metadata instead of a touch-only stand-in.",
    "dependencies": [
      "vfs.mode-state",
      "node-fs.mirror-mode-op"
    ],
    "validation": [
      "runbun-build",
      "runbun-fs"
    ]
  },
  {
    "id": "node-fs.fchmod",
    "file": "apps/playground/src/worker/node/fs.ts",
    "selector": "  fchmodSync: (fd: number) => void getFd(fd, \"fchmod\"),",
    "code": "  fchmodSync: (fd: number, mode: number) => { const f = getFd(fd, \"fchmod\"); vfs.setMode(f.key, mode & 0o7777); mirror(\"mode\", f.key, mode & 0o7777); },",
    "reason": "Implement descriptor chmod instead of validating the descriptor and doing nothing.",
    "dependencies": [
      "upstream getFd",
      "vfs.mode-state",
      "node-fs.mirror-mode-op"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.observe-modes",
    "file": "apps/playground/src/runner.ts",
    "selector": "    vfs.onDir((path, removed) => this.mirror(removed ? \"remove\" : \"mkdir\", path));",
    "code": "    vfs.onDir((path, removed) => this.mirror(removed ? \"remove\" : \"mkdir\", path));\n    vfs.onMode((path, mode) => this.mirror(\"mode\", path, mode));",
    "reason": "Broadcast VFS mode updates from the host runner to its workers.",
    "dependencies": [
      "vfs.mode-state",
      "runner.mirror-mode-op"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.mirror-mode-op",
    "file": "apps/playground/src/runner.ts",
    "selector": "  private mirror(op: \"write\" | \"mkdir\" | \"remove\",",
    "code": "  private mirror(op: \"write\" | \"mkdir\" | \"remove\" | \"mode\",",
    "reason": "Widen Runner's outbound mirror protocol to include numeric mode updates.",
    "dependencies": [
      "worker.receive-mode",
      "runner.observe-modes"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.receive-mode",
    "file": "apps/playground/src/runner.ts",
    "selector": "        else if (m.op === \"mkdir\") this.vfs.mkdir(a);",
    "code": "        else if (m.op === \"mkdir\") this.vfs.mkdir(a);\n        else if (m.op === \"mode\") this.vfs.setMode(a, b);",
    "reason": "Apply a received worker mode update to the Runner VFS.",
    "dependencies": [
      "node-fs.mirror-mode-op",
      "vfs.mode-state"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.main-modes",
    "file": "apps/playground/src/runner.ts",
    "selector": "worker.postMessage({ type: \"start\", entry, args, tests, files: this.vfs.files, dirs: this.vfs.dirs, vfsRoot:",
    "code": "worker.postMessage({ type: \"start\", entry, args, tests, files: this.vfs.files, dirs: this.vfs.dirs, modes: this.vfs.modes, vfsRoot:",
    "reason": "Include permission metadata on initial root-worker start.",
    "dependencies": [
      "worker.load-modes",
      "vfs.mode-state"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.child-modes",
    "file": "apps/playground/src/runner.ts",
    "selector": "worker.postMessage({ type: \"start\", entry, script, childTest: test, args, execArgv, run, files: this.vfs.files, dirs: this.vfs.dirs, vfsRoot:",
    "code": "worker.postMessage({ type: \"start\", entry, script, childTest: test, args, execArgv, run, files: this.vfs.files, dirs: this.vfs.dirs, modes: this.vfs.modes, vfsRoot:",
    "reason": "Include permission metadata on Runner child startup.",
    "dependencies": [
      "worker.load-modes",
      "vfs.mode-state"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "runner.script-modes",
    "file": "apps/playground/src/runner.ts",
    "selector": "worker.postMessage({ type: \"start\", script, args: [], files: this.vfs.files, dirs: this.vfs.dirs, vfsRoot:",
    "code": "worker.postMessage({ type: \"start\", script, args: [], files: this.vfs.files, dirs: this.vfs.dirs, modes: this.vfs.modes, vfsRoot:",
    "reason": "Include permission metadata on startup of Runner's separate script worker path.",
    "dependencies": [
      "worker.load-modes",
      "vfs.mode-state"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "worker.load-modes",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "  vfs.load(e.data.files, e.data.dirs);",
    "code": "  vfs.load(e.data.files, e.data.dirs, e.data.modes);",
    "reason": "Hydrate initial worker VFS with the snapshot modes rather than defaulting all permissions.",
    "dependencies": [
      "vfs.load-modes-state",
      "runner.main-modes",
      "runner.child-modes",
      "runner.script-modes"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "worker.receive-mode",
    "file": "apps/playground/src/worker/runtime.ts",
    "selector": "  else if (m.op === \"mkdir\") vfs.mkdir(m.path);",
    "code": "  else if (m.op === \"mkdir\") vfs.mkdir(m.path);\n  else if (m.op === \"mode\") vfs.setMode(m.path, m.data as number);",
    "reason": "Apply live mode messages in worker VFS.",
    "dependencies": [
      "vfs.mode-state",
      "runner.mirror-mode-op"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "sw.install-verified-shell",
    "file": "apps/playground/src/sw.ts",
    "selector": "self.addEventListener(\"install\", () => self.skipWaiting());",
    "code": "self.addEventListener(\"install\", (event) => event.waitUntil((async () => {\n  if (!SHELL) throw new Error(\"Run Bun offline asset manifest is missing\");\n  const cache = await caches.open(SHELL_CACHE);\n  for (const [path, hash] of Object.entries(SHELL)) {\n    const key = shellKey(path, hash);\n    if (await cache.match(key)) continue;\n    const response = await fetch(new URL(`${BASE}${path}`, self.location.href), { cache: \"no-cache\" });\n    if (!response.ok || response.status !== 200 || response.type !== \"basic\" ||\n        await sha256(await response.clone().arrayBuffer()) !== hash) {\n      throw new Error(`Run Bun offline asset unavailable or changed: ${path}`);\n    }\n    await cache.put(key, response);\n  }\n  await self.skipWaiting();\n})()));",
    "reason": "Precache each manifest asset before install completes; verify HTTP 200 same-origin and SHA-256 and reject a missing manifest.",
    "dependencies": [
      "upstream SHELL SHELL_CACHE shellKey sha256",
      "assembly.hosting"
    ],
    "validation": [
      "runbun-build",
      "runbun-offline",
      "omp-real-browser"
    ]
  },
  {
    "id": "sw.shell-cache-first-option",
    "file": "apps/playground/src/sw.ts",
    "selector": "async function fromShell(e: FetchEvent, path: string): Promise<Response> {",
    "code": "async function fromShell(e: FetchEvent, path: string, cacheFirst = false): Promise<Response> {",
    "reason": "Provide a cache-first path for the host frame without changing the default for other shell assets.",
    "dependencies": [
      "sw.host-frame-route",
      "upstream fromShell"
    ],
    "validation": [
      "runbun-build",
      "runbun-offline",
      "omp-real-browser"
    ]
  },
  {
    "id": "sw.keep-other-navigation-network-first",
    "file": "apps/playground/src/sw.ts",
    "selector": "  if (e.request.mode === \"navigate\") {\n    try {\n      const res = await fetch(e.request);",
    "code": "  if (!cacheFirst && e.request.mode === \"navigate\") {\n    try {\n      const res = await fetch(e.request);",
    "reason": "Skip network-first navigation only for the explicitly cached host frame; preserve preview and normal shell behavior.",
    "dependencies": [
      "sw.shell-cache-first-option"
    ],
    "validation": [
      "runbun-build",
      "runbun-offline",
      "omp-real-browser"
    ]
  },
  {
    "id": "sw.host-frame-route",
    "file": "apps/playground/src/sw.ts",
    "selector": "else if (e.request.mode === \"navigate\" && e.request.destination === \"iframe\" && !url.pathname.startsWith(PREVIEW) && !FRAMED.test(url.pathname))",
    "code": "// The OMP host iframe is the runtime shell, never a project preview.\n  else if (SHELL?.[\"index.html\"] && e.request.mode === \"navigate\" && e.request.method === \"GET\" &&\n           (url.pathname === BASE || url.pathname === `${BASE}index.html`) &&\n           (!e.request.referrer || !new URL(e.request.referrer).pathname.startsWith(PREVIEW)))\n    e.respondWith(fromShell(e, \"index.html\", true));\n  ",
    "reason": "Route exact GET navigation to the OMP frame/index above preview fallback without intercepting navigation referred from project preview.",
    "dependencies": [
      "sw.shell-cache-first-option",
      "upstream BASE PREVIEW routing"
    ],
    "validation": [
      "runbun-build",
      "runbun-offline",
      "omp-real-browser"
    ],
    "placement": "before"
  },
  {
    "id": "sw.scope-cache-name",
    "file": "apps/playground/src/sw.ts",
    "selector": "const SHELL_CACHE = \"app-shell\";",
    "code": "const SHELL_CACHE = \"web-llm-runbun-shell-v1\";",
    "reason": "Namespace Run Bun's CacheStorage so it does not share the generic upstream name with the outer PWA or external instances.",
    "dependencies": [
      "sw.install-verified-shell"
    ],
    "validation": [
      "runbun-build",
      "runbun-offline",
      "server-scope"
    ]
  },
  {
    "id": "sw.deadline",
    "file": "apps/playground/src/sw.ts",
    "selector": "const ASK_TIMEOUT = 30_000;",
    "code": "const ASK_TIMEOUT = 180_000;",
    "reason": "Give module-serving RPC a bounded 180-second deadline during initial stock CLI transpilation.",
    "dependencies": [
      "upstream service worker ASK_TIMEOUT",
      "runner.start-timeout"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "sqlite.expose-engine-query",
    "file": "apps/playground/src/worker/node/sqliteEngine.ts",
    "selector": "export const loaded = () => !!w;",
    "code": "export const loaded = () => !!w;\nexport const holdsPath = (path: string) => files?.holdsPath(path) ?? false;",
    "reason": "Expose the live SQLite VFS ownership test without loading a replacement database engine.",
    "dependencies": [
      "sqlite.held-paths",
      "worker.install-runtime"
    ],
    "validation": [
      "runbun-build",
      "runbun-sqlite"
    ]
  },
  {
    "id": "sqlite.vfs-query-contract",
    "file": "apps/playground/src/worker/node/sqliteVfs.ts",
    "literal": "  name: string;\n  /** Publishes",
    "code": "  name: string;\n  holdsPath(path: string): boolean;\n  /** Publishes",
    "reason": "Add the held-path operation to Run Bun's internal SQLite VFS interface.",
    "dependencies": [
      "sqlite.held-paths",
      "sqlite.expose-engine-query"
    ],
    "validation": [
      "runbun-build",
      "runbun-sqlite"
    ]
  },
  {
    "id": "sqlite.held-paths",
    "file": "apps/playground/src/worker/node/sqliteVfs.ts",
    "selector": "  return { name, flush };",
    "code": "  const holdsPath = (path: string) => {\n    const p = \"/\" + norm(path);\n    if (nodes.get(p)?.handles.size) return true;\n    const shm = p.endsWith(\"-shm\") && nodes.get(p.slice(0, -4))?.shm;\n    return !!(shm && shm.handles.size);\n  };\n  return { name, flush, holdsPath };",
    "reason": "Report active file handles and SQLite shared-memory handles to OMP lock/cleanup rules.",
    "dependencies": [
      "upstream sqliteVfs nodes handle and SHM records",
      "sqlite.vfs-query-contract"
    ],
    "validation": [
      "runbun-build",
      "runbun-sqlite"
    ]
  },
  {
    "id": "crypto.hkdf-import",
    "file": "apps/playground/src/worker/node/crypto.ts",
    "selector": "import { hmac } from \"@noble/hashes/hmac.js\";",
    "code": "import { hmac } from \"@noble/hashes/hmac.js\";\nimport { hkdf } from \"@noble/hashes/hkdf.js\";",
    "reason": "Use the noble HKDF implementation already in Run Bun's dependency set.",
    "dependencies": [
      "crypto.hkdf-sync"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "crypto.hkdf-sync",
    "file": "apps/playground/src/worker/node/crypto.ts",
    "selector": "  createHmac,\n  hash:",
    "code": "  createHmac,\n  hkdfSync: (digest: string, ikm: Data | KeyObject, salt: Data, info: Data, keylen: number) => {\n    const input = ikm instanceof KeyObject ? secretBytes(ikm) : bytes(ikm);\n    return Uint8Array.from(hkdf(algo(digest), input, bytes(salt), bytes(info), keylen)).buffer;\n  },\n  hash:",
    "reason": "Provide node:crypto hkdfSync, normalizing data and secret KeyObject inputs, and return an ArrayBuffer.",
    "dependencies": [
      "crypto.hkdf-import",
      "upstream secretBytes bytes algo"
    ],
    "validation": [
      "runbun-build"
    ]
  },
  {
    "id": "console.browser-console-import",
    "file": "apps/playground/src/worker/node/index.ts",
    "selector": "import util from \"./util\";",
    "code": "import util from \"./util\";\nimport { Console, configureConsole } from \"../omp-globals/console\";",
    "reason": "Use the local browser-compatible Node Console adapter with Run Bun's existing util formatting.",
    "dependencies": [
      "overlay.globals",
      "console.install-console"
    ],
    "validation": [
      "runbun-build",
      "console-local"
    ]
  },
  {
    "id": "console.install-console",
    "file": "apps/playground/src/worker/node/index.ts",
    "literal": "/** What `Bun` has; runtime.ts types",
    "code": "configureConsole(util.formatWithOptions, util.inspect);\nObject.assign(globalThis.console, { Console });\n\n/** What `Bun` has; runtime.ts types",
    "reason": "Expose Console through the same global object as Run Bun's node:console builtin and configure formatWithOptions/inspect.",
    "dependencies": [
      "console.browser-console-import",
      "upstream global console registration"
    ],
    "validation": [
      "runbun-build",
      "console-local",
      "runbun-help"
    ]
  },
  {
    id: 'path.win32-import',
    file: 'apps/playground/src/worker/node/path.ts',
    selector: 'import { globMatch } from "../../resolver";',
    placement: 'after',
    code: '\nimport createWin32Path from "./omp-path-win32.mjs";',
    reason: 'Use the pinned Node Win32 parser for Windows-syntax strings without changing the POSIX VFS.',
    dependencies: ['scripts/runbun/win32.mjs'],
    validation: ['runbun-build', 'platform-path-win32'],
  },
  {
    id: 'path.win32-canonical',
    file: 'apps/playground/src/worker/node/path.ts',
    selector: 'path.win32 = path;',
    code: String.raw`const win32 = createWin32Path(cwd);
win32.posix = path;
win32.matchesGlob = (p: string, pattern: string) => matchesGlob(
  typeof p === "string" ? p.replaceAll("\\", "/") : p,
  typeof pattern === "string" ? pattern.replaceAll("\\", "/") : pattern,
);
path.win32 = win32;`,
    reason: 'Replace the misleading POSIX alias and preserve Node builtin namespace identity. Adapt Run Bun glob paths for Windows separators.',
    dependencies: ['path.win32-import', 'Run Bun path/posix and path/win32 builtin registration'],
    validation: ['runbun-build', 'platform-path-win32'],
  },
  {
    id: 'url.posix-file-path-encoding',
    file: 'apps/playground/src/worker/node/url.ts',
    selector: String.raw`url.pathname = resolved.replace(/%/g, "%25").replace(/\?/g, "%3F").replace(/#/g, "%23");`,
    code: String.raw`// WHATWG URL normalizes backslashes and removes tabs and newlines.
  url.pathname = resolved.replace(/[%?#\\\t\r\n]/g, (character) =>
    "%" + character.charCodeAt(0).toString(16).toUpperCase().padStart(2, "0")
  );`,
    reason: 'Preserve literal POSIX filename bytes in WHATWG URL parsing for both node:url and Bun.',
    dependencies: ['Run Bun POSIX resolve', 'overlay.globals'],
    validation: ['runbun-build', 'platform-node-url'],
  },
  {
    id: 'stream.writable-web-import',
    file: 'apps/playground/src/worker/node/stream.ts',
    selector: 'import rsTyped from "readable-stream";',
    placement: 'after',
    code: '\nimport { writableToWeb } from "./omp-writable-web";',
    reason: 'Use a browser Web Streams bridge; readable-stream delegates its bridge to an unimplemented browser stub.',
    dependencies: ['scripts/runbun/writable-web.ts', 'Run Bun readable-stream'],
    validation: ['runbun-build', 'platform-node-stream'],
  },
  {
    id: 'stream.writable-to-web',
    file: 'apps/playground/src/worker/node/stream.ts',
    selector: 'const streamPromises = rs.promises;',
    placement: 'after',
    code: '\nrs.Writable.toWeb = writableToWeb;\n',
    reason: 'Make the real writable bridge available to stock ACP stdio through the existing node:stream namespace.',
    dependencies: ['stream.writable-web-import'],
    validation: ['runbun-build', 'platform-node-stream'],
  },
  {
    id: 'plugin.resolve-file-import-with-query',
    file: 'apps/playground/src/worker/plugins.ts',
    selector: 'function resolveSpec(spec: string, importer: string, kind: "import" | "require", sync: boolean): Target | Promise<Target> {',
    placement: 'before',
    code: String.raw`function resolveFileSpecifier(spec: string, dir: string, kind: "import" | "require") {
  // Bun resolves relative/absolute filesystem imports without the query,
  // then retains it in onLoad's path and the module cache identity.
  const query = kind === "import" && /^(\/|\.\.?\/)/.test(spec) ? spec.indexOf("?") : -1;
  if (query < 0) return host!.resolve(spec, dir, kind);
  const file = host!.resolve(spec.slice(0, query), dir, kind);
  return file === null ? null : file + spec.slice(query);
}

`,
    reason: 'Stock OMP loads actual extension files with a timestamp query and handles SDK imports in the plugin onLoad hook.',
    dependencies: ['Run Bun plugin resolution gates', 'plugin.unresolved-file-still-throws'],
    validation: ['runbun-build', 'stock-cli-extension-sdk', 'plugin-unhandled-import'],
  },
  {
    id: 'plugin.match-file-import-query',
    file: 'apps/playground/src/worker/plugins.ts',
    selector: 'const normal = host.resolve(spec, dirOf(importer), "import");',
    code: 'const normal = resolveFileSpecifier(spec, dirOf(importer), "import");',
    reason: 'Match the onLoad filter against the resolved pathname plus the cache-busting query, before native import fallback.',
    dependencies: ['plugin.resolve-file-import-with-query'],
    validation: ['runbun-build', 'stock-cli-extension-sdk'],
  },
  {
    id: 'plugin.retain-file-import-query',
    file: 'apps/playground/src/worker/plugins.ts',
    selector: 'normal = host!.resolve(spec, dirOf(importer), kind);',
    code: 'normal = resolveFileSpecifier(spec, dirOf(importer), kind);',
    reason: 'Keep the query in the actual hook payload and module cache key.',
    dependencies: ['plugin.resolve-file-import-with-query'],
    validation: ['runbun-build', 'stock-cli-extension-sdk'],
  },
  {
    id: 'plugin.transpile-extension-by-file-path',
    file: 'apps/playground/src/worker/plugins.ts',
    selector: 'function loaded(r: unknown, { ns, path }: { ns: string; path: string }): Loaded {',
    code: `function loaded(r: unknown, { ns, path: loadedPath }: { ns: string; path: string }): Loaded {
  const query = ns === "file" ? loadedPath.indexOf("?") : -1;
  const path = query < 0 ? loadedPath : loadedPath.slice(0, query);`,
    reason: 'Use the physical VFS filename to derive the loader and source import base, leaving query-specific cache identity untouched.',
    dependencies: ['plugin.retain-file-import-query', 'Run Bun plugin source routing'],
    validation: ['runbun-build', 'stock-cli-extension-sdk'],
  },
];
