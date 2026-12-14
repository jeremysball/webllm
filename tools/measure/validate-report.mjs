#!/usr/bin/env node
// Usage: node tools/measure/validate-report.mjs <report.json>
// Verifies every provenance raw file (sha256 + bytes) relative to the
// report's directory — local files only, no network — then prints the
// validator result as JSON. Exit 0 when valid, 2 when not (including an
// unsupported PASS or any unverifiable evidence ref).
//
// Resource rule: raw files are hashed by streaming (createReadStream),
// never read whole into memory; each unique path is hashed once and the
// validator's synchronous verifyFile reads from that cache. Only the
// (small) report JSON itself is read synchronously.
import {createHash} from 'node:crypto';
import {createReadStream, readFileSync} from 'node:fs';
import {dirname, join, resolve} from 'node:path';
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

function hashFileStreaming(fullPath) {
  return new Promise((resolvePromise) => {
    const hash = createHash('sha256');
    let bytes = 0;
    const stream = createReadStream(fullPath);
    stream.on('data', (chunk) => { bytes += chunk.length; hash.update(chunk); });
    stream.on('end', () => resolvePromise({sha256: hash.digest('hex'), bytes}));
    stream.on('error', () => resolvePromise(null));
  });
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
const verifiedCache = new Map();
await Promise.all(uniquePaths.map(async (relPath) => {
  verifiedCache.set(relPath, await hashFileStreaming(join(baseDir, relPath)));
}));
const verifyFile = (relPath) => verifiedCache.get(relPath) ?? null;

const result = validateMeasureReport(report, {verifyFile});
console.log(JSON.stringify(result, null, 2));
process.exit(result.ok ? 0 : 2);
