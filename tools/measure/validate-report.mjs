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
// Only the small preregistration JSON is buffered for whole-file parsing.
import {createHash} from 'node:crypto';
import {createReadStream, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
import {StringDecoder} from 'node:string_decoder';
import {validateMeasureReport} from './contract.mjs';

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

const MAX_PREREGISTRATION_BYTES = 64 * 1024;

async function verifyFileStreaming(fullPath, readRecords, readPreregistration) {
  const hash = createHash('sha256');
  let bytes = 0;
  let records = readRecords ? new Map() : null;
  const decoder = readRecords ? new StringDecoder('utf8') : null;
  let pending = '';
  let preregistrationChunks = readPreregistration ? [] : null;
  function indexRecord(line) {
    if (!records || !line.trim()) return;
    try {
      const record = JSON.parse(line);
      const id = record?.sourceRecordId;
      if (typeof id !== 'string' || !id) {
        records = null;
      } else if (requestedIds.has(id)) {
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
      if (preregistrationChunks) {
        if (bytes <= MAX_PREREGISTRATION_BYTES) preregistrationChunks.push(chunk);
        else preregistrationChunks = null;
      }
      if (records) {
        const lines = (pending + decoder.write(chunk)).split('\n');
        pending = lines.pop();
        for (const line of lines) indexRecord(line);
      }
    }
    if (records) indexRecord(pending + decoder.end());
    let preregistration = null;
    if (preregistrationChunks) {
      try {
        preregistration = JSON.parse(Buffer.concat(preregistrationChunks, bytes).toString('utf8'));
      } catch {
        // The digest still verifies; malformed JSON cannot bind a plan.
      }
    }
    return {sha256: hash.digest('hex'), bytes, records, preregistration};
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
const preregistrationPath = report?.design?.confirmation?.preregistration?.artifactRef;
const verifiedCache = new Map();
await Promise.all(uniquePaths.map(async (relPath) => {
  verifiedCache.set(relPath, await verifyFileStreaming(
    join(baseDir, relPath), recordPaths.has(relPath), relPath === preregistrationPath));
}));
const verifyFile = (relPath) => verifiedCache.get(relPath) ?? null;

const result = validateMeasureReport(report, {verifyFile});
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 2);
