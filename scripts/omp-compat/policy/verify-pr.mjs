import {randomUUID} from 'node:crypto';
import {lstat, mkdir, mkdtemp, open, readFile, realpath, rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {isAbsolute, join, relative, sep} from 'node:path';
import {fileURLToPath} from 'node:url';
import {stageBuildInputs} from './assets.mjs';
import {readAuthorization} from './authorization.mjs';
import {readApprovedBaseline} from './baseline.mjs';
import {git, installSandboxedBun, observeCandidate, prepareCandidate,
  requireRegularTree, run, stageBrowserFixture, stageCandidate,
  trackedFiles} from './candidate.mjs';
import {acceptedStructuralReport} from './gate-a.mjs';

const policy = fileURLToPath(new URL('./', import.meta.url));
const compat = fileURLToPath(new URL('../', import.meta.url));
const trustedProject = fileURLToPath(new URL('../../../', import.meta.url));
const node = process.execPath;

async function verifiedArtifact(root, path, directory = false) {
  if (typeof path !== 'string' || !isAbsolute(path)) {
    throw new Error('No verified release artifact path');
  }
  const rel = relative(root, await realpath(path));
  const info = await lstat(path);
  if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel) ||
      !(directory ? info.isDirectory() : info.isFile())) {
    throw new Error(`Unsafe verified release artifact: ${path}`);
  }
  return path;
}

async function verify(project, work) {
  const {path, sha256, release} = await readApprovedBaseline(policy);
  const tree = git(project, 'rev-parse', 'HEAD^{tree}').trim();
  const source = trackedFiles(project);
  if (git(project, 'status', '--porcelain', '--untracked-files=no').trim()) {
    throw new Error('Candidate tracked files must match its checked-out commit');
  }
  const authorization = await readAuthorization(policy, {
    tree, baseline: sha256, now: Date.now(),
  });
  console.log(`Approved OMP ${release.version} baseline ${sha256}; tree ${tree}`);

  const reportPath = join(work, 'static-report.json');
  let exit = 0;
  try {
    await run(node, [join(compat, 'upgrade.mjs'), '--check-pin',
      '--project-root', project, '--baseline', path, '--baseline-sha256', sha256,
      '--static-only', '--workdir', work, '--report', reportPath], {
      cwd: trustedProject,
    });
  } catch (error) {
    if (error.exitCode !== 1) throw error;
    exit = error.exitCode;
  }
  const report = JSON.parse(await readFile(reportPath, 'utf8'));
  const issues = report.phases?.A?.evidence?.issues;
  if (issues?.length) console.log(JSON.stringify(issues, null, 2));
  if (report.baseline?.sha256 !== sha256 ||
      !acceptedStructuralReport(report, exit, authorization)) {
    throw new Error('Gate A did not pass with the protected policy');
  }
  if (authorization) console.log(`Gate A: approved exception for tree ${tree}`);
  const archive = await verifiedArtifact(work, report.artifacts?.archive);
  const pin = await verifiedArtifact(work, report.artifacts?.pin);
  const runtimeSource = await verifiedArtifact(work, report.artifacts?.runtimeSource, true);
  const upstream = JSON.parse(await readFile(pin, 'utf8'));
  const {version} = upstream;
  if (typeof version !== 'string') throw new Error('Invalid verified pin');

  const stage = join(work, 'candidate');
  const build = join(work, 'build');
  const name = `omp-policy-${randomUUID()}`;
  const image = `${name}:build`;
  await Promise.all([mkdir(stage), mkdir(build)]);
  await stageCandidate(project, stage, source);
  await stageBuildInputs(stage, policy);
  await prepareCandidate({archive, build, image, policy, stage, runtimeSource});
  const tools = {archive, image, work, project, trusted: trustedProject};
  const bin = await installSandboxedBun(tools);
  const publicDir = join(stage, 'public');
  if (!(await lstat(publicDir)).isDirectory()) {
    throw new Error('Candidate build replaced the public directory');
  }
  const runtime = join(publicDir, 'runbun');
  await requireRegularTree(runtime);
  const parityPath = join(work, 'parity-report.json');
  const output = await open(parityPath, 'wx', 0o600);
  let parity;
  try {
    await run(node, [join(compat, 'parity.mjs'), runtime, version,
      '--pin', pin, '--json'], {
      cwd: project, env: {...process.env, PATH: `${bin}:${process.env.PATH}`,
        OMP_CLI_SOURCE_ARCHIVE: archive},
      stdio: ['ignore', output.fd, 'inherit'],
    });
  } finally {
    await output.close();
    parity = await readFile(parityPath, 'utf8');
    console.log(parity);
  }
  const evidence = JSON.parse(parity);
  if (evidence.schemaVersion !== 1 || evidence.ok !== true) {
    throw new Error('Gate B did not produce successful parity evidence');
  }
  const {checkPlatformEvidence} = await import('../structural.mjs');
  const observed = await checkPlatformEvidence({projectRoot: project,
    checks: evidence.checks});
  if (!observed.ok) {
    throw new Error(`Missing Gate B evidence: ${JSON.stringify(observed.issues)}`);
  }
  const fixture = await stageBrowserFixture(tools);
  const browserReport = join(work, 'browser-report.json');
  await observeCandidate({image, stage, name}, async url => {
    await run(node, [join(compat, 'browser.mjs'), '--url', url, '--fixture', fixture,
      '--version', version, '--report', browserReport], {cwd: trustedProject});
    const browserJson = await readFile(browserReport, 'utf8');
    console.log(browserJson);
    const browserEvidence = JSON.parse(browserJson);
    if (browserEvidence.schemaVersion !== 1 || browserEvidence.ok !== true ||
        browserEvidence.upstreamVersion !== version) {
      throw new Error('Gate C did not produce successful browser evidence');
    }
    const {runRequiredModelSmoke} = await import('./model-smoke.mjs');
    await runRequiredModelSmoke({work, url, trusted: trustedProject, provenance: {
      tree, upstream, baselineSha256: sha256,
      policyCommit: git(trustedProject, 'rev-parse', 'HEAD').trim(),
    }});
  });
  console.log('Independent A/B/C and required real-model CPU-read smoke passed.');
}

const [candidate, ...extra] = process.argv.slice(2);
if (!candidate || extra.length) {
  throw new Error('Usage: node scripts/omp-compat/policy/verify-pr.mjs CANDIDATE');
}
const project = await realpath(candidate);
if (project + sep === trustedProject) {
  throw new Error('Candidate must be a separate checkout');
}
const work = await mkdtemp(join(tmpdir(), 'omp-policy-'));
try {
  await verify(project, work);
} finally {
  await rm(work, {recursive: true, force: true});
}
