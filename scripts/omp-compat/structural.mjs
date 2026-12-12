import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import ts from "typescript";
import { inventoryPlatform } from "./platform-surface.mjs";
import { inventory } from "./surface.mjs";
import { checkSubstitutions, containedFile } from "./structural-semantics.mjs";

const trustedProject = fileURLToPath(new URL("../../", import.meta.url));
const protectedRecipes = [
  "scripts/prepare-browser-omp.mjs",
  ...["build", "module-map", "platform", "transforms", "network-transforms",
    ...["desktop", "editstore", "isolation", "shell", "vcs"]
      .map(domain => `native-${domain}-transforms`)].map(name => `scripts/omp-cli/${name}.mjs`),
  ...["edits", "prepare", "source", "transforms", "win32"].map(name => `scripts/runbun/${name}.mjs`),
  "scripts/runbun/win32.d.mts",
  "scripts/omp-native/build.rs", "scripts/omp-native/upstream.rs",
  ...["edit", "highlight", "shell", "tokenizer"].map(bridge => `scripts/omp-native/${bridge}/build.rs`),
];

function checkProtectedRecipes(projectRoot, issue) {
  if (projectRoot === realpathSync(trustedProject)) return;
  for (const path of protectedRecipes) {
    try {
      const actual = readFileSync(containedFile(projectRoot, path));
      const expected = readFileSync(containedFile(trustedProject, path));
      if (!actual.equals(expected)) throw new Error("Changes require a protected policy update");
    } catch (error) {
      issue("protected-recipe-mismatch", path, error.message);
    }
  }
}

const statuses = new Map([["unsupported", 0], ["partial", 1], ["supported", 2]]);
const manifestPaths = {
  capabilities: "compat/omp/capabilities.json",
  platformCapabilities: "compat/omp/platform-capabilities.json",
};
const sort = (a, b) => a < b ? -1 : a > b ? 1 : 0;
const object = value => value !== null && typeof value === "object" &&
  !Array.isArray(value);
const nonempty = value => typeof value === "string" && value.trim().length > 0;
const nativeDependency = id => !id.startsWith("dependency:");
const addonDependency = id => id.startsWith("addon:");
const digest = value => /^[0-9a-f]{64}$/.test(value ?? "");
const commit = value => /^[0-9a-f]{40}$/.test(value ?? "");

function canonical(value) {
  if (Array.isArray(value)) return value.map(canonical);
  if (object(value)) return Object.fromEntries(Object.keys(value).sort(sort)
    .map(key => [key, canonical(value[key])]));
  return value;
}
const equal = (left, right) =>
  JSON.stringify(canonical(left)) === JSON.stringify(canonical(right));
const upstreamMatches = (left, right) => !!(left && right &&
  left.version === right.version && left.commit === right.commit &&
  left.package === right.package);

function indexed(rows, name, key, issue, select = row => row?.[key]) {
  const result = new Map();
  if (!Array.isArray(rows)) {
    issue("invalid-schema", name, "Expected an array");
    return result;
  }
  for (const row of rows) {
    const id = select(row);
    if (!object(row) || !nonempty(id) || result.has(id)) {
      issue("invalid-schema", name, `Missing or duplicate ${key}: ${id}`);
      continue;
    }
    result.set(id, row);
  }
  return result;
}

const selectExport = ({ id, module, name, kind, runtime, signatures, members }) =>
  ({ id, module, name, kind, runtime, signatures, members });
const selectImport = ({ module, path, kind }) => ({ module, path, kind });
const importRows = imports => Array.isArray(imports) ? [...new Map(imports.map(row => {
  const record = object(row) && selectImport(row);
  if (!record || !Object.values(record).every(nonempty)) return [null, null];
  const id = `${record.module}:${record.path}:${record.kind}`;
  return [id, { id, ...record }];
})).values()] : imports;

function diffRows(before, after, select = row => row) {
  const diff = { added: [], removed: [], changed: [] };
  for (const id of [...new Set([...before.keys(), ...after.keys()])].sort(sort)) {
    if (!before.has(id)) diff.added.push({ id, after: select(after.get(id)) });
    else if (!after.has(id)) diff.removed.push({ id, before: select(before.get(id)) });
    else {
      const prior = select(before.get(id));
      const next = select(after.get(id));
      if (!equal(prior, next)) diff.changed.push({ id, before: prior, after: next });
    }
  }
  return diff;
}

function checkFixture(projectRoot, cap, fixture, platform, fixtureFailures, issue) {
  if (!object(fixture) || !nonempty(fixture.id) || !nonempty(fixture.scope) ||
      !nonempty(fixture.path) || (fixture.case !== undefined && !nonempty(fixture.case)) ||
      (fixture.kind !== undefined && !["behavior", "degradation"].includes(fixture.kind)) ||
      (platform && (!fixture.id.startsWith("gate-b:") || !nonempty(fixture.case) ||
        fixture.path !== "scripts/omp-compat/parity.mjs")) ||
      !/^(test|scripts)\//.test(fixture.path) ||
      !/\.[cm]?[jt]sx?$/.test(fixture.path) || /\.d\.[cm]?ts$/.test(fixture.path)) {
    issue("invalid-verification", cap.id,
      platform ? "Platform fixture needs a Gate B id and exact observed case" :
        "Fixture needs an id, executable test path, and scope");
    return;
  }
  if (fixtureFailures.has(fixture.path)) {
    const prior = fixtureFailures.get(fixture.path);
    if (prior) issue("invalid-verification", cap.id, `${fixture.id}: ${prior}`);
    return;
  }
  try {
    const file = containedFile(projectRoot, fixture.path);
    const ast = ts.createSourceFile(file, readFileSync(file, "utf8"),
      ts.ScriptTarget.Latest, true);
    // Registration alone is not behavioral proof; Gates B/C run protected
    // fixtures. Reject comment-only and declaration-only registrations here.
    if (ast.parseDiagnostics.length || !ast.statements.some(stmt =>
      !ts.isImportDeclaration(stmt) && !ts.isExportDeclaration(stmt) &&
      !ts.isInterfaceDeclaration(stmt) && !ts.isTypeAliasDeclaration(stmt) &&
      !ts.isEmptyStatement(stmt) && !(ts.getCombinedModifierFlags(stmt) &
        ts.ModifierFlags.Ambient))) throw new Error("Fixture has no executable statements");
    fixtureFailures.set(fixture.path, null);
  } catch (error) {
    fixtureFailures.set(fixture.path, error.message);
    issue("invalid-verification", cap.id, `${fixture.id}: ${error.message}`);
  }
}

function checkManifest(projectRoot, manifest, upstream, obligations, type, issue) {
  if (!object(manifest) || manifest.schemaVersion !== 1 ||
      !upstreamMatches(manifest.upstream, upstream)) {
    issue("manifest-provenance", type,
      `Manifest must identify ${upstream.package} ${upstream.version} (${upstream.commit})`);
  }
  const caps = indexed(manifest?.capabilities, type, "id", issue);
  const fixtureFailures = new Map();
  for (const [id, discovered] of obligations) {
    const cap = caps.get(id);
    if (!cap) {
      issue("unclassified-capability", id, "Discovered upstream obligation has no classification");
      continue;
    }
    const native = type === "capabilities";
    if (native && !equal(selectExport(cap), selectExport(discovered))) {
      issue("stale-capability-interface", id,
        "Manifest module, export, runtime kind, signatures, or members differ from upstream");
    }
    const behavioral = native ? discovered.runtime : true;
    if (!statuses.has(cap.status) || !nonempty(cap.rationale) ||
        !Array.isArray(cap.limits) || !cap.limits.every(nonempty) ||
        !Array.isArray(cap.verification)) {
      issue("invalid-capability", id, "Expected classified status, rationale, limits and verification");
      continue;
    }
    const limited = cap.status !== "supported";
    if (limited && (!cap.limits.length || !nonempty(cap.unavailableBehavior))) {
      issue("unjustified-unavailability", id,
        "Partial or unsupported capability needs limitations and explicit unavailable behavior");
    }
    if (behavioral && cap.status !== "unsupported") {
      const impl = cap.implementation;
      if (native ? !object(impl) || !nonempty(impl.path) || !nonempty(impl.export) ||
        (impl.source && !["browser", "upstream"].includes(impl.source)) :
        !nonempty(impl)) {
        issue("missing-implementation", id, "Supported behavior needs a real browser implementation");
      }
    }
    const fixtures = indexed(cap.verification, id, "fixture (id, case)", issue,
      fixture => nonempty(fixture?.id) ? JSON.stringify([fixture.id, fixture.case]) : null);
    for (const fixture of fixtures.values()) checkFixture(projectRoot, cap,
      fixture, !native, fixtureFailures, issue);
    const executed = [...fixtures.values()].filter(fixture => fixture.id.startsWith("gate-b:"));
    if (behavioral && !executed.length) {
      issue("missing-verification", id,
        "Runtime behavior must be covered by a registered Gate B fixture");
    }
    if (behavioral && limited && !executed.some(fixture =>
      fixture.kind === "degradation" ||
        /^(?:unavailable|degradation)$/.test(fixture.scope))) {
      issue("missing-degradation-verification", id,
        "Unavailable behavior needs a fixture scoped to degradation or unavailable");
    }
  }
  for (const id of caps.keys()) {
    if (!obligations.has(id)) issue("obsolete-capability", id,
      "Classification has no matching upstream obligation");
  }
  return caps;
}
function checkAssets(manifest, modules, issue) {
  const assets = indexed(manifest?.assets, "assets", "id", issue);
  for (const [id, mod] of modules) {
    if (!mod.asset) continue;
    const asset = assets.get(id);
    if (!asset) issue("unclassified-capability", id, "Published native asset lacks a classification");
    else if (asset.module !== id || asset.upstreamPath !== mod.asset ||
      asset.implementation?.source !== "upstream" ||
      asset.implementation?.path !== mod.asset || asset.status !== "supported" ||
      !nonempty(asset.rationale)) {
      issue("invalid-asset", id, "Asset contract must preserve the published upstream file");
    }
  }
  for (const id of assets.keys()) {
    if (!modules.get(id)?.asset) issue("obsolete-capability", id,
      "Asset classification has no matching upstream file");
  }
  return assets;
}

function validateBaseline(baseline, issue) {
  const release = baseline?.release;
  const upstream = baseline?.surface?.upstream;
  if (baseline?.schemaVersion !== 1 || !nonempty(release?.version) ||
      !commit(release?.commit) || !digest(release?.sha256) ||
      baseline.surface?.schemaVersion !== 1 || !nonempty(upstream?.package) ||
      upstream?.version !== release?.version || upstream?.commit !== release?.commit) {
    issue("invalid-baseline", "release", "Trusted baseline pin and surface provenance are required");
  }
  for (const key of Object.keys(manifestPaths)) {
    const manifest = baseline?.[key];
    if (manifest?.schemaVersion !== 1 || !upstreamMatches(manifest.upstream, upstream)) {
      issue("invalid-baseline", key, "Trusted manifest is missing or has different provenance");
    }
  }
}

function checkBaselineCoverage(prior, obligations, issue, matches = () => true) {
  for (const [id, expected] of obligations) {
    if (!prior.has(id) || !matches(prior.get(id), expected)) {
      issue("invalid-baseline", id,
        "Trusted baseline is missing a classification matching its upstream surface");
    }
  }
  for (const id of prior.keys()) {
    if (!obligations.has(id)) issue("invalid-baseline", id,
      "Trusted classification has no upstream obligation in its surface");
  }
}

function platformObligations({ platformApis, dependencies }) {
  return new Map([...platformApis, ...Array.from(dependencies)
    .filter(([id]) => addonDependency(id))]);
}

function enforceContract(prior, candidates, issue) {
  for (const [id, old] of prior) {
    if (!statuses.has(old.status)) {
      issue("invalid-baseline", id, "Trusted capability has invalid support status");
      continue;
    }
    const current = candidates.get(id);
    if (!current) {
      issue("capability-removal", id, `Previously ${old.status} capability was removed`);
      continue;
    }
    if (statuses.get(current.status) < statuses.get(old.status)) {
      issue("capability-downgrade", id, `${old.status} → ${current.status}`);
    }
    if (Array.isArray(old.verification) && old.verification.some(fixture =>
      !Array.isArray(current.verification) || !current.verification.some(next => equal(next, fixture)))) {
      issue("capability-verification-removed", id, "A previously approved fixture was removed or changed");
    }
    if (old.status !== "unsupported" && (old.status === current.status &&
      (!equal(old.limits, current.limits) ||
        old.unavailableBehavior !== current.unavailableBehavior))) {
      issue("capability-contract-changed", id,
        "Approved limits or unavailable behavior changed without a support improvement");
    }
  }
}

export async function checkTransforms(validators, context, issue) {
  const outcomes = await Promise.all(validators.map(async ([name, validate]) => {
    try {
      const result = await validate(context);
      if (!result || (Array.isArray(result) && !result.length) ||
          (object(result) && !Object.keys(result).length)) {
        throw new Error("Transform validator did not report any verified premises");
      }
      return { name, ok: true, result };
    } catch (error) {
      return { name, ok: false, error };
    }
  }));
  const results = outcomes.map(({ error, ...outcome }) => {
    if (!outcome.ok) issue("invalid-transform", outcome.name,
      error instanceof Error ? error.message : String(error));
    return outcome;
  });
  return results;
}

function trustedValidators() {
  return [
    ["cli", async ({ sourceRoot }) => (await import("../omp-cli/transforms.mjs"))
      .validateBrowserTransforms(sourceRoot)],
    ["native", async context => (await import("./native-transforms.mjs"))
      .validateNativeTransforms(context)],
    ["runtime", async context => (await import("./runtime-transforms.mjs"))
      .validateRuntimeTransforms(context)],
    ["runtime-win32", async () => (await import("./runtime-transforms.mjs"))
      .validateWin32Transforms()],
  ];
}

export function compareStructural({ projectRoot, baseline, surface, capabilities,
  platformCapabilities, issue }) {
  validateBaseline(baseline, issue);
  const diff = {};
  const surfaceRows = {};
  const baselineRows = {};
  for (const [key, index] of [["exports", "id"], ["modules", "module"],
    ["imports", "id"], ["dependencies", "id"], ["platformApis", "id"]]) {
    const normalize = key === "imports" ? importRows : rows => rows;
    const after = indexed(normalize(surface[key]), key, index, issue);
    const before = indexed(normalize(baseline?.surface?.[key]), `baseline.${key}`,
      index, issue);
    surfaceRows[key] = after;
    baselineRows[key] = before;
    diff[key] = diffRows(before, after, key === "exports" ? selectExport : undefined);
  }
  if (!baselineRows.exports.size || !baselineRows.modules.size ||
      !surfaceRows.exports.size || !surfaceRows.modules.size) {
    issue("invalid-schema", "surface", "Native export and module lists cannot be empty");
  }
  for (const key of ["dependencies", "platformApis"]) {
    for (const [id, { paths }] of baselineRows[key]) {
      if (!Array.isArray(paths) || !paths.length || !paths.every(nonempty)) {
        issue("invalid-baseline", id, "Missing trusted production source paths");
      }
    }
  }
  for (const { id } of diff.exports.removed) issue("native-export-removed", id,
    "Previously approved upstream export is missing");
  for (const { id } of diff.exports.changed) issue("native-signature-changed", id,
    "Upstream native interface changed; inspect the export diff");
  for (const { id } of diff.modules.removed) issue("native-module-removed", id,
    "Previously approved native module is missing");
  for (const { id } of diff.modules.changed) issue("native-module-changed", id,
    "Previously approved native module declaration or wrapper mapping changed");
  for (const { id } of diff.dependencies.added) {
    if (nativeDependency(id)) issue("native-dependency-added", id,
      "Newly discovered native dependency requires independent review");
  }
  // A new source path for a known platform facility may bypass an existing
  // transform or guard. Do not inherit approval from another call site.
  for (const [key, code] of [["dependencies", "native-dependency-use-added"],
    ["platformApis", "platform-api-use-added"]]) {
    for (const { id, before, after } of diff[key].changed) {
      if (key === "dependencies" && !nativeDependency(id)) continue;
      const previousPaths = Array.isArray(before.paths) ? before.paths : [];
      const added = after.paths.filter(path => !previousPaths.includes(path));
      if (added.length) issue(code, id, `New production source: ${added.join(", ")}`);
    }
  }
  const caps = checkManifest(projectRoot, capabilities, surface.upstream,
    surfaceRows.exports, "capabilities", issue);
  const platformCaps = checkManifest(projectRoot, platformCapabilities,
    surface.upstream, platformObligations(surfaceRows), "platformCapabilities", issue);
  const assets = checkAssets(capabilities, surfaceRows.modules, issue);
  const priorAssets = indexed(baseline?.capabilities?.assets,
    "baseline.assets", "id", issue);
  checkBaselineCoverage(priorAssets, new Map([...baselineRows.modules]
    .filter(([, mod]) => mod.asset)), issue, (asset, mod) =>
    asset.module === mod.module && asset.upstreamPath === mod.asset &&
    asset.status === "supported");
  enforceContract(priorAssets, assets, issue);
  diff.assets = diffRows(priorAssets, assets);
  for (const [key, candidate, obligations, matches] of [
    ["capabilities", caps, baselineRows.exports,
      (cap, binding) => equal(selectExport(cap), selectExport(binding))],
    ["platformCapabilities", platformCaps, platformObligations(baselineRows)],
  ]) {
    const prior = indexed(baseline?.[key]?.capabilities, `baseline.${key}`, "id", issue);
    checkBaselineCoverage(prior, obligations, issue, matches);
    enforceContract(prior, candidate, issue);
    diff[key] = diffRows(prior, candidate);
  }
  return { diff, caps };
}

function readManifestFile(projectRoot, key) {
  const read = path => JSON.parse(readFileSync(containedFile(projectRoot, path), "utf8"));
  const manifest = read(manifestPaths[key]);
  if (key !== "platformCapabilities") return manifest;
  const { parts, ...root } = manifest;
  if (!Array.isArray(parts) || !parts.length || new Set(parts).size !== parts.length ||
    !parts.every(part => typeof part === "string" && /^platform\/[a-z-]+\.json$/.test(part)) ||
    Object.hasOwn(root, "capabilities")) {
    throw new Error("Platform manifest must reference unique platform/*.json parts");
  }
  return { ...root, capabilities: parts.flatMap(part => {
    const rows = read(`compat/omp/${part}`);
    if (!Array.isArray(rows) || !rows.length) {
      throw new Error(`Platform classification part must be a nonempty array: ${part}`);
    }
    return rows;
  }) };
}

export function readCapabilityManifests(projectRoot) {
  const root = realpathSync(projectRoot);
  return Object.fromEntries(Object.keys(manifestPaths)
    .map(key => [key, readManifestFile(root, key)]));
}

export function checkPlatformEvidence({ projectRoot, checks }) {
  const { capabilities, platformCapabilities } = readCapabilityManifests(projectRoot);
  const issues = [];
  const issue = (code, id, message) => issues.push({ code, id, message });
  const executed = indexed(checks, "gate-b", "id", issue);
  const platform = new Set(platformCapabilities.capabilities);
  for (const capability of [...platform, ...capabilities.capabilities]) {
    const { id, verification } = capability;
    for (const fixture of verification) {
      if (!platform.has(capability) && !fixture.id.startsWith("gate-b:")) continue;
      const check = executed.get(fixture.id);
      const observed = check?.browser?.observed;
      const exact = nonempty(fixture.case);
      if ((platform.has(capability) &&
          (!exact || fixture.path !== "scripts/omp-compat/parity.mjs")) ||
          check?.status !== "pass" || observed == null ||
          (typeof observed === "object" && !Object.keys(observed).length) ||
          (exact && (!object(observed) || !Object.hasOwn(observed, fixture.case)))) {
        issue("unverified-capability-fixture", id,
          `Missing passing browser observation ${fixture.id}${fixture.case ? ` / ${fixture.case}` : ""}`);
      }
    }
  }
  return { ok: !issues.length, issues };
}

export function inventoryStructuralSurface(sourceRoot, sourceCommit) {
  const native = inventory(sourceRoot, { commit: sourceCommit });
  return { ...native, ...inventoryPlatform(sourceRoot, native.modules) };
}

export async function runStructuralGate({ sourceRoot, sourceCommit, projectRoot,
  runtimeRoot, baseline, capabilities, platformCapabilities }) {
  const issues = [];
  const issue = (code, id, message) => issues.push({ code, id, message });
  const report = { ok: false, issues, diff: {}, surface: null, transforms: [] };
  sourceRoot = realpathSync(sourceRoot);
  projectRoot = realpathSync(projectRoot);
  checkProtectedRecipes(projectRoot, issue);
  try {
    report.surface = inventoryStructuralSurface(sourceRoot, sourceCommit);
  } catch (error) {
    issue("invalid-upstream-surface", "upstream", error.message);
    return report;
  }
  const { surface } = report;
  const readManifest = (provided, key) => {
    if (provided !== undefined) return provided;
    try {
      return readManifestFile(projectRoot, key);
    } catch (error) {
      issue("invalid-manifest", key, error.message);
    }
  };
  const { diff, caps } = compareStructural({ projectRoot, baseline, surface, issue,
    capabilities: readManifest(capabilities, "capabilities"),
    platformCapabilities: readManifest(platformCapabilities, "platformCapabilities"),
  });
  report.diff = diff;
  try {
    const { nativeModuleMap, browserNativeOverrides, nativeLoaderState } =
      await import("../omp-cli/module-map.mjs");
    checkSubstitutions({ sourceRoot, projectRoot, surface, caps, issue,
      moduleMap: nativeModuleMap, browserOverrides: browserNativeOverrides,
      loaderState: nativeLoaderState });
  } catch (error) {
    issue("broken-substitution", "native-module-map", error.message);
  }
  report.transforms = await checkTransforms(trustedValidators(), {
    sourceRoot, projectRoot, runtimeRoot, version: surface.upstream.version,
  }, issue);
  report.ok = !issues.length;
  return report;
}

export function readTrustedBaseline(path, sha256) {
  if (!digest(sha256)) throw new Error("An independently trusted baseline SHA-256 is required");
  const bytes = readFileSync(path);
  if (createHash("sha256").update(bytes).digest("hex") !== sha256) {
    throw new Error("Trusted baseline SHA-256 does not match input bytes");
  }
  return JSON.parse(bytes);
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const argumentsMap = new Map();
  const args = process.argv.slice(2);
  const keys = new Set(["--source", "--project", "--baseline", "--baseline-sha256",
    "--commit", "--runtime"]);
  for (let i = 0; i < args.length; i += 2) {
    if (!keys.has(args[i]) || argumentsMap.has(args[i]) || !args[i + 1] ||
        args[i + 1].startsWith("--")) throw new Error(`Invalid Gate A option ${args[i]}`);
    argumentsMap.set(args[i], args[i + 1]);
  }
  for (const key of keys) {
    if (!argumentsMap.has(key)) throw new Error(`Missing Gate A option ${key}`);
  }
  const result = await runStructuralGate({
    sourceRoot: argumentsMap.get("--source"),
    sourceCommit: argumentsMap.get("--commit"),
    projectRoot: argumentsMap.get("--project"),
    runtimeRoot: argumentsMap.get("--runtime"),
    baseline: readTrustedBaseline(argumentsMap.get("--baseline"),
      argumentsMap.get("--baseline-sha256")),
  });
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  if (!result.ok) process.exitCode = 1;
}
