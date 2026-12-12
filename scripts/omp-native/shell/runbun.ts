import {
  type Command, type CommandCtx, EMPTY, ExitSignal, Shell as Interpreter, ShellEnv, type ShellFs,
  type ShellOptions, type Writer, resolvePath,
} from "../shell/interp";
import type {Atom, Expr, PipelineItem, Redirect, Script, Stmt} from "../shell/ast";
import {builtins as standardBuiltins} from "../shell/builtins";
import type {Environment, RunBunShell, RunRequest} from "./omp-shell-protocol";

declare global {
  var ompNativeRunBunShell: RunBunShell | undefined;
}

// These cannot have their usual semantics in Run Bun. In particular, never
// mistake a package binary for a shell builtin that would load another script.
const unavailable: Record<string, true> = {
  ".": true, source: true, bash: true, sh: true, zsh: true, dash: true, fish: true, ksh: true,
  "if": true, "then": true, "else": true, "elif": true, "fi": true, "case": true, "esac": true,
  "for": true, "select": true, "while": true, "until": true, "do": true, "done": true, "in": true,
  "function": true, coproc: true, alias: true, unalias: true, enable: true, shopt: true, hash: true,
  readonly: true, declare: true, typeset: true, local: true, read: true, readarray: true, mapfile: true,
  return: true, break: true, continue: true, shift: true, pushd: true, popd: true, ulimit: true, umask: true,
  exec: true, eval: true, set: true, unset: true, trap: true, command: true, builtin: true,
  nohup: true, disown: true, jobs: true, fg: true, bg: true, wait: true, say: true,
};
const toolStdinLimit = 16 * 1024 * 1024;

async function readToolStdin(ctx: CommandCtx): Promise<string> {
  const decoder = new TextDecoder("utf-8", {fatal: true, ignoreBOM: true});
  const pieces: string[] = [];
  let bytes = 0;
  try {
    while (!ctx.signal.aborted) {
      const chunk = await ctx.stdin.read();
      if (!chunk) break;
      bytes += chunk.length;
      if (bytes > toolStdinLimit) throw new Error(`stdin exceeds the ${toolStdinLimit} byte limit`);
      pieces.push(decoder.decode(chunk, {stream: true}));
    }
    pieces.push(decoder.decode());
    return pieces.join("");
  } finally {
    ctx.stdin.close();
  }
}

function local(path: string): string {
  // The interpreter normalizes scheme://path before its filesystem call.
  // Never reinterpret a URL as a writable local VFS path.
  if (/(?:^|\/)[a-z][a-z\d+.-]*:(?:\/|$)/i.test(path)) {
    throw new Error(`OMP URL filesystems are not supported by the browser shell: ${path}`);
  }
  return path;
}

function filesystem(fs: ShellFs, access: RunRequest["access"]): ShellFs {
  const wrapped: ShellFs = {
    stat: path => fs.stat(local(path)),
    readdir: path => { const target = local(path); access("read"); return fs.readdir(target); },
    read: path => { const target = local(path); access("read"); return fs.read(target); },
    write: (path, data) => { const target = local(path); access("write"); fs.write(target, data); },
    mkdir: path => { const target = local(path); access("write"); fs.mkdir(target); },
    remove: path => { const target = local(path); access("write"); fs.remove(target); },
    rename: (from, to) => {
      const source = local(from);
      const target = local(to);
      access("write");
      fs.rename(source, target);
    },
  };
  const touch = fs.touch;
  if (touch) wrapped.touch = (path, time) => { const target = local(path); access("write"); touch(target, time); };
  return wrapped;
}

function stream(output: RunRequest["output"]): Writer & {flush(): void} {
  const decode = new TextDecoder();
  const emit = (text: string) => { if (text) output(text); };
  return {
    write(chunk) {
      if (typeof chunk === "string") {
        emit(decode.decode());
        emit(chunk);
      } else {
        emit(decode.decode(chunk, {stream: true}));
      }
      return Promise.resolve(true);
    },
    flush: () => emit(decode.decode()),
  };
}

function validate(script: Script, restrictions: readonly string[]): void {
  function word(atom: Atom): string | undefined {
    let text = "";
    let dynamic = false;
    for (const part of "simple" in atom ? [atom.simple] : atom.compound.atoms) {
      if ("Text" in part) text += part.Text;
      else if ("quoted_empty" in part) continue;
      else {
        if ("cmd_subst" in part) statements(part.cmd_subst.script.stmts);
        if ("Var" in part && !/^[a-z_][a-z_\d]*$/i.test(part.Var)) {
          throw new Error(`Unsupported browser shell parameter: $${part.Var}`);
        }
        dynamic = true;
      }
    }
    return dynamic ? undefined : text;
  }

  function redirect(target: Redirect | null): void {
    if (!target) return;
    if (!("atom" in target)) throw new Error("Browser shell requires a file as the redirection target");
    word(target.atom);
  }

  function expression(node: Expr | PipelineItem): void {
    if ("cmd" in node) {
      const {assigns, name_and_args, redirect_file} = node.cmd;
      for (const {value} of assigns) word(value);
      redirect(redirect_file);
      const [name, ...args] = name_and_args.map(word);
      if (!name) throw new Error("Browser shell requires a literal command name");
      // Verify what Run Bun will execute against what OMP's policy actually
      // analyzed. For example, its $'…' result can differ from Bash's.
      const matches = args.every(arg => arg !== undefined)
        ? restrictions.includes([name, ...args].join(" ").trimEnd())
        : restrictions.some(segment => segment === name || segment.startsWith(`${name} `));
      if (!matches) throw new Error(`Browser shell interpretation differs from Bash for: ${name}`);
    } else if ("assign" in node) {
      for (const {value} of node.assign) word(value);
    } else if ("assigns" in node) {
      for (const {value} of node.assigns) word(value);
    } else if ("binary" in node) {
      expression(node.binary.left);
      expression(node.binary.right);
    } else if ("pipeline" in node) {
      for (const item of node.pipeline.items) expression(item);
    } else if ("subshell" in node) {
      redirect(node.subshell.redirect);
      statements(node.subshell.script.stmts);
    } else if ("if" in node) {
      statements(node.if.cond);
      statements(node.if.then);
      for (const branch of node.if.else_parts) statements(branch);
    } else {
      for (const arg of node.condexpr.args) word(arg);
    }
  }

  function statements(stmts: readonly Stmt[]): void {
    for (const {exprs} of stmts) for (const expr of exprs) expression(expr);
  }

  statements(script.stmts);
}

export function installOmpShell(
  host: ShellOptions,
  process: {cwd(): string; env: Environment},
  launchesShellSource: (context: CommandCtx) => boolean,
): void {
  const builtins = {...host.builtins};
  Object.setPrototypeOf(builtins, null);
  const names = Object.keys(builtins);
  const reserved = [...new Set([...names, ...Object.keys(unavailable)])].sort();
  globalThis.ompNativeRunBunShell = {
    cwd: () => process.cwd(),
    env: () => process.env,
    extensions: names.filter(name => !Object.hasOwn(standardBuiltins, name)).sort(),
    reserved,
    async run({command, restrictions, state, signal, commands, access, output}) {
      // Parse the complete line before allowing any side effects, with Run Bun's own shell parser.
      const ast = host.wasm.parse(command);
      validate(ast, restrictions);
      const fs = filesystem(host.fs, access);
      const cwd = resolvePath(process.cwd(), local(state.cwd));
      if (!fs.stat(cwd)?.dir) throw new Error(`Browser shell directory does not exist: ${cwd}`);
      const env = new ShellEnv(cwd, state.vars, state.exported, ["sh"]);
      const stdout = stream(output);
      const stderr = stream(output);
      let exited = false;
      const runBuiltins = {...builtins};
      Object.setPrototypeOf(runBuiltins, null);
      const exit = runBuiltins.exit;
      if (exit) runBuiltins.exit = async ctx => {
        const code = await exit(ctx);
        if (ctx.argv.length > 2) return code;
        // Run Bun's exit normally returns as a builtin, whereas in OMP it
        // must stop this script before any following command can run.
        if (ctx.shell === env) exited = true;
        throw new ExitSignal(code);
      };
      const sessionCommands: Record<string, Command> = {};
      Object.setPrototypeOf(sessionCommands, null);
      if (commands) for (const name of commands.names) {
        if (Object.hasOwn(runBuiltins, name) || Object.hasOwn(unavailable, name)) {
          throw new Error(`Browser shell cannot override reserved command: ${name}`);
        }
        sessionCommands[name] = async ctx => {
          const argv = ctx.argv.slice(1);
          let stdin = "";
          if (argv.includes("-")) {
            try {
              stdin = await readToolStdin(ctx);
            } catch (error) {
              if (ctx.signal.aborted) return 130;
              const reason = error instanceof TypeError ? "stdin is not valid UTF-8"
                : error instanceof Error ? error.message : String(error);
              await ctx.stderr.write(`${name}: ${reason}\n`);
              return 2;
            }
          }
          if (ctx.signal.aborted) return 130;
          const lease = new AbortController();
          const {promise: cancelled, resolve: cancel} = Promise.withResolvers<undefined>();
          ctx.signal.addEventListener("abort", () => { cancel(undefined); }, {once: true, signal: lease.signal});
          try {
            const request = commands.handler({name, argv, cwd: ctx.shell.cwd, stdin});
            const response = await Promise.race([request, cancelled]);
            if (!response || ctx.signal.aborted) return 130;
            await ctx.stdout.write(response.stdout);
            await ctx.stderr.write(response.stderr);
            return Math.max(0, Math.min(255, response.exitCode));
          } catch (error) {
            if (ctx.signal.aborted) return 130;
            const reason = error instanceof Error ? error.message : String(error);
            await ctx.stderr.write(`${name}: ${reason.trimEnd()}\n`);
            return 1;
          } finally {
            lease.abort();
          }
        };
      }
      const shell = new Interpreter({
        ...host, fs, signal, builtins: runBuiltins, commands: sessionCommands,
        resolvePath: (dir: string, path: string) => resolvePath(dir, local(path)),
        external(name, cwd, path) {
          const base = name.slice(name.lastIndexOf("/") + 1);
          if (Object.hasOwn(unavailable, base) || /^[a-z][a-z\d+.-]*:\/\//i.test(name)) {
            return async ctx => {
              await ctx.stderr.write(`${name}: unavailable in the browser shell\n`);
              return 126;
            };
          }
          const run = host.external?.(name, cwd, path);
          if (!run) return undefined;
          return async ctx => {
            if (ctx.signal.aborted) return 130;
            if (launchesShellSource(ctx)) {
              await ctx.stderr.write(`${name}: nested shell and package scripts are unavailable in the browser shell\n`);
              return 126;
            }
            access("execute");
            return run(ctx);
          };
        },
      });
      try {
        const exitCode = await shell.run(ast, {stdin: EMPTY, stdout, stderr}, env);
        return {exitCode, exited};
      } finally {
        state.cwd = env.cwd;
        stdout.flush();
        stderr.flush();
      }
    },
  };
}
