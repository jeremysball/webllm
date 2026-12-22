import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { checkSubstitutions } from "./structural-semantics.mjs";
import { checkPlatformEvidence, checkTransforms, compareStructural,
  inventoryStructuralSurface, readTrustedBaseline } from "./structural.mjs";

const packageName = "@oh-my-pi/pi-natives";
const oldCommit = "a".repeat(40);
const newCommit = "b".repeat(40);
const native = "packages/natives";
const declaration = `${native}/native/index.d.ts`;
const wrapper = `${native}/native/index.js`;
const adapter = "public/components/omp-native/adapter.ts";
const loader = "public/components/omp-native/loader-state.ts";
const production = "packages/coding-agent/src/cli.ts";
const fixturePath = "test/parity.test.mjs";
const fixture = { id: "gate-b:trim", path: fixturePath, scope: "Trim ASCII whitespace" };
const trim = `${packageName}#trim`;

function put(root, path, text) {
  const file = join(root, path);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
  return file;
}

function setup(t) {
  const root = mkdtempSync(join(tmpdir(), "webllm-structure-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const sourceRoot = join(root, "upstream");
  const projectRoot = join(root, "project");
  put(sourceRoot, "package.json", JSON.stringify({ name: "upstream" }));
  put(sourceRoot, `${native}/package.json`, JSON.stringify({
    name: packageName,
    version: "19.4.11",
    exports: { ".": { types: "./native/index.d.ts", import: "./native/index.js" } },
  }));
  put(sourceRoot, "packages/coding-agent/package.json", JSON.stringify({
    name: "@oh-my-pi/pi-coding-agent", dependencies: { [packageName]: "catalog:" },
  }));
  mkdirSync(join(sourceRoot, "scripts"));
  put(sourceRoot, declaration, ["export declare function trim(input: string): string;",
    "export declare function size(input: string): number;"].join("\n"));
  put(sourceRoot, wrapper, ["import { loadNative } from './loader-state.js';",
    "const bindings = loadNative();",
    "export const trim = bindings.trim;", "export const size = bindings.size;"].join("\n"));
  put(sourceRoot, `${native}/native/loader-state.js`,
    "export const loadNative = () => ({ trim: (input) => input.trim(), size: (input) => input.length });");
  put(sourceRoot, production, `import { trim } from '${packageName}';
    export const report = trim(process.cwd());`);
  put(projectRoot, adapter, `export function trim(input: string) { return input.trim(); }
    export function size(input: string) { return input.length; }`);
  put(projectRoot, loader, "import * as bindings from './adapter.ts';\nexport function loadNative() { return bindings; }");
  put(projectRoot, fixturePath, `import assert from 'node:assert/strict';
    import { trim } from '../${adapter}'; assert.equal(trim(' a '), 'a');`);
  put(projectRoot, "scripts/omp-compat/parity.mjs", `if (!process.cwd()) throw new Error("Missing cwd");`);
  const getSurface = commit => inventoryStructuralSurface(sourceRoot, commit);
  const policy = surface => ({
    schemaVersion: 1, upstream: surface.upstream, assets: [],
    capabilities: surface.exports.map(binding => ({
      ...binding, implementation: { path: adapter, export: binding.name },
      status: "supported", limits: [], rationale: "Browser JS string operations",
      unavailableBehavior: null, verification: [fixture],
    })),
  });
  const platformPolicy = surface => ({
    schemaVersion: 1, upstream: surface.upstream,
    capabilities: [{ id: "global:process#cwd", implementation: "Run Bun virtual cwd",
      status: "supported", limits: [], rationale: "Run Bun virtual filesystem",
      unavailableBehavior: null, verification: [{
        id: "gate-b:platform", path: "scripts/omp-compat/parity.mjs",
        scope: "Resolve cwd after changing virtual directories", case: "cwd-after-chdir",
      }] }],
  });
  const approved = getSurface(oldCommit);
  const baseline = { schemaVersion: 1,
    release: { version: approved.upstream.version, commit: oldCommit, sha256: "c".repeat(64) },
    capabilities: policy(approved), platformCapabilities: platformPolicy(approved),
    surface: approved,
  };
  function compare(mutate = () => {}) {
    const surface = getSurface(newCommit);
    const capabilities = policy(surface);
    const platformCapabilities = platformPolicy(surface);
    mutate(capabilities, platformCapabilities);
    const issues = [];
    const { diff, caps } = compareStructural({ projectRoot, baseline, surface,
      capabilities, platformCapabilities,
      issue: (code, id, message) => issues.push({ code, id, message }) });
    return { diff, caps, issues, surface };
  }
  function substitutions() {
    const { surface, caps, issues } = compare();
    checkSubstitutions({ sourceRoot, projectRoot, surface, caps,
      moduleMap: { [packageName]: wrapper }, loaderState: {
        path: loader, importSpecifier: "./loader-state.js",
      }, issue: (code, id, message) => issues.push({ code, id, message }) });
    return issues;
  }
  return { root, sourceRoot, projectRoot, baseline, compare, substitutions };
}

function hasIssue(issues, code, id) {
  assert.ok(issues.some(issue => issue.code === code && issue.id === id),
    `Expected ${code} (${id}); got ${JSON.stringify(issues)}`);
}

test("removing the declared AND runtime export still fails against the approved pin", t => {
  const { sourceRoot, compare } = setup(t);
  put(sourceRoot, production, "export const report = process.cwd();");
  put(sourceRoot, declaration, "export declare function size(input: string): number;");
  put(sourceRoot, wrapper, "export const size = input => input.length;");
  const { diff, issues } = compare();
  assert.equal(diff.exports.removed[0].id, trim);
  hasIssue(issues, "native-export-removed", trim);
});

test("rewriting the candidate manifest cannot conceal a changed signature", t => {
  const { sourceRoot, compare } = setup(t);
  put(sourceRoot, declaration, ["export declare function trim(input: Uint8Array): string;",
    "export declare function size(input: string): number;"].join("\n"));
  const { diff, issues } = compare();
  assert.deepEqual(diff.exports.changed[0].before.signatures,
    ["export declare function trim(input: string): string;"]);
  assert.match(diff.exports.changed[0].after.signatures[0], /Uint8Array/);
  hasIssue(issues, "native-signature-changed", trim);
});

test("substitution rejects a declaration masquerading as a runtime export", t => {
  const { projectRoot, substitutions } = setup(t);
  put(projectRoot, adapter, "export declare function trim(s: string): string;\nexport function size(s: string) { return s.length; }");
  hasIssue(substitutions(), "broken-adapter", trim);
  put(projectRoot, adapter, "export const trim = (s: string) => s.trim();\nexport function size(s: string) { return s.length; }");
  assert.deepEqual(substitutions(), []);
});

test("a typed adapter is insufficient if the wrapper never exposes its binding", t => {
  const { sourceRoot, substitutions } = setup(t);
  put(sourceRoot, wrapper, `import { loadNative } from './loader-state.js';
    const bindings = loadNative();
    export const trim = bindings.size;
    export const size = bindings.size;`);
  hasIssue(substitutions(), "unrouted-adapter", trim);
});

test("asserting a browser loader type cannot turn an empty runtime object into bindings", t => {
  const { projectRoot, substitutions } = setup(t);
  put(projectRoot, loader, `import * as bindings from './adapter.ts';
    export function loadNative() { return {} as typeof bindings; }`);
  hasIssue(substitutions(), "broken-substitution", "./loader-state.js");
});

test("substitution rejects a wrong signature and a constant fake implementation", t => {
  const { projectRoot, substitutions } = setup(t);
  put(projectRoot, adapter, "export const trim = (input: number) => input.toString();\nexport function size(s: string) { return s.length; }");
  hasIssue(substitutions(), "adapter-signature", trim);
  put(projectRoot, adapter, "export const trim = (_input: string) => '';\nexport function size(s: string) { return s.length; }");
  hasIssue(substitutions(), "fake-adapter", trim);
  put(projectRoot, adapter, "export const trim = (input: string): any => input.length;\nexport function size(s: string) { return s.length; }");
  hasIssue(substitutions(), "fake-adapter", trim);
});

test("unsupported status and manifest removal cannot erase approved support", t => {
  const { compare } = setup(t);
  const { diff, issues } = compare(({ capabilities }) => {
    const target = capabilities.find(row => row.id === trim);
    target.status = "unsupported";
    target.implementation = null;
    target.limits = ["Feature disabled"];
    target.unavailableBehavior = "Explicit unsupported error";
  });
  assert.equal(diff.capabilities.changed.find(row => row.id === trim).after.status, "unsupported");
  hasIssue(issues, "capability-downgrade", trim);
  hasIssue(issues, "missing-degradation-verification", trim);
  const removed = compare(manifest => {
    manifest.capabilities = manifest.capabilities.filter(row => row.id !== trim);
  });
  assert.equal(removed.diff.capabilities.removed[0].id, trim);
  hasIssue(removed.issues, "capability-removal", trim);
  const unexecuted = compare(({ capabilities }) => {
    capabilities.find(row => row.id === trim).verification = [
      { ...fixture, id: "existing:trim" },
    ];
  });
  hasIssue(unexecuted.issues, "missing-verification", trim);
});

test("new runtime APIs fail closed while ordinary JS dependency additions are visible drift", t => {
  const { sourceRoot, compare } = setup(t);
  put(sourceRoot, production, `import { trim } from '${packageName}';
    import { dlopen as openNative } from 'bun:ffi';
    import type { FFIType } from 'bun:ffi';
    import addon from './example.node';
    export const report = trim(process.cwd());
    export const load = () => openNative('example.so', {});
    export function local(Bun: { spawn(): number }) { return Bun.spawn(); }`);
  appendFileSync(join(sourceRoot, wrapper), "\nconst path = process.cwd();\n");
  put(sourceRoot, "packages/coding-agent/package.json", JSON.stringify({
    name: "@oh-my-pi/pi-coding-agent", dependencies: {
      [packageName]: "catalog:", ordinary: "1.0.0", bridge: "1.0.0",
    },
  }));
  put(sourceRoot, "bun.lock", JSON.stringify({
    packages: { bridge: ["bridge@1.0.0", "", { os: "linux" }] },
  }));
  const { diff, issues } = compare();
  assert.deepEqual(diff.platformApis.added.map(row => row.id), ["bun:ffi#dlopen"]);
  assert.deepEqual(diff.dependencies.added.map(row => row.id),
    ["addon:./example.node", "dependency:bridge", "dependency:ordinary",
      "platform-package:bridge"]);
  hasIssue(issues, "unclassified-capability", "bun:ffi#dlopen");
  hasIssue(issues, "unclassified-capability", "addon:./example.node");
  hasIssue(issues, "platform-api-use-added", "global:process#cwd");
  assert.ok(diff.platformApis.changed.find(row =>
    row.id === "global:process#cwd").after.paths.includes(wrapper));
  hasIssue(issues, "native-dependency-added", "addon:./example.node");
  hasIssue(issues, "native-dependency-added", "platform-package:bridge");
  assert.equal(issues.filter(row => row.id === "dependency:ordinary").length, 0);
});

test("trusted baseline bytes must match an independent digest", t => {
  const { root, baseline } = setup(t);
  const data = JSON.stringify(baseline);
  const path = put(root, "approved.json", data);
  const hash = createHash("sha256").update(data).digest("hex");
  assert.deepEqual(readTrustedBaseline(path, hash), baseline);
  put(root, "approved.json", JSON.stringify({ ...baseline, release: { ...baseline.release, version: "22.0.0" } }));
  assert.throws(() => readTrustedBaseline(path, hash), /does not match/);
});

test("a digest-matched baseline cannot omit a classification from its own surface", t => {
  const { root, baseline, compare } = setup(t);
  const incomplete = { ...baseline, capabilities: { ...baseline.capabilities,
    capabilities: baseline.capabilities.capabilities.filter(row => row.id !== trim) } };
  const data = JSON.stringify(incomplete);
  const path = put(root, "incomplete-policy.json", data);
  const hash = createHash("sha256").update(data).digest("hex");
  Object.assign(baseline, readTrustedBaseline(path, hash));
  hasIssue(compare().issues, "invalid-baseline", trim);
});

test("trusted runtime transform validator rejects an absent required anchor", async t => {
  const { root } = setup(t);
  const { validateRuntimeTransforms } = await import("./runtime-transforms.mjs");
  const issues = [];
  const results = await checkTransforms([["runtime", validateRuntimeTransforms]],
    { runtimeRoot: root }, (code, id, message) => issues.push({ code, id, message }));
  assert.equal(results[0].ok, false);
  hasIssue(issues, "invalid-transform", "runtime");
  assert.match(issues[0].message, /(?:ENOENT|anchor|missing|match)/i);
});

test("an unrelated passing platform probe does not satisfy a capability fixture", t => {
  const { projectRoot, baseline } = setup(t);
  const { capabilities: [cwd], ...platform } = baseline.platformCapabilities;
  const verification = ["cwd-on-startup", "cwd-after-chdir"].map(key => ({
    id: "gate-b:platform", path: "scripts/omp-compat/parity.mjs",
    scope: `Observe ${key}`, case: key,
  }));
  put(projectRoot, "compat/omp/capabilities.json", JSON.stringify(baseline.capabilities));
  put(projectRoot, "compat/omp/platform-capabilities.json",
    JSON.stringify({ ...platform, parts: ["platform/fs.json"] }));
  put(projectRoot, "compat/omp/platform/fs.json", JSON.stringify([{ ...cwd, verification }]));
  const check = { id: verification[0].id, status: "pass",
    browser: { observed: { "cwd-on-startup": "/" } } };
  const native = { id: fixture.id, status: "pass", browser: { observed: "a" } };
  const evidence = checks => checkPlatformEvidence({ projectRoot, checks: [native, ...checks] });
  hasIssue(evidence([check]).issues, "unverified-capability-fixture", cwd.id);
  check.browser.observed["cwd-after-chdir"] = "/workspace";
  assert.deepEqual(evidence([check]), { ok: true, issues: [] });
});
