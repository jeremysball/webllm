import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, createWriteStream, writeSync } from 'node:fs';
import { cp, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { pipeline } from 'node:stream/promises';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual, parseArgs } from 'node:util';

const repo = fileURLToPath(new URL('../../', import.meta.url));
const pinFile = 'scripts/omp-compat/upstream.json';
const manifests = {
  capabilities: 'compat/omp/capabilities.json',
  platformCapabilities: 'compat/omp/platform-capabilities.json',
};
const projectPackage = '@oh-my-pi/pi-coding-agent';
const github = 'https://api.github.com/repos/can1357/oh-my-pi';
const registry = 'https://registry.npmjs.org';
const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/;
const commitHash = /^[0-9a-f]{40}$/;
const sha256 = /^[0-9a-f]{64}$/;
const sri = /^sha512-[A-Za-z0-9+/]{86}==$/;
const phases = ['baseline', 'release', 'A', 'prepare', 'B', 'application', 'C'];
const usage = 'npm run upgrade:browser-omp -- <version> --baseline <json> --baseline-sha256 <sha256>';
const options = {
  baseline: { type: 'string' }, 'baseline-sha256': { type: 'string' },
  'workdir': { type: 'string' }, 'report': { type: 'string' },
  'project-root': { type: 'string' }, 'check-pin': { type: 'boolean' },
  'static-only': { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
};

function check(condition, message) {
  if (!condition) throw new Error(message);
}

function within(directory, path) {
  const rel = relative(directory, path);
  return !isAbsolute(rel) && rel !== '..' && !rel.startsWith(`..${sep}`);
}

async function regularFile(root, path) {
  const file = join(root, path);
  check((await lstat(file)).isFile() && within(root, await realpath(file)),
    `${path} must be a regular file under ${root}`);
  return file;
}

const readJSON = async path => JSON.parse(await readFile(path, 'utf8'));
const writeJSON = (path, data) => writeFile(path, `${JSON.stringify(data, null, 2)}\n`);
const hashBytes = bytes => createHash('sha256').update(bytes).digest('hex');

function validRelease(release) {
  return typeof release?.version === 'string' && stableVersion.test(release.version)
    && typeof release.commit === 'string' && commitHash.test(release.commit)
    && typeof release.sha256 === 'string' && sha256.test(release.sha256);
}

async function endpoint(url, timeout = 20_000) {
  const response = await fetch(url, {
    redirect: 'error', signal: AbortSignal.timeout(timeout),
    headers: { 'User-Agent': 'webllm-browser-omp-upgrade' },
  }).catch(error => { throw new Error(`${url}: ${error.cause?.message ?? error.message}`); });
  check(response.ok, `${url}: HTTP ${response.status}`);
  return response;
}

const fetchJSON = async url => (await endpoint(url)).json();

async function tagCommit(tag) {
  const { ref, object } = await fetchJSON(`${github}/git/ref/tags/${tag}`);
  check(ref === `refs/tags/${tag}`, `GitHub returned an unexpected ref for ${tag}: ${ref}`);
  let target = object;
  const seen = new Set();
  while (target?.type === 'tag') {
    check(typeof target.sha === 'string' && commitHash.test(target.sha)
      && seen.size < 8 && !seen.has(target.sha), `Invalid annotated tag chain for ${tag}`);
    seen.add(target.sha);
    const annotation = await fetchJSON(`${github}/git/tags/${target.sha}`);
    check(annotation.sha === target.sha, `GitHub tag object mismatch for ${tag}`);
    target = annotation.object;
  }
  check(target?.type === 'commit' && typeof target.sha === 'string' && commitHash.test(target.sha),
    `${tag} must resolve to a Git commit`);
  return target.sha;
}

async function nativePackage(name, version) {
  const qualified = `@oh-my-pi/${name}`;
  const url = `${registry}/@oh-my-pi%2f${name}/${version}`;
  const metadata = await fetchJSON(url);
  const integrity = metadata.dist?.integrity;
  check(metadata.name === qualified && metadata.version === version
    && metadata.dist?.tarball === `${registry}/${qualified}/-/${name}-${version}.tgz`
    && typeof integrity === 'string' && sri.test(integrity),
  `Invalid exact-version npm distribution metadata for ${qualified}@${version}`);
  return metadata;
}

async function command(program, args, { cwd, env = process.env, stdout, log }) {
  const err = await open(log, 'w');
  let out;
  try {
    if (stdout) out = await open(stdout, 'w');
    return await new Promise((resolveExit, reject) => {
      const child = spawn(program, args, {
        cwd, env, stdio: ['ignore', out?.fd ?? err.fd, err.fd],
      });
      child.once('error', reject);
      child.once('close', (code, signal) => resolveExit({ code, signal }));
    });
  } finally {
    await err.close();
    await out?.close();
  }
}

function requireSuccess(exit, step, log) {
  check(exit.code === 0, `${step} exited ${exit.code ?? exit.signal}; see ${log}`);
}

function pinChanges(previous, next) {
  return ['version', 'commit', 'sha256', 'native.wrapper', 'native.linuxX64'].filter(field => {
    const [section, key] = field.split('.');
    return key ? previous[section]?.[key] !== next[section]?.[key] : previous[field] !== next[field];
  });
}

async function resolveRelease(version, baselineRelease, checkoutPin, checkPin, directory, report) {
  const tag = `v${version}`;
  const release = await fetchJSON(`${github}/releases/tags/${tag}`);
  check(release.tag_name === tag && Number.isSafeInteger(release.id)
    && release.html_url === `https://github.com/can1357/oh-my-pi/releases/tag/${tag}`
    && release.draft === false && release.prerelease === false && release.published_at,
  `Expected a published stable OMP GitHub release for ${tag}`);
  const commit = await tagCommit(tag);
  const exactPins = [baselineRelease, checkoutPin].filter(pin => pin.version === version);
  for (const pin of exactPins) {
    check(commit === pin.commit, `${tag} moved: expected ${pin.commit}, GitHub resolved ${commit}`);
  }

  const sourceURL = `https://codeload.github.com/can1357/oh-my-pi/tar.gz/${commit}`;
  const [wrapper, linuxX64] = await Promise.all([
    nativePackage('pi-natives', version), nativePackage('pi-natives-linux-x64', version),
  ]);
  check(wrapper.optionalDependencies?.['@oh-my-pi/pi-natives-linux-x64'] === version,
    `Native wrapper ${version} does not depend on the exact matching Linux x64 binary`);
  const archive = join(directory, 'upstream.tar.gz');
  const response = await endpoint(sourceURL, 120_000);
  const hash = createHash('sha256');
  await pipeline(response.body, async function* (chunks) {
    for await (const chunk of chunks) {
      hash.update(chunk);
      yield chunk;
    }
  }, createWriteStream(archive, { flags: 'wx', mode: 0o600 }));
  const pin = { version, commit, sha256: hash.digest('hex'), native: {
    wrapper: wrapper.dist.integrity, linuxX64: linuxX64.dist.integrity,
  } };
  for (const prior of exactPins) {
    const changes = pinChanges(prior, pin).filter(key => !key.startsWith('native.') || prior.native);
    check(changes.length === 0, `${tag} differs from an existing same-version pin: ${changes.join(', ')}`);
  }
  if (checkPin) {
    check(isDeepStrictEqual(checkoutPin, pin),
      `Checkout pin does not match the exact release: ${pinChanges(checkoutPin, pin).join(', ') || 'unexpected fields'}`);
  }
  const archiveRoot = `oh-my-pi-${commit}`;
  const sourceRoot = join(directory, archiveRoot);
  const tarLog = join(directory, 'extract.log');
  const exit = await command('tar', ['--extract', '--gzip', '--no-same-owner', '--no-same-permissions',
    '--file', archive, '--', archiveRoot], { cwd: directory, log: tarLog });
  requireSuccess(exit, 'GitHub source extraction', tarLog);
  const cargo = await readFile(await regularFile(sourceRoot, 'Cargo.toml'), 'utf8');
  const workspace = /^\[workspace\.package\][ \t]*\r?\n([\s\S]*?)(?=^\[|(?![\s\S]))/m.exec(cargo)?.[1];
  const cargoVersion = /^version[ \t]*=[ \t]*"([^"\n]+)"/m.exec(workspace ?? '')?.[1];
  const npm = await readJSON(await regularFile(sourceRoot, 'packages/coding-agent/package.json'));
  check(npm.name === projectPackage && npm.version === version && cargoVersion === version,
    `Source version mismatch: release=${version}, CLI=${npm.name}@${npm.version}, workspace=${cargoVersion}`);
  check(await tagCommit(tag) === commit, `GitHub tag ${tag} changed during verification; retry resolution`);

  const pinPath = join(directory, 'candidate-pin.json');
  await writeJSON(pinPath, pin);
  Object.assign(report.artifacts, { archive, pin: pinPath });
  report.release = { ...pin, tag, githubRelease: release.html_url, githubReleaseId: release.id,
    sourceURL, sourceVerification: 'GitHub tag, commit-addressed archive and source versions',
    matchesExistingDigest: exactPins.length !== 0 };
  report.effort.pinFieldsChanged = pinChanges(checkoutPin, pin);
  return { pin, sourceRoot };
}

async function stageProject(project, directory, pin) {
  const stage = join(directory, 'project');
  await mkdir(stage);
  const excluded = new Set(['public/runbun', 'public/assets', 'public/index.bundled.html',
    'public/sw.bundled.js', 'vendor/omp-runtime']);
  const copy = { recursive: true, mode: constants.COPYFILE_FICLONE, verbatimSymlinks: true,
    async filter(src) {
      const path = relative(project, src);
      if (excluded.has(path) || path.split(sep).some(part => ['node_modules', 'target', '.git'].includes(part))) return false;
      check(!(await lstat(src)).isSymbolicLink(), `Cannot stage symbolic link ${path}`);
      return true;
    },
  };
  for (const path of ['package.json', 'package-lock.json', 'build.mjs', 'server.mjs', 'search.mjs',
    'shell-files.mjs', 'tsconfig.json', 'eslint.config.js', 'compat', 'scripts', 'public', 'test', 'vendor']) {
    await cp(join(project, path), join(stage, path), copy);
  }
  await writeJSON(join(stage, pinFile), pin);
  return stage;
}

async function appInputs(project, stage) {
  const model = 'onnx-export/k2-horizon-0.9b-fp16';
  for (const name of ['model.onnx', 'tokenizer.json', 'tokenizer_config.json']) {
    const path = join(model, name);
    await cp(await regularFile(project, path), join(stage, path), { mode: constants.COPYFILE_FICLONE });
  }
  // The app build and server read the existing weight sizes/bytes; do not duplicate
  // multi-gigabyte weights into temporary memory before opening Chromium.
  for (const name of await readdir(join(project, model))) {
    if (!/^model\.[a-z0-9_.]+\.weight$/.test(name)) continue;
    const path = join(model, name);
    await symlink(await regularFile(project, path), join(stage, path));
  }
  // The service worker imports this layout even without packed model weights.
  const int4Layout = 'onnx-export/k2-horizon-0.9b-int4/layout.json';
  await cp(await regularFile(project, int4Layout), join(stage, int4Layout));
  // The build projects this capability descriptor without packing the legacy Linux runtime.
  const descriptor = 'vendor/omp-runtime/release.json';
  try { await cp(join(project, descriptor), join(stage, descriptor)); }
  catch (error) { if (error.code !== 'ENOENT') throw error; }
}

function phaseLog(directory, step) {
  return join(directory, `${step}.log`);
}

async function scriptGate(program, args, cwd, log, reportPath, gate, env, stdout) {
  const exit = await command(program, args, { cwd, env, log, stdout });
  let evidence;
  try { evidence = await readJSON(reportPath); }
  catch (error) { gate.evidenceError = error.message; }
  if (evidence) gate.evidence = evidence;
  gate.exit = exit;
  requireSuccess(exit, `Gate ${gate.id}`, log);
  check(evidence?.schemaVersion === 1 && evidence.ok === true,
    `Gate ${gate.id} produced no passing schema v1 report; see ${reportPath}`);
}

async function runModelSmoke(candidate, directory, env, row) {
  const { startBrowserServer } = await import('./browser-server.mjs');
  const probeEnv = { ...env, WEBLLM_BROWSER_OMP_PROFILE: row.profile };
  if (probeEnv.WEBLLM_BROWSER_OMP_GGUF) {
    const gguf = await realpath(probeEnv.WEBLLM_BROWSER_OMP_GGUF);
    check((await lstat(gguf)).isFile(), 'WEBLLM_BROWSER_OMP_GGUF must be a regular file');
    probeEnv.WEBLLM_BROWSER_OMP_GGUF = gguf;
  }
  row.log = phaseLog(directory, 'model-smoke');
  row.serverLog = phaseLog(directory, 'model-server');
  row.report = join(directory, 'model-smoke.json');
  const serverLog = await open(row.serverLog, 'wx');
  let server;
  try {
    server = await startBrowserServer({ root: candidate, env,
      diagnostics: chunk => writeSync(serverLog.fd, chunk) });
    probeEnv.WEBLLM_BROWSER_OMP_URL = server.url.href;
    row.exit = await command(process.execPath, [join(candidate, 'scripts/probe-browser-omp.mjs')],
      { cwd: candidate, env: probeEnv, log: row.log, stdout: row.report });
    requireSuccess(row.exit, 'Real model CPU-read smoke', row.log);
    const evidence = await readJSON(row.report);
    row.evidence = evidence;
    check(evidence?.profile === row.profile && evidence.backend === 'cpu'
      && typeof evidence.exactToolResult === 'string' && evidence.exactToolResult.length
      && Array.isArray(evidence.inference) && evidence.inference.some(turn => turn.toolDelta),
    `Real model CPU-read smoke did not report a real tool call and result; see ${row.report}`);
    check(evidence.modelIntegrity?.sha256 === '78bff592aeba235c767c93a0bda5870d5a4a8dca21c2a2d502930dd3078c79f2'
      && evidence.modelIntegrity.bytes === 666184064
      && evidence.modelIntegrity.source === (probeEnv.WEBLLM_BROWSER_OMP_GGUF ? 'local' : 'download'),
    `Real model smoke did not verify the pinned K2 GGUF; see ${row.report}`);
    check(evidence.network?.trustedProxy === true && evidence.network.deniedExternal === true
      && evidence.network.deniedOtherLoopback === true && evidence.network.originBefore === 404
      && evidence.network.originCutoff === 503 && evidence.network.originAfter === null,
    `Real model smoke did not prove enforced origin denial; see ${row.report}`);
  } finally {
    try { await server?.stop(); }
    finally { await serverLog.close(); }
  }
}

async function execute(args, directory, project, report) {
  async function phase(id, task) {
    const row = id === 'modelSmoke' ? report.modelSmoke : report.phases[id];
    try {
      const result = await task(row);
      row.status = 'pass';
      return result;
    } catch (error) {
      row.status = 'fail';
      row.error = error.message;
      return undefined;
    }
  }
  const baseline = await phase('baseline', async () => {
    const bytes = await readFile(resolve(args.values.baseline));
    const digest = hashBytes(bytes);
    check(digest === args.values['baseline-sha256'], `Approved baseline SHA-256 mismatch: got ${digest}`);
    const data = JSON.parse(bytes);
    check(data?.schemaVersion === 1 && validRelease(data.release) && data.capabilities
      && data.platformCapabilities && data.surface?.schemaVersion === 1
      && data.surface.upstream?.package === '@oh-my-pi/pi-natives'
      && data.surface.upstream.version === data.release.version
      && data.surface.upstream.commit === data.release.commit,
    'Approved baseline must contain schemaVersion 1, a matching native surface and both capability manifests');
    report.baseline = { release: data.release, sha256: digest };
    return data;
  });
  if (!baseline) return;
  const release = await phase('release', async () => {
    const checkoutPin = await readJSON(await regularFile(project, pinFile));
    check(validRelease(checkoutPin), `Invalid checkout pin: ${pinFile}`);
    const version = args.positionals[0] ?? checkoutPin.version;
    report.version = version;
    check(!args.values['check-pin'] || checkoutPin.version === version,
      `Checkout pins ${checkoutPin.version}, not requested ${version}`);
    return resolveRelease(version, baseline.release, checkoutPin, args.values['check-pin'], directory, report);
  });
  if (!release) return;
  const { pin, sourceRoot } = release;
  const staticOnly = args.values['static-only'];
  let candidate = project;
  const runtimeRoot = join(directory, 'runbun-source');
  await phase('A', async row => {
    if (!args.values['check-pin'] || !staticOnly) {
      candidate = await stageProject(project, directory, pin);
      report.artifacts.project = candidate;
    }
    // Updating identity is mechanical; never rewrite classifications. Policy
    // mode sends the checkout's committed manifests to Gate A verbatim.
    if (!args.values['check-pin']) {
      for (const file of Object.values(manifests)) {
        const target = await regularFile(candidate, file);
        const manifest = await readJSON(target);
        const { upstream } = manifest;
        if (upstream?.package !== baseline.surface.upstream.package
          || (upstream.version === pin.version && upstream.commit === pin.commit)) continue;
        await writeJSON(target, { ...manifest,
          upstream: { ...upstream, version: pin.version, commit: pin.commit } });
        report.artifacts.manifests ??= {};
        report.artifacts.manifests[file] = target;
        report.effort.capabilityIdentityFilesUpdated += 1;
      }
    }
    const [{ materializeRunBunSource }, { runStructuralGate }] = await Promise.all([
      import('../runbun/source.mjs'), import('./structural.mjs'),
    ]);
    materializeRunBunSource(runtimeRoot);
    report.artifacts.runtimeSource = runtimeRoot;
    const outcome = await runStructuralGate({ sourceRoot, sourceCommit: pin.commit,
      runtimeRoot, projectRoot: candidate, baseline });
    row.evidence = outcome;
    report.effort.structuralIssues = outcome.issues.length;
    for (const { code } of outcome.issues) {
      report.effort.structuralIssuesByCode[code] = (report.effort.structuralIssuesByCode[code] ?? 0) + 1;
    }
    report.effort.structuralDiff = Object.fromEntries(Object.entries(outcome.diff).map(([group, actions]) =>
      [group, Object.fromEntries(Object.entries(actions).map(([action, entries]) => [action, entries.length]))]));
    check(outcome.ok === true && outcome.issues.length === 0,
      `Gate A reported ${outcome.issues.length} structural issue(s)`);
  });
  if (report.phases.A.status !== 'pass' || staticOnly) return;

  // Chromium's ProcessSingleton UNIX socket must fit under its temporary
  // directory, even when the caller selects a deeply nested artifact path.
  const scratch = await mkdtemp(join(tmpdir(), 'omp-'));
  try {
    await verifyBuild({ project, candidate, directory, pin, runtimeRoot, report, phase, scratch });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

async function verifyBuild({ project, candidate, directory, pin, runtimeRoot, report, phase, scratch }) {
  const env = { ...process.env, TMPDIR: scratch,
    BROWSER_OMP_WORKDIR: process.env.BROWSER_OMP_WORKDIR ?? directory,
    OMP_CLI_SOURCE_ARCHIVE: report.artifacts.archive, RUNBUN_SOURCE_DIR: runtimeRoot };
  delete env.WEBLLM_ENABLE_PREPACKED;
  await phase('prepare', async row => {
    const cwd = candidate;
    row.installLog = phaseLog(directory, 'dependencies');
    requireSuccess(await command('npm', ['ci', '--ignore-scripts'], { cwd, env, log: row.installLog }),
      'Installing locked app dependencies', row.installLog);
    row.log = phaseLog(directory, 'prepare');
    requireSuccess(await command(process.execPath, ['scripts/prepare-browser-omp.mjs'], { cwd, env, log: row.log }),
      'prepare:browser-omp', row.log);
  });
  if (report.phases.prepare.status !== 'pass') return;
  report.artifacts.runtime = join(candidate, 'public/runbun');
  await phase('B', async row => {
    row.log = phaseLog(directory, 'parity');
    row.report = join(directory, 'gate-b.json');
    await scriptGate(process.execPath, [join(candidate, 'scripts/omp-compat/parity.mjs'),
      report.artifacts.runtime, pin.version, '--json', '--pin', report.artifacts.pin],
    candidate, row.log, row.report, row, env, row.report);
    const { checkPlatformEvidence } = await import('./structural.mjs');
    row.fixtureEvidence = checkPlatformEvidence({ projectRoot: candidate, checks: row.evidence.checks });
    check(row.fixtureEvidence.ok === true,
      `Gate B lacks passing evidence for ${row.fixtureEvidence.issues.length} capability fixture reference(s)`);
  });
  await phase('application', async row => {
    await appInputs(project, candidate);
    row.log = phaseLog(directory, 'application');
    requireSuccess(await command('npm', ['run', 'build'], { cwd: candidate, env, log: row.log }),
      'Browser application build', row.log);
  });
  if (report.phases.application.status !== 'pass') return;
  await phase('C', async row => {
    row.log = phaseLog(directory, 'browser');
    row.report = join(directory, 'gate-c.json');
    await scriptGate(process.execPath, [join(candidate, 'scripts/omp-compat/browser.mjs'),
      '--project-root', candidate, '--version', pin.version, '--report', row.report],
    candidate, row.log, row.report, row, env);
  });
  if (phases.every(id => report.phases[id].status === 'pass')) {
    await phase('modelSmoke', row => runModelSmoke(candidate, directory, env, row));
  }
}

function print(fields) {
  for (const [key, value] of Object.entries(fields)) console.log(`${key}: ${JSON.stringify(value)}`);
}

async function main() {
  if (process.argv.includes('--help') || process.argv.includes('-h')) {
    print({ description: 'Verify an upstream OMP release without touching the approved checkout.',
      usage, options: '--check-pin --project-root <checkout> --static-only --workdir <parent> --report <new.json>',
      model: 'Full runs finish with a separate CPU-read probe; WEBLLM_BROWSER_OMP_GGUF optionally supplies the pinned model.',
      trust: 'Supply the baseline and SHA-256 from the protected caller. Neither this command nor static-only checks promote a release.' });
    return;
  }
  let args, project, parent, destination;
  try {
    args = parseArgs({ options, allowPositionals: true });
    const [version] = args.positionals;
    check(args.positionals.length <= 1 && (version === undefined ? args.values['check-pin'] : stableVersion.test(version)),
      'Specify one stable OMP version, or use --check-pin to read the checkout pin');
    check(args.values.baseline && sha256.test(args.values['baseline-sha256'] ?? ''),
      '--baseline and its independently trusted --baseline-sha256 are required');
    project = await realpath(args.values['project-root'] ?? repo);
    const runner = await realpath(repo);
    check(project === runner || (args.values['check-pin'] && args.values['static-only']),
      'An external --project-root requires --check-pin --static-only; build it separately in isolation');
    parent = await realpath(args.values.workdir ?? process.env.BROWSER_OMP_WORKDIR ?? tmpdir());
    check(!within(project, parent) && !within(runner, parent), '--workdir must be outside both checkouts');
    if (args.values.report) {
      destination = resolve(args.values.report);
      const reportParent = await realpath(dirname(destination));
      check(!within(project, reportParent) && !within(runner, reportParent), '--report must be outside both checkouts');
    }
  } catch (error) {
    print({ status: 'usage-error', error: error.message, usage });
    process.exitCode = 2;
    return;
  }

  const directory = await mkdtemp(join(parent, 'browser-omp-upgrade-'));
  destination ??= join(directory, 'report.json');
  const file = await open(destination, 'wx', 0o600);
  const report = { schemaVersion: 1, status: 'blocked', version: args.positionals[0] ?? null,
    artifacts: { directory }, phases: Object.fromEntries(phases.map(id => [id, { id, status: 'skipped' }])),
    effort: { pinFieldsChanged: [], capabilityIdentityFilesUpdated: 0, structuralIssuesByCode: {} },
    modelSmoke: { status: 'skipped', profile: 'cpu-read',
      input: process.env.WEBLLM_BROWSER_OMP_GGUF ? 'local-gguf' : 'pinned-remote' },
    promotion: 'not-performed',
  };
  try {
    await execute(args, directory, project, report);
    if (args.values['static-only'] && report.phases.A.status === 'pass') report.status = 'static-passed';
    else if (report.modelSmoke.status === 'pass') report.status = 'verified';
  } catch (error) { report.error = error.message; }
  finally {
    await file.writeFile(`${JSON.stringify(report, null, 2)}\n`);
    await file.close();
  }
  print({ status: report.status, version: report.version, A: report.phases.A.status,
    B: report.phases.B.status, C: report.phases.C.status, modelSmoke: report.modelSmoke.status,
    report: destination });
  if (report.status === 'blocked') {
    process.exitCode = 1;
    for (const row of Object.values(report.phases)) {
      if (row.status === 'fail') console.error(`${row.id}: ${row.error}`);
    }
    if (report.modelSmoke.status === 'fail') console.error(`modelSmoke: ${report.modelSmoke.error}`);
    const issues = [...(report.phases.A.evidence?.issues ?? []),
      ...(report.phases.B.fixtureEvidence?.issues ?? [])];
    for (const issue of issues.slice(0, 5)) console.error(`  ${issue.code} ${issue.id}: ${issue.message}`);
    if (issues.length > 5) console.error(`  ${issues.length - 5} more issues in ${destination}`);
    if (report.error) console.error(report.error);
  }
}

await main().catch(error => {
  print({ status: 'blocked', error: error.message, usage });
  process.exitCode = 1;
});
