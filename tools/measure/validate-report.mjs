#!/usr/bin/env node
// Usage: node tools/measure/validate-report.mjs <report.json>
// Verifies every provenance raw file (sha256 + bytes) relative to the
// report's directory — local files only, no network — then prints the
// validator result as JSON. Exit 0 when valid, 2 when not (including an
// unsupported PASS or any unverifiable evidence ref).
//
// Resource rule: raw files are hashed by streaming (createReadStream),
// never read whole into memory; each unique path is hashed once and the
// validator's synchronous verifyFile reads from that cache. Run and
// attribution records are NDJSON, parsed from the chunks used to hash them.
// Only referenced JSON artifacts are buffered, up to the local byte budget.
import {createHash} from 'node:crypto';
import {createReadStream, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {validateMeasureReport} from './contract.mjs';
import {outcomeArtifactShas} from './evidence.mjs';

const reportPath = process.argv[2];
if (!reportPath) {
  console.log(JSON.stringify({ok: false, issues: [{code: 'invalid-report', field: 'argv'}]}));
  process.exit(2);
}
let report;
try {
  report = JSON.parse(readFileSync(reportPath, 'utf8'));
} catch (error) {
  console.log(JSON.stringify({
    ok: false,
    issues: [{code: 'invalid-report', field: reportPath}],
    error: String(error.message ?? error),
  }));
  process.exit(2);
}

const budgetSetting = process.env.TABRUN_MEASURE_ARTIFACT_BYTES;
const artifactBudget = budgetSetting === undefined ? 16 * 1024 * 1024 : Number(budgetSetting);
if (!Number.isSafeInteger(artifactBudget) || artifactBudget <= 0) {
  console.log(JSON.stringify({ok: false, issues: [
    {code: 'invalid-artifact-budget', field: 'TABRUN_MEASURE_ARTIFACT_BYTES'},
  ]}));
  process.exit(2);
}
const preregistration = report?.design?.confirmation?.preregistration;

async function verifyFileStreaming(fullPath, readRecords, readArtifact) {
  const hash = createHash('sha256');
  let bytes = 0;
  let records = readRecords ? new Map() : null;
  const decoder = readRecords ? new StringDecoder('utf8') : null;
  let pending = '';
  let artifactChunks = readArtifact ? [] : null;
  function indexRecord(line) {
    if (!records) return;
    if (line.length > artifactBudget) {
      records = null;
      return;
    }
    if (!line.trim()) return;
    try {
      const record = JSON.parse(line);
      const id = record?.sourceRecordId;
      if (typeof id !== 'string' || !id) {
        records = null;
      } else if (requestedIds.has(id) || (record.recordType === 'timing-run'
        && record.partition === 'confirmation' && record.preregistrationSha256 === preregistration?.sha256)) {
        records.set(id, records.has(id) ? null : record);
      }
    } catch {
      records = null;
    }
  }
  try {
    for await (const chunk of createReadStream(fullPath)) {
      bytes += chunk.length;
      hash.update(chunk);
      if (artifactChunks) {
        if (bytes <= artifactBudget) artifactChunks.push(chunk);
        else artifactChunks = null;
      }
      if (records) {
        const lines = (pending + decoder.write(chunk)).split('\n');
        pending = lines.pop();
        for (const line of lines) indexRecord(line);
        if (pending.length > artifactBudget) {
          records = null;
          pending = '';
        }
      }
    }
    if (records) indexRecord(pending + decoder.end());
    let artifact = null;
    if (artifactChunks) {
      try {
        artifact = JSON.parse(new TextDecoder('utf-8', {fatal: true}).decode(Buffer.concat(artifactChunks, bytes)));
      } catch {
        // The digest still verifies; malformed JSON cannot support an outcome.
      }
    }
    return {sha256: hash.digest('hex'), bytes, records, artifact};
  } catch {
    return null;
  }
}

const baseDir = dirname(resolve(reportPath));
const provenance = report !== null && typeof report === 'object' && !Array.isArray(report)
  && report.provenance !== null && typeof report.provenance === 'object'
  && Array.isArray(report.provenance.rawRefs)
  ? report.provenance.rawRefs : [];
const uniquePaths = [...new Set(
  provenance
    .filter((ref) => ref !== null && typeof ref === 'object' && typeof ref.path === 'string')
    .map((ref) => ref.path),
)];
const runs = Array.isArray(report?.runs) ? report.runs : [];
const recordShas = new Set();
const requestedIds = new Set();
function requestRecord(sha, id) {
  if (typeof sha !== 'string' || typeof id !== 'string' || id === '') return;
  recordShas.add(sha);
  requestedIds.add(id);
}
for (const run of runs) requestRecord(run?.rawRef, run?.sourceRecordId);
for (const op of Array.isArray(report?.ops) ? report.ops : []) {
  if (op?.substantive === true) requestRecord(op.evidence?.refId, op.evidence?.sourceRecordId);
}
const recordPaths = new Set(provenance.filter(ref => recordShas.has(ref?.sha256)).map(ref => ref?.path));
const freeze = report?.correctness?.toleranceFreeze;
const groundedShas = freeze?.refGrounding?.referenceRunSha256s;
const artifactShas = outcomeArtifactShas(report);
if (Array.isArray(groundedShas)) for (const sha of groundedShas) artifactShas.add(sha);
const artifactPaths = new Set(provenance.filter(ref => artifactShas.has(ref?.sha256)).map(ref => ref?.path));
artifactPaths.add(preregistration?.artifactRef);
artifactPaths.add(freeze?.artifactRef);
const verifiedCache = new Map();
for (const relPath of uniquePaths) {
  verifiedCache.set(relPath, await verifyFileStreaming(
    join(baseDir, relPath), recordPaths.has(relPath), artifactPaths.has(relPath)));
}
const verifyFile = (relPath) => verifiedCache.get(relPath) ?? null;

const result = validateMeasureReport(report, {verifyFile});
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 2);
