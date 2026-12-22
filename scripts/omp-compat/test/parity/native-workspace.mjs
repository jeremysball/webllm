import { deepStrictEqual, equal, rejects } from 'node:assert/strict';
import { mkdir, rm, symlink, utimes, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';

const project = 'native-workspace';
const mtime = 1_700_000_000_123;
const empty = { matches: [], totalMatches: 0 };
const workspaceEmpty = { entries: [], agentsMdFiles: [], truncated: false, unreadableDirectories: [] };

async function put(path, value) {
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, value);
}

async function listing(n, path) {
  const file = n.FileType.File;
  const dir = n.FileType.Dir;
  for (const relative of ['AGENTS.md', 'dist', 'src/AGENTS.md', 'src/rules.txt',
    'src/a/b/c/AGENTS.md',
    'src/a/b/c/d/AGENTS.md', 'build/nested/AGENTS.md', 'node_modules/lib/AGENTS.md',
    'ignored/AGENTS.md', 'ignored.txt', '.DS_Store/nested/AGENTS.md', '.hidden']) {
    await put(join(path, relative), 'rules');
  }
  await put(join(path, '.gitignore'), '**/AGENTS.md\nignored/\nignored.txt\n');
  await utimes(join(path, 'dist'), new Date(mtime), new Date(mtime));

  const shallow = await n.listWorkspace({ path, maxDepth: 1, hidden: true, collectAgentsMd: true });
  const expectedRules = ['src/AGENTS.md', 'src/a/b/c/AGENTS.md'];
  const entries = shallow.entries.map(entry => [entry.path, entry.fileType]);
  deepStrictEqual(entries, [['.gitignore', file], ['.hidden', file], ['AGENTS.md', file],
    ['dist', file], ['src', dir]]);
  deepStrictEqual(shallow.agentsMdFiles, expectedRules);
  deepStrictEqual(shallow.unreadableDirectories, []);
  equal(shallow.truncated, false);
  const retained = shallow.entries.find(entry => entry.path === 'dist');
  equal(retained.size, 5);
  // The filesystems may encode the fixed timestamp at different sub-ms precision.
  equal(Math.round(retained.mtime), mtime);
  const metadata = { size: retained.size, mtime: Math.round(retained.mtime) };

  const deep = await n.listWorkspace({ path, maxDepth: 2, collectAgentsMd: true });
  const deepEntries = deep.entries.map(entry => [entry.path, entry.fileType]);
  deepStrictEqual(deepEntries, [['AGENTS.md', file], ['dist', file], ['src', dir],
    ['src/AGENTS.md', file], ['src/a', dir], ['src/rules.txt', file]]);
  deepStrictEqual(deep.agentsMdFiles, expectedRules);

  const readTool = await n.listWorkspace({ path, maxDepth: 1, hidden: true, gitignore: false,
    pruneExcludedDirs: false, reportDirectoryErrors: true });
  const readEntries = readTool.entries.map(entry => entry.path);
  deepStrictEqual(readEntries, ['.gitignore', '.hidden', 'AGENTS.md', 'build', 'dist', 'ignored',
    'ignored.txt', 'node_modules', 'src']);
  const rootOnly = await n.listWorkspace({ path, maxDepth: 0 });
  deepStrictEqual(rootOnly, workspaceEmpty);

  // The cap preserves the same lexical winners regardless of creation order.
  const capped = join(project, 'cap');
  const paths = Array.from({ length: 201 }, (_, i) => `${String(i).padStart(3, '0')}/AGENTS.md`);
  for (const relative of paths.toReversed()) await put(join(capped, relative), 'rules');
  const cap = await n.listWorkspace({ path: capped, maxDepth: 0, collectAgentsMd: true });
  deepStrictEqual(cap, { ...workspaceEmpty, truncated: true, agentsMdFiles: paths.slice(0, 200) });
  return { entries, agentsMdFiles: shallow.agentsMdFiles, truncated: shallow.truncated,
    metadata, deepEntries, readEntries, rootOnly, cap };
}

function hit(path, score, isDirectory = false) {
  return { path, score, isDirectory };
}

async function fuzzy(n, path) {
  for (const relative of ['scripts.ts', 'scripts/run.txt', 'packages/tool/scripts/run.ts',
    'history-source.md', '.needle.ts', 'ignored/needle.ts', 'node_modules/needle.ts',
    '\ue000-lexeme.txt', '𐐀-lexeme.txt']) await put(join(path, relative), 'x');
  await put(join(path, '.gitignore'), 'ignored/\n');
  const find = (query, options = {}) => n.fuzzyFind({ path, query, cache: true, ...options });
  // Interleave calls to exercise independent WASM ranking state.
  const [ranked, scoped, abbreviated] = await Promise.all([
    find(' scripts ', { maxResults: 2 }), find('packages/tool/scr'), find('histsr'),
  ]);
  deepStrictEqual(ranked, { totalMatches: 3, matches: [hit('scripts/', 130, true), hit('packages/tool/scripts/', 130, true)] });
  deepStrictEqual(scoped, { totalMatches: 2, matches: [hit('packages/tool/scripts/', 70, true), hit('packages/tool/scripts/run.ts', 60)] });
  deepStrictEqual(abbreviated, { totalMatches: 1, matches: [hit('history-source.md', 80)] });
  const [zero, punctuation, hidden, unfiltered, lexical] = await Promise.all([
    find('scripts', { maxResults: 0 }), find(' . / - _ '), find('needle', { hidden: true }),
    find('needle', { hidden: true, gitignore: false }), find('lexeme'),
  ]);
  deepStrictEqual(zero, empty);
  deepStrictEqual(punctuation, empty);
  deepStrictEqual(hidden, { totalMatches: 1, matches: [hit('.needle.ts', 80)] });
  deepStrictEqual(unfiltered, { totalMatches: 2, matches: [hit('ignored/needle.ts', 100), hit('.needle.ts', 80)] });
  deepStrictEqual(lexical, { totalMatches: 2, matches: [hit('\ue000-lexeme.txt', 80), hit('𐐀-lexeme.txt', 80)] });

  await put(join(path, 'late-lexeme.txt'), 'new');
  await utimes(path, new Date(mtime), new Date(mtime));
  const fresh = await find('lexeme');
  deepStrictEqual(fresh, { totalMatches: 3, matches: [hit('late-lexeme.txt', 80), ...lexical.matches] });
  return { ranked, scoped, abbreviated, zero, punctuation, hidden, unfiltered, lexical, fresh };
}

async function cancelled(operation, error) {
  try {
    await operation;
  } catch (actual) {
    const observed = { name: actual.name, code: actual.code, message: actual.message };
    deepStrictEqual(observed, error);
    return observed;
  }
  throw Error('workspace discovery unexpectedly succeeded');
}

export async function nativeWorkspace(n) {
  const path = join(project, 'listing');
  try {
    const list = await listing(n, path);
    const find = await fuzzy(n, join(project, 'find'));
    const signal = AbortSignal.abort();
    const aborted = { name: 'AbortError', code: 'Cancelled', message: 'Aborted: Signal' };
    const cancel = {
      list: await cancelled(n.listWorkspace({ path, maxDepth: 1, signal }), aborted),
      fuzzy: await cancelled(n.fuzzyFind({ path, query: '', signal }), aborted),
    };
    return { 'workspace.list': list, 'workspace.fuzzy': find, 'workspace.cancel': cancel };
  } finally {
    await rm(project, { recursive: true, force: true });
  }
}

async function mountedLinks(n) {
  const root = 'mem://workspace-links';
  const target = `${root}/docs`;
  const dir = { fileType: 'dir' };
  const file = { fileType: 'file' };
  const filesystem = {
    async handler(error, { op, path }) {
      if (error) throw error;
      switch (op) {
        case 'metadata': return { metadata: path.endsWith('/AGENTS.md') ? file : dir };
        case 'canonicalize': return {
          path: path.endsWith('/loop') ? root : path.endsWith('/alias') ? target : path,
        };
        case 'readDir': return { entries: path === root ? [
          { name: 'alias', fileType: 'symlink', metadata: { fileType: 'symlink' } },
          { name: 'docs', fileType: 'dir', metadata: dir },
        ] : [
          { name: 'AGENTS.md', fileType: 'symlink', metadata: { fileType: 'symlink' } },
          { name: 'loop', fileType: 'symlink', metadata: { fileType: 'symlink' } },
        ] };
        case 'symlinkMetadata': return { metadata: { fileType: 'symlink' } };
        default: throw Error(`Unexpected workspace VFS operation: ${op}`);
      }
    },
  };
  const path = join(project, 'missing-link');
  await mkdir(project, { recursive: true });
  try {
    await rejects(symlink('absent', path), { code: 'EPERM' });
  } finally {
    await rm(project, { recursive: true, force: true });
  }
  const options = { path: root, filesystem, gitignore: false };
  const list = await n.listWorkspace({ ...options, maxDepth: 2, collectAgentsMd: true });
  const link = n.FileType.Symlink;
  deepStrictEqual(list, {
    entries: [{ path: 'alias', fileType: link }, { path: 'docs', fileType: n.FileType.Dir },
      { path: 'docs/AGENTS.md', fileType: link }, { path: 'docs/loop', fileType: link }],
    agentsMdFiles: ['docs/AGENTS.md'], truncated: false, unreadableDirectories: [],
  });
  const alias = await n.fuzzyFind({ ...options, query: 'alias' });
  const loop = await n.fuzzyFind({ ...options, query: 'loop' });
  deepStrictEqual(alias, { totalMatches: 1, matches: [hit('alias/', 130, true)] });
  deepStrictEqual(loop, empty);
  return { list, alias, loop };
}

export async function nativeWorkspaceUnavailable(n) {
  const root = 'mem://workspace-parity';
  const denied = `${root}/denied`;
  const requests = [];
  const dir = { fileType: 'dir', mtimeNs: BigInt(mtime) * 1_000_000n };
  const file = { fileType: 'file', size: 5, mtimeNs: dir.mtimeNs };
  const deniedError = { error: { code: 'EACCES', message: 'mounted directory is unreadable' } };
  const filesystem = {
    async handler(error, request) {
      if (error) throw error;
      const { op, path } = request;
      requests.push([op, path]);
      switch (op) {
        case 'metadata': return { metadata: path === root || path === denied ? dir : file };
        case 'canonicalize': return { path };
        case 'readDir': return path === root ? { entries: [
          { name: 'denied', fileType: 'dir', metadata: dir },
          { name: 'notes.txt', fileType: 'file', metadata: file },
        ] } : deniedError;
        default: throw Error(`Unexpected workspace VFS operation: ${op}`);
      }
    },
  };
  const options = { filesystem, gitignore: false };
  const partial = await n.listWorkspace({ ...options, path: root, maxDepth: 2, reportDirectoryErrors: true });
  deepStrictEqual(partial, {
    entries: [{ path: 'denied', fileType: n.FileType.Dir, mtime },
      { path: 'notes.txt', fileType: n.FileType.File, mtime, size: 5 }],
    agentsMdFiles: [], truncated: false,
    unreadableDirectories: [{ path: 'denied', message: 'mounted directory is unreadable' }],
  });
  const bestEffort = await n.listWorkspace({ ...options, path: denied, maxDepth: 1 });
  deepStrictEqual(bestEffort, workspaceEmpty);
  const rootError = { code: 'GenericFailure', message: /^Native directory scan failed for mem:\/\/workspace-parity\/denied: mounted directory is unreadable$/ };
  await rejects(n.listWorkspace({ ...options, path: denied, maxDepth: 0, reportDirectoryErrors: true }), rootError);
  await rejects(n.fuzzyFind({ ...options, path: denied, query: 'note' }), rootError);
  const matches = await n.fuzzyFind({ ...options, path: root, query: 'note' });
  deepStrictEqual(matches, { totalMatches: 1, matches: [hit('notes.txt', 100)] });
  return { 'workspace.vfs-errors': { partial, bestEffort, matches, requests, links: await mountedLinks(n) } };
}
