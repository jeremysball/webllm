import {lstat, readFile} from 'node:fs/promises';
import {join} from 'node:path';

const allowedCodes = new Set([
  'capability-contract-changed',
  'capability-downgrade',
  'capability-removal',
  'capability-verification-removed',
  'native-export-removed',
]);

export async function readAuthorization(directory, {tree, baseline, now}) {
  if (!/^[0-9a-f]{40}$/.test(tree)) throw new Error('Invalid candidate Git tree');
  const records = join(directory, 'authorizations');
  const path = join(records, `${tree}.json`);
  let info;
  try {
    if (!(await lstat(records)).isDirectory()) {
      throw new Error(`Authorizations must be a protected directory: ${records}`);
    }
    info = await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
  if (!info.isFile()) throw new Error(`Authorization is not a file: ${path}`);
  const approval = JSON.parse(await readFile(path, 'utf8'));
  const expiry = Date.parse(approval.expiresAt);
  if (approval.schemaVersion !== 1 || approval.tree !== tree ||
      approval.baselineSha256 !== baseline ||
      !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d{3})?Z$/.test(approval.expiresAt) ||
      !Number.isFinite(expiry) || now >= expiry ||
      typeof approval.decision !== 'string' || !approval.decision.trim() ||
      !Array.isArray(approval.issues) || !approval.issues.length ||
      approval.issues.some(issue => !allowedCodes.has(issue?.code) ||
        typeof issue.id !== 'string' || !issue.id ||
        typeof issue.message !== 'string' || !issue.message)) {
    throw new Error(`Invalid or expired downgrade authorization: ${path}`);
  }
  const issues = approval.issues.map(({code, id, message}) => ({code, id, message}));
  if (new Set(issues.map(issue => JSON.stringify(issue))).size !== issues.length) {
    throw new Error(`Duplicate issues in downgrade authorization: ${path}`);
  }
  return issues;
}
