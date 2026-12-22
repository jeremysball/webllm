import {createWriteStream} from 'node:fs';
import {open, readFile, writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {Readable, Transform} from 'node:stream';
import {pipeline} from 'node:stream/promises';
import {models} from '../../../public/model-catalog.js';
import {run} from './candidate.mjs';

const model = models.find(({id}) => id === '0.9B/1B-Q4_K_M');

const modelSha256 = '78bff592aeba235c767c93a0bda5870d5a4a8dca21c2a2d502930dd3078c79f2';

export function requireCpuReadEvidence(evidence) {
  const {modelIntegrity: integrity, network} = evidence ?? {};
  if (evidence?.profile !== 'cpu-read' || evidence.backend !== 'cpu' ||
      evidence.model !== model.name || !/^kiln-panda-\d{6}$/.test(evidence.exactToolResult) ||
      evidence.linuxPackages !== 0 || evidence.linuxAssetRequests !== 0 ||
      evidence.linuxVMWorkers !== 0 || typeof evidence.read !== 'string' || !evidence.read ||
      !Array.isArray(evidence.inference) ||
      integrity?.sha256 !== modelSha256 || integrity.bytes !== model.bytes ||
      integrity.source !== 'local' || network?.trustedProxy !== true ||
      network.deniedExternal !== true || network.deniedOtherLoopback !== true ||
      network.originBefore !== 404 || network.originCutoff !== 503 || network.originAfter !== null ||
      !evidence.inference.some(turn => turn?.toolDelta === true)) {
    throw new Error('Real model smoke did not establish CPU inference and its read tool result');
  }
}

async function downloadGguf(path) {
  const response = await fetch(model.url, {signal: AbortSignal.timeout(300_000)});
  if (response.status !== 200 || new URL(response.url).protocol !== 'https:' || !response.body) {
    throw new Error(`Pinned CPU smoke model: HTTP ${response.status}`);
  }
  let bytes = 0;
  await pipeline(Readable.fromWeb(response.body), new Transform({
    transform(chunk, _, done) {
      bytes += chunk.length;
      if (bytes > model.bytes) done(new Error('Pinned CPU smoke model is too large'));
      else done(null, chunk);
    },
  }), createWriteStream(path, {flags: 'wx', mode: 0o600}));
  if (bytes !== model.bytes) throw new Error('Pinned CPU smoke model was truncated');
}

export async function runRequiredModelSmoke({work, url, trusted, provenance}) {
  const gguf = join(work, 'model-smoke.gguf');
  // The trusted probe verifies the exact SHA-256 before serving this file.
  await downloadGguf(gguf);
  const path = join(work, 'model-probe.json');
  const output = await open(path, 'wx', 0o600);
  try {
    await run(process.execPath, [join(trusted, 'scripts/probe-browser-omp.mjs')], {
      cwd: trusted, stdio: ['ignore', output.fd, 'inherit'],
      env: {...process.env, OMP_CI_CHROMIUM_SANDBOX: '1',
        WEBLLM_BROWSER_OMP_PROFILE: 'cpu-read', WEBLLM_BROWSER_OMP_URL: url,
        WEBLLM_BROWSER_OMP_GGUF: gguf},
    });
  } finally {
    await output.close();
  }
  const evidence = JSON.parse(await readFile(path, 'utf8'));
  requireCpuReadEvidence(evidence);
  const receipt = process.env.OMP_CI_MODEL_REPORT ?? join(work, 'model-smoke.json');
  const json = JSON.stringify({schemaVersion: 1, ...provenance, evidence}, null, 2);
  await writeFile(receipt, `${json}\n`, {flag: 'wx', mode: 0o600});
  console.log(json);
}
