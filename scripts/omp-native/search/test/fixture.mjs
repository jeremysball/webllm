import { glob, grep, search, hasMatch, FileType, GrepOutputMode } from '../../../../public/components/omp-native/search.ts';
import { utimesSync } from 'node:fs';

function equal(actual, expected) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

async function rejects(operation, expected) {
  let actual;
  try {
    await operation;
  } catch (error) {
    actual = typeof expected === 'string' ? error.name :
      { name: error.name, code: error.code, message: error.message };
  }
  equal(actual, expected);
}

const paths = result => result.matches.map(match => match.path);
const files = { path: '.', pattern: '*.ts', fileType: FileType.File };
const callbacks = [];
const discovered = await glob(files, (error, match) => {
  if (error) throw error;
  callbacks.push(match.path);
});
equal(discovered.totalMatches, 5);
equal(paths(discovered), ['a.ts', 'binary.ts', 'src/keep.ts', 'src/nested.ts', 'z.ts']);
equal(callbacks, paths(discovered));
const modified = new Date(1_700_000_000_123);
utimesSync('a.ts', modified, modified);
const detailed = await glob({ ...files, pattern: 'a.ts', recursive: false, sortByMtime: true });
equal(detailed.matches, [{ path: 'a.ts', fileType: FileType.File, size: 32, mtime: modified.getTime() }]);
equal(discovered.matches[0], { path: 'a.ts', fileType: FileType.File });
equal(paths(await glob({ ...files, recursive: false })), ['a.ts', 'binary.ts', 'z.ts']);
equal(paths(await glob({ ...files, path: './src', recursive: false })), ['keep.ts', 'nested.ts']);
equal(paths(await glob({ ...files, pattern: '{src,z.ts}' })), ['z.ts']);
equal(paths(await glob({ ...files, pattern: '{rule}*.md' })), ['{rule}-guide.md']);
equal(paths(await glob({ ...files, pattern: 'node_modules/**/*.ts' })), ['node_modules/dep/main.ts']);
equal(paths(await glob({ path: '.', pattern: '*.log' })),
  ['sizes/aaa.log', 'sizes/zzz.log']);
equal(paths(await glob({ ...files, gitignore: false })), [
  'a.ts', 'binary.ts', 'ignored/secret.ts', 'private.ts', 'src/drop.ts',
  'src/keep.ts', 'src/nested.ts', 'z.ts',
]);

const query = { path: '.', pattern: 'needle', ignoreCase: true, glob: '*.ts' };
const contextual = await grep({ ...query, context: 1, offset: 1, maxCount: 2 });
equal(contextual.matches.map(({ path, lineNumber, line }) => [path, lineNumber, line]), [
  ['src/keep.ts', 2, 'needle retained'], ['src/nested.ts', 1, 'needle in nested'],
]);
equal(contextual.matches[0].contextBefore, [{ lineNumber: 1, line: 'before' }]);
equal(contextual.matches[0].contextAfter, [{ lineNumber: 3, line: 'after' }]);
equal(contextual.binaryMatches, ['binary.ts']);
const onlyFiles = await grep({ ...query, glob: '{src,ignored}', exclude: ['nested.ts'],
  mode: GrepOutputMode.FilesWithMatches });
equal(paths(onlyFiles), ['src/keep.ts']);
equal(onlyFiles.totalMatches, 1);
const counted = await grep({ ...query, path: 'a.ts', mode: GrepOutputMode.Count });
equal(counted.matches.map(({ path, matchCount }) => [path, matchCount]), [['/workspace/a.ts', 1]]);
const sizeQuery = { path: 'sizes', pattern: '^needle' };
equal(paths(await grep({ ...sizeQuery, maxCount: 1 })), ['zzz.log']);
equal(paths(await grep(sizeQuery)), ['zzz.log', 'aaa.log']);
equal(paths(await grep({ path: '.', pattern: 'run\\-bun|section\\#2',
  glob: '*.log' })), ['sizes/zzz.log']);
const streamed = [];
const stream = await grep({ ...query, onMatches: batch => streamed.push(...batch) },
  () => { throw Error('per-match callback ran in batch mode'); });
equal(stream.totalMatches, 5);
equal(stream.matches.length, 0);
equal(streamed.map(match => match.path), ['a.ts', 'src/keep.ts', 'src/nested.ts', 'z.ts', 'z.ts']);
equal(search('before\nfoo\nbar\nafter\n', { pattern: 'foo\\nbar', multiline: true, context: 1 }).matches,
  [{ lineNumber: 2, line: 'foo\nbar', contextBefore: [{ lineNumber: 1, line: 'before' }],
    contextAfter: [{ lineNumber: 4, line: 'after' }] }]);
equal(search('needle', { pattern: 'needle', maxCount: 1, mode: 'count' }),
  { matches: [], matchCount: 1, limitReached: true });
equal(hasMatch('apple\nbanana', '^banana$'), true);
equal(hasMatch('apple\nbanana', 'apple\\nbanana', null, true), true);
equal(hasMatch('', '^$'), true);

// A URL mount may list backed Run Bun directories or serve bytes directly.
const encoder = new TextEncoder();
const virtual = encoder.encode('virtual needle\n');
const filesystem = {
  nativeLocalPaths: true,
  async handler(error, request) {
    if (error) throw error;
    const { op, path, offset, length } = request;
    if (op === 'canonicalize') return { path };
    if (op === 'metadata' && path === 'mem://mount') {
      return { metadata: { fileType: 'dir', size: 0 } };
    }
    if (op === 'readDir' && path === 'mem://mount') {
      return { entries: [{ name: 'abc.txt', fileType: 'file' }, { name: 'runbun.txt', fileType: 'file' }] };
    }
    if (op === 'open' && path === 'mem://mount/abc.txt') return { handle: 12 };
    if (op === 'open' && path === 'mem://mount/runbun.txt') return { local: '/workspace/a.ts' };
    if (op === 'read') return { data: virtual.subarray(Number(offset), Number(offset) + length) };
    if (op === 'close') return {};
    throw Error(`Unexpected URL FS request: ${JSON.stringify(request)}`);
  },
};
const mounted = await grep({ path: 'mem://mount', pattern: 'needle', ignoreCase: true, filesystem });
equal(paths(mounted), ['abc.txt', 'runbun.txt']);
equal(mounted.matches.map(match => match.line), ['virtual needle', 'first NEEDLE']);
const invalid = { ...filesystem, async handler(error, request) {
  if (request.op === 'readDir') return { entries: [{ name: '../outside', fileType: 'file' }] };
  return filesystem.handler(error, request);
} };
await rejects(grep({ path: 'mem://mount', pattern: 'needle', filesystem: invalid }), 'Error');

const loop = {
  async handler(error, { op, path }) {
    if (error) throw error;
    if (op === 'metadata') return { metadata: { fileType: 'dir', size: 0 } };
    if (op === 'canonicalize') return { path: 'mem://loop' };
    if (op === 'readDir' && path === 'mem://loop') return { entries: [
      { name: '\u{10000}.txt', fileType: 'file' },
      { name: 'cycle', fileType: 'symlink' },
      { name: '\uE000.txt', fileType: 'file' },
    ] };
    throw Error(`Unexpected loop mount access: ${op} ${path}`);
  },
};
equal(paths(await glob({ path: 'mem://loop', pattern: '*', followLinks: true, filesystem: loop })),
  ['\uE000.txt', '\u{10000}.txt']);

for (const run of [glob, grep]) {
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const options = { path: 'mem://mount', pattern: 'needle', filesystem: {
    async handler() { entered.resolve(); return release.promise; },
  } };
  const controller = new AbortController();
  const aborted = rejects(run({ ...options, signal: controller.signal }),
    { name: 'AbortError', code: 'Cancelled', message: 'Aborted: Signal' });
  await entered.promise;
  controller.abort();
  await aborted;
  await rejects(run({ ...options, timeoutMs: 50 }),
    { name: 'Error', code: 'GenericFailure', message: 'Aborted: Timeout' });
  release.resolve({ error: { code: 'ENOENT' } });
}
console.log('Run Bun VFS search fixture passed');
