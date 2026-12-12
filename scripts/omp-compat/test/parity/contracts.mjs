import { isDeepStrictEqual } from 'node:util';

const root = 'skill://parity';
const note = `${root}/notes.md`;
const metadata = path => ({ op: 'metadata', path });
const canonicalize = { op: 'canonicalize', path: root, missing: 'existing', resolve: 'physical' };
const list = { op: 'readDir', path: root };
const open = { op: 'open', path: note, open: {
  read: true, write: false, append: false, truncate: false, create: false, createNew: false,
} };
const read = (offset, length) => ({ op: 'read', handle: 1, offset: `${offset}n`, length });
const close = { op: 'close', handle: 1 };
const offsets = [0, 7, 14, 21, 28];

// These are exact, intentional differences in behavior, not skipped fields.
// A change on either side, even one that restores parity, requires review.
const contracts = {
  filesystem: [
    { path: ['held', 'kind'], native: null, browser: 'locked',
      reason: 'Linux SQLite lock inspection does not classify native FileLock leases; the private browser VFS reports its own lease. Acquire, contention and release agree.' },
    { path: ['liveDatabaseKind'], native: null, browser: 'database',
      reason: 'At rest SQLite holds no Linux transaction lock; the browser VFS guards its open handle. Active transaction and closed-file detection agree.' },
  ],
  platform: [
    { path: ['repository'], native: { value: { kind: 'git', root: '<project>/repository' } },
      browser: { error: { name: 'VcsError', code: 'Unsupported',
        message: 'Repository-backed operations require Linux mode; browser projects are read-only text snapshots' } },
      reason: 'A real repository requires the Linux runner. Discovery outside a repository still returns null on both sides.' },
  ],
  'search-mount': [
    { path: ['glob', 'requests'],
      native: [metadata(root), canonicalize, metadata(root), list],
      browser: [metadata(root), canonicalize, list],
      reason: 'The browser reuses root metadata; the native walker checks it a second time after physical canonicalization.' },
    { path: ['grep', 'requests'],
      native: [metadata(note), metadata(note), open, ...offsets.map(offset => read(offset, 34 - offset)), close],
      browser: [metadata(note), open, ...[...offsets, 34].map(offset => read(offset, 4 * 1024 * 1024)), close],
      reason: 'Native stats again immediately before opening and reads to that known size. Browser makes bounded positional reads through EOF rather than trusting potentially stale lookup metadata. Both use a read-only handle and close it.' },
  ],
};

export function compare(id, native, browser) {
  const limitations = contracts[id];
  if (!limitations) return { equal: isDeepStrictEqual(native, browser) };
  const [nativeRest, browserRest] = [structuredClone(native), structuredClone(browser)];
  const evidence = limitations.map(({ path, reason, native: expectedNative, browser: expectedBrowser }) => {
    const parent = (record) => path.slice(0, -1).reduce((value, key) => value?.[key], record);
    const key = path.at(-1);
    const left = parent(nativeRest);
    const right = parent(browserRest);
    const equal = isDeepStrictEqual(left?.[key], expectedNative) &&
      isDeepStrictEqual(right?.[key], expectedBrowser);
    if (equal) {
      delete left[key];
      delete right[key];
    }
    return { path: path.join('.'), matchesContract: equal, reason, expectedNative, expectedBrowser };
  });
  return {
    equal: evidence.every(item => item.matchesContract) && isDeepStrictEqual(nativeRest, browserRest),
    limitations: evidence,
  };
}
