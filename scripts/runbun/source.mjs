import { execFileSync } from 'node:child_process';
import { mkdirSync, readdirSync } from 'node:fs';

export const runBunPin = Object.freeze({
  upstream: 'https://github.com/oddcelot/bun-webcontainer.git',
  commit: '711d3286e2e04b5309be6c3dfd6aa9d232d4a9c8',
  release: 'v0.10.0',
  archiveRoot: 'runbun-playground-0.10.0',
  archiveHash: '1f9244bcdaf8d0b34c414a67f5cdf9384465cd255af3a1bb929353eb979e1c48',
});

function git(cwd, ...args) {
  try {
    return execFileSync('git', ['-c', 'core.hooksPath=/dev/null', ...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch (cause) {
    const detail = [cause.stdout, cause.stderr].filter(Boolean).join('\n').trim();
    throw Error(`Run Bun source: git ${args[0]} failed${detail ? `: ${detail}` : ''}`, { cause });
  }
}

function verifyRevision(source) {
  const { commit, release } = runBunPin;
  if (git(source, 'rev-parse', 'HEAD') !== commit) {
    throw Error(`Run Bun source must be pinned to ${commit}`);
  }
  // The release Wasm can only stand in for identical checkout inputs.
  git(source, 'diff', '--exit-code', `refs/tags/${release}`, commit, '--',
    'Cargo.lock', 'Cargo.toml', 'rust-toolchain.toml', 'crates', 'patches/bun',
    'scripts/bun-pins.ts', 'scripts/bun-prepare.ts', 'scripts/setup-bun.ts',
    'apps/playground/scripts/copy-wasm.ts');
}

// Source-only materialization. No upstream script, dependency or build runs.
export function materializeRunBunSource(destination) {
  mkdirSync(destination, { recursive: true });
  if (readdirSync(destination).length) {
    throw Error(`Run Bun source destination must be empty: ${destination}`);
  }
  const { upstream, release, commit } = runBunPin;
  git(destination, 'init', '-q');
  git(destination, 'fetch', '--depth=1', upstream, commit,
    `refs/tags/${release}:refs/tags/${release}`);
  git(destination, 'checkout', '-q', '--detach', commit);
  verifyRevision(destination);
  return destination;
}

// Export Git objects, never trust or copy files from a reused worktree.
export function archiveRunBunSource(source, archive) {
  verifyRevision(source);
  git(source, 'archive', '--format=tar', '-o', archive, runBunPin.commit);
}
