import { createHash } from 'node:crypto';
import { execFile as execFileCallback } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const execFile = promisify(execFileCallback);
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== '--upstream') {
  throw Error('Usage: node scripts/omp-compat/compare-inventory.mjs --upstream <verified-omp-source>');
}
const baselineBytes = await readFile(resolve(root, 'compat/omp/baseline/implementation.json'));
const baseline = JSON.parse(baselineBytes);
const pin = JSON.parse(await readFile(resolve(root, 'scripts/omp-compat/upstream.json'), 'utf8'));
if (pin.version !== baseline.upstream.version || pin.commit !== baseline.upstream.commit ||
    pin.sha256 !== baseline.upstream.archiveSha256) {
  throw Error('Current pin differs from the historical baseline; this comparison is only for the baseline pin.');
}
// Reuse the original inventory's exact scope and line-counting implementation.
const { stdout } = await execFile(process.execPath, [resolve(root, 'scripts/omp-compat/inventory.mjs'),
  '--upstream', resolve(args[1])], { cwd: root, maxBuffer: 16 * 1024 * 1024 });
const current = JSON.parse(stdout);
const productionGroups = Object.keys(baseline.byResponsibility).filter(name => name !== 'automated_fixtures');
function entries(report, groups) {
  const out = new Map();
  for (const name of groups) {
    for (const item of report.byResponsibility[name].entries) {
      const existing = out.get(item.path);
      if (existing && existing.nonblankLines !== item.nonblankLines) throw Error(`Inconsistent duplicate: ${item.path}`);
      out.set(item.path, item);
    }
  }
  return out;
}
function compare(before, after) {
  const paths = [...new Set([...before.keys(), ...after.keys()])].sort();
  const added = [], removed = [], modified = [];
  let oldLines = 0, newLines = 0, growth = 0, reduction = 0;
  for (const path of paths) {
    const a = before.get(path), b = after.get(path);
    oldLines += a?.nonblankLines ?? 0;
    newLines += b?.nonblankLines ?? 0;
    if (!a) added.push({ path, nonblankLines: b.nonblankLines });
    else if (!b) removed.push({ path, nonblankLines: a.nonblankLines });
    else if (a.sha256 !== b.sha256) {
      const delta = b.nonblankLines - a.nonblankLines;
      if (delta > 0) growth += delta;
      if (delta < 0) reduction += delta;
      modified.push({ path, before: a.nonblankLines, after: b.nonblankLines, delta });
    }
  }
  return { before: oldLines, after: newLines, net: newLines - oldLines,
    newFiles: { count: added.length, nonblankLines: added.reduce((n, item) => n + item.nonblankLines, 0), entries: added },
    removedFiles: { count: removed.length, nonblankLines: removed.reduce((n, item) => n + item.nonblankLines, 0), entries: removed },
    existingFiles: { changedCount: modified.length, netGrowthInGrowingFiles: growth, netReductionInShrinkingFiles: reduction } };
}
function summary(result) {
  const { entries: _added, ...newFiles } = result.newFiles;
  const { entries: _removed, ...removedFiles } = result.removedFiles;
  return { ...result, newFiles, removedFiles };
}
const previousProduction = entries(baseline, productionGroups);
const currentProduction = entries(current, productionGroups);
const previousFixtures = entries(baseline, ['automated_fixtures']);
const currentFixtures = entries(current, ['automated_fixtures']);
const guardrails = report => new Map(report.scopeWatch.entries
  .filter(item => item.path.startsWith('scripts/omp-compat/')).map(item => [item.path, item]));
const previousWatch = new Set(baseline.scopeWatch.entries.map(item => item.path));
const classified = new Set([...currentProduction.keys(), ...currentFixtures.keys(), ...guardrails(current).keys()]);
const additionalFixtures = current.scopeWatch.entries.filter(item => !previousWatch.has(item.path) &&
  !classified.has(item.path) && /(?:^|\/)(?:test[^/]*|[^/]*\.test\.[^/]+|[^/]*fixture[^/]*|[^/]*probe[^/]*)$/.test(item.path));
const additionalFixturePaths = new Set(additionalFixtures.map(item => item.path));
const unclassifiedNewSource = current.scopeWatch.entries
  .filter(item => !previousWatch.has(item.path) && !classified.has(item.path) && !additionalFixturePaths.has(item.path))
  .map(({ path, nonblankLines }) => ({ path, nonblankLines }));
const categories = Object.fromEntries(productionGroups.map(name => {
  const oldLines = baseline.byResponsibility[name].nonblankLines;
  const newLines = current.byResponsibility[name].nonblankLines;
  return [name, { before: oldLines, after: newLines, net: newLines - oldLines }];
}));
const report = {
  schemaVersion: 1,
  upstream: { version: pin.version, commit: pin.commit, sha256: pin.sha256 },
  baselineSha256: createHash('sha256').update(baselineBytes).digest('hex'),
  method: {
    command: 'node scripts/omp-compat/compare-inventory.mjs --upstream <verified-omp-19.4.11-source>',
    lines: 'Nonblank physical lines include comments, not a syntax-aware code metric; generated output, dependencies and declarations are excluded by the original inventory.',
    production: 'Original seven production responsibility scopes, deduplicated by path; new files under those scopes are included automatically. Shared app/server code outside those scopes is excluded.',
    guardrails: 'All source files under scripts/omp-compat, including their tests and the inventory scripts, are measured separately; compatibility JSON manifests and immutable baseline data are not code LOC.',
    interpretation: 'Changed-file growth and reductions are net file-size differences, not added/deleted diff lines or proof of simplification. Moved or split code counts as growth in new files and shrinkage in existing files. Fixes, capability additions and guardrails increase scope as well as transformations.',
    pin: 'The source directory must be from the verified pinned archive; as in the original inventory, only its declared version is checked here.',
    additionalFixtures: 'New fixture-named watched files outside the original selected-fixture scope and guardrails are counted separately, using the original fixture filename rule.',
    watch: 'New watched source outside original production, fixtures and guardrail scopes is reported for manual classification, not silently treated as production.',
  },
  production: { ...compare(previousProduction, currentProduction), byResponsibility: categories },
  originalFixtureScope: summary(compare(previousFixtures, currentFixtures)),
  guardrailSource: summary(compare(guardrails(baseline), guardrails(current))),
  additionalFixtureSource: { files: additionalFixtures.length,
    nonblankLines: additionalFixtures.reduce((n, item) => n + item.nonblankLines, 0),
    entries: additionalFixtures.map(({ path, nonblankLines }) => ({ path, nonblankLines })) },
  unclassifiedNewSource,
};
process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
