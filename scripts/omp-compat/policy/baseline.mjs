import {createHash} from 'node:crypto';
import {lstat, readFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';

async function readRegularFile(path) {
  let info;
  try {
    info = await lstat(path);
  } catch (error) {
    if (error.code === 'ENOENT') {
      throw new Error(`No approved release baseline: missing ${path}`);
    }
    throw error;
  }
  if (!info.isFile()) throw new Error(`${path} must be a regular file`);
  return readFile(path);
}

export async function readApprovedBaseline(directory) {
  const path = resolve(directory, 'approved-release.json');
  const digestPath = join(directory, 'approved-release.sha256');
  const sha256 = (await readRegularFile(digestPath)).toString('utf8').trim();
  if (!/^[0-9a-f]{64}$/.test(sha256)) {
    throw new Error(`${digestPath} must contain one lowercase SHA-256 digest`);
  }
  const bytes = await readRegularFile(path);
  if (createHash('sha256').update(bytes).digest('hex') !== sha256) {
    throw new Error(`Approved release baseline digest does not match: ${path}`);
  }
  const {schemaVersion, release, capabilities, platformCapabilities, surface} =
    JSON.parse(bytes);
  if (schemaVersion !== 1 || !/^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/
    .test(release?.version ?? '') || !/^[0-9a-f]{40}$/.test(release.commit) ||
    !/^[0-9a-f]{64}$/.test(release.sha256) || !capabilities ||
    !platformCapabilities || !surface) {
    throw new Error(`Invalid approved release baseline: ${path}`);
  }
  return {path, sha256, release};
}
