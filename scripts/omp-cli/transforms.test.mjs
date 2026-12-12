import assert from "node:assert/strict";
import * as fs from "node:fs/promises";
import { tmpdir } from "node:os";
import * as path from "node:path";
import { test } from "node:test";
import ts from "typescript";
import { adaptBrowserSource } from "./transforms.mjs";

const protocolPath = "coding-agent/src/internal-urls/agent-protocol.ts";
const root = process.env.OMP_UPSTREAM_SOURCE;

async function readUpstream(file) {
  assert.ok(root, "Set OMP_UPSTREAM_SOURCE to an extracted OMP checkout");
  return fs.readFile(path.join(root, "packages", file), "utf8");
}

async function agentProtocol(directory) {
  const adapted = adaptBrowserSource(protocolPath, await readUpstream(protocolPath));
  const ast = ts.createSourceFile(protocolPath, adapted, ts.ScriptTarget.Latest);
  // Exercise the complete upstream Handler and real temp files without loading
  // the CLI's unrelated LLM clients, desktop IPC and extension entrypoints.
  const module = ast.statements.filter(node => !ts.isImportDeclaration(node));
  const source = module.map(node => node.getText(ast)).join("\n");
  const javascript = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  }).outputText;
  const artifact = { kind: "sub" };
  const registry = {
    get: id => id === "scout" ? artifact : undefined,
    isRunning: () => false,
  };
  const bindings = {
    fs, path, Bun: { version: "1.4.5-browser", file: Bun.file },
    callerTranscriptStorage: () => undefined,
    artifactsDirsFromRegistry: () => [directory],
    isTranscriptRefInScope: ref => ref === artifact,
    AgentRegistry: { global: () => registry },
  };
  const exports = {};
  new Function("exports", ...Object.keys(bindings), javascript)(
    exports, ...Object.values(bindings),
  );
  return new exports.AgentProtocolHandler();
}

const agentUrl = (host, pathname = "") => ({
  hostname: host, rawHost: host, pathname, href: `agent://${host}${pathname}`,
});

async function withPublishedOutput(run) {
  const directory = await fs.mkdtemp(path.join(tmpdir(), "omp-agent-protocol-"));
  try {
    const artifact = path.join(directory, "scout.md");
    await fs.writeFile(artifact, "scout's actual output\n");
    await run(await agentProtocol(directory), artifact);
  } finally {
    await fs.rm(directory, { recursive: true, force: true });
  }
}

test("a published same-session agent can be located and read in browser OMP", async () => {
  await withPublishedOutput(async (handler, artifact) => {
    const located = await handler.locate(agentUrl("scout")).catch(error => error);
    assert.equal(located, artifact);
    const resolved = await handler.resolve(agentUrl(String(process.pid), "/scout"));
    assert.equal(resolved.content, "scout's actual output\n");
  });
});

test("locate reports unsupported desktop peers even for PID paths", async () => {
  await withPublishedOutput(async handler => {
    assert.equal(await handler.locate(agentUrl(String(process.pid), "/scout")), null);
    for (const url of [agentUrl("peers"), agentUrl(String(process.pid + 1), "/scout")]) {
      await assert.rejects(handler.locate(url), /Cross-instance agent messaging requires Linux mode/);
    }
  });
});

test("a duplicated locate guard blocks the release instead of patching one arbitrary branch", async () => {
  const source = await readUpstream(protocolPath);
  const guard = 'if (outputId === "all" || hasPathExtraction(url)) return null;';
  const changed = source.replace(guard, `${guard}\n\t\t${guard}`);
  assert.throws(() => adaptBrowserSource(protocolPath, changed),
    /\[browser-agent-addresses\].*expected exactly one if .* found 2/);
});

test("a new FFI consumer outside the lazy blocks blocks the release", async () => {
  const file = "utils/src/unset-env.ts";
  const source = await readUpstream(file);
  assert.throws(() => adaptBrowserSource(file, `${source}\nexport const usePtr = ptr;\n`),
    /\[lazy-ffi:unsetLibcEnv\].*ptr escapes the tracked lazy FFI blocks/);
});
