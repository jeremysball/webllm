const root = 'skill://parity';
const note = `${root}/notes.md`;
const mtimeNs = 1_700_000_000_000_000_000n;
function file(text) {
  const bytes = new TextEncoder().encode(text);
  return { bytes, metadata: { fileType: 'file', size: bytes.length, mode: 0o444, mtimeNs } };
}
const files = new Map([
  [note, file('Résumé\nmounted α signal\nfooter\n')],
  [`${root}/other.bin`, file('α signal outside glob scope\n')],
]);
const entries = Array.from(files, ([path, { metadata }]) => ({
  name: path.slice(root.length + 1), fileType: metadata.fileType, metadata,
}));
const dirMetadata = { fileType: 'dir', size: 0, mode: 0o555 };
const missing = { error: { code: 'ENOENT' } };

function trace(request) {
  const recorded = {};
  for (const [key, value] of Object.entries(request)) {
    if (value !== undefined) recorded[key] = typeof value === 'bigint' ? `${value}n` : value;
  }
  return recorded;
}

function mount() {
  const requests = [];
  const handles = new Map();
  let nextHandle = 1;
  const filesystem = {
    nativeLocalPaths: true,
    async handler(error, request) {
      if (error) throw error;
      requests.push(trace(request));
      const { op, path, handle } = request;
      const file = files.get(path);
      const metadata = path === root ? dirMetadata : file?.metadata;
      switch (op) {
        case 'canonicalize': return metadata ? { path } : missing;
        case 'metadata':
        case 'symlinkMetadata': return metadata ? { metadata } : missing;
        case 'readDir': return path === root ? { entries } : missing;
        case 'open': {
          if (!file) return missing;
          const flags = request.open;
          if (!flags?.read || flags.write || flags.append || flags.truncate || flags.create || flags.createNew) {
            return { error: { code: 'EROFS' } };
          }
          const id = nextHandle++;
          handles.set(id, file);
          return { handle: id };
        }
        case 'fileMetadata': {
          const file = handles.get(handle);
          return file ? { metadata: file.metadata } : { error: { code: 'EBADF' } };
        }
        case 'read': {
          const file = handles.get(handle);
          if (!file) return { error: { code: 'EBADF' } };
          const offset = Number(request.offset);
          if (!Number.isSafeInteger(offset) || offset < 0 || !Number.isSafeInteger(request.length) || request.length < 0) {
            return { error: { code: 'EINVAL' } };
          }
          // Small positional reads deliberately split the UTF-8 text across callbacks.
          return { data: file.bytes.subarray(offset, offset + Math.min(request.length, 7)) };
        }
        case 'close': return handles.delete(handle) ? {} : { error: { code: 'EBADF' } };
        default: return { error: { code: 'ENOTSUP' } };
      }
    },
  };
  return { filesystem, requests, handles };
}

async function observe(operation) {
  try {
    return { value: await operation() };
  } catch (error) {
    if (!(error instanceof Error)) throw error;
    return { error: { name: error.name, code: error.code, message: error.message } };
  }
}

async function interrupted(n, timeout) {
  const requests = [];
  const entered = Promise.withResolvers();
  const release = Promise.withResolvers();
  const controller = new AbortController();
  const filesystem = {
    nativeLocalPaths: true,
    async handler(error, request) {
      if (error) throw error;
      requests.push(trace(request));
      entered.resolve();
      return release.promise;
    },
  };
  const result = observe(() => n.grep({ path: note, pattern: 'signal', filesystem,
    ...(timeout ? { timeoutMs: 100 } : { signal: controller.signal }),
  }));
  let timer;
  const watchdog = new Promise(resolve => {
    timer = setTimeout(() => resolve({ watchdog: 'provider still blocked' }), 1500);
  });
  try {
    if (!timeout) {
      const first = await Promise.race([entered.promise.then(() => 'entered'), result, watchdog]);
      if (first !== 'entered') return { requests: requests.slice(), outcome: first };
      controller.abort();
    }
    return { outcome: await Promise.race([result, watchdog]), requests: requests.slice() };
  } finally {
    clearTimeout(timer);
    release.resolve(missing);
  }
}

export async function searchMount(n) {
  const listing = mount();
  const globCallbacks = [];
  const glob = await observe(() => n.glob({ path: root, pattern: '*.md',
    fileType: n.FileType.File, gitignore: false, filesystem: listing.filesystem,
  }, (error, match) => {
    if (error) throw error;
    globCallbacks.push(match);
  }));
  const content = mount();
  const grepCallbacks = [];
  const grep = await observe(() => n.grep({ path: note, pattern: 'α signal',
    gitignore: false, filesystem: content.filesystem,
  }, (error, match) => {
    if (error) throw error;
    grepCallbacks.push(match);
  }));
  return {
    glob: { result: glob, matches: globCallbacks, requests: listing.requests },
    grep: { result: grep, matches: grepCallbacks, requests: content.requests,
      openHandles: content.handles.size },
    cancelled: await interrupted(n, false),
    timedOut: await interrupted(n, true),
  };
}
