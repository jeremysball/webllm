import {openPackageStore} from './terminal-package-store.js';
import {stageFailure} from './terminal-install-failure.js';
import type {PackagePin} from './terminal-package-archive.js';
import type {TerminalPackages} from './terminal-package-store.js';

export type {TerminalAsset} from './terminal-package-archive.js';
export type {
  InstalledTerminalPackage, TerminalPackages,
} from './terminal-package-store.js';

// WebLLM-terminal-omp-read-1.zip; see the copied fixtures for provenance.
export const terminalRelease: PackagePin = {
  version: 'omp-read-1',
  archiveBytes: 186_199_935,
  archiveSha256:
    '122e3455f0346ad2ffe62af5eca50335b3be042e65e3fce28a8482e13d9d0a15',
  files: {
    'libv86.mjs': {
      bytes: 381_733,
      sha256:
        '443d8bea59edb13fa701eb9f13bdc1e78a85925b75c005723c95ce5a4245d262',
    },
    'v86.wasm': {
      bytes: 3_158_226,
      sha256:
        'fc9e655c68eaf8aed50ccf987897bfb211ae793832b498a6d9c6a4733618ad2b',
    },
    'seabios.bin': {
      bytes: 131_072,
      sha256:
        '73e3f359102e3a9982c35fce98eb7cd08f18303ac7f1ba6ebfbe6cdc1c244d98',
    },
    'vgabios.bin': {
      bytes: 36_352,
      sha256:
        'a4bc0d80cc3ca028c73dafa8fee396b8d054ce87ebd8abfbd31b06b437607880',
    },
    'linux': {
      bytes: 12_171_200,
      sha256:
        '14159c607ad9762133db41e479dafecde1d6a5fe715a8d65d292a3262e4b6bed',
    },
    'omp-private.initrd.gz': {
      bytes: 169_423_045,
      sha256:
        'c95ce6fb44d5689dd4dd35d04940e940a5151094f4ba55532a59b9670927a802',
    },
    'NOTICES.txt': {
      bytes: 890_653,
      sha256:
        'ecdb2f5d7c96d7e81955db2b18a59bf54cfe19797274ccccabd002d7b8fe263c',
    },
    'terminal-layer.gz': {
      bytes: 4_670,
      sha256:
        '4b5f6c05202e3256d7ef404f682e9be8723418bdcab845f483699d5d10db245c',
    },
  },
};

export interface TerminalReleaseInfo {
  readonly version: string;
  readonly summary: string;
  readonly changes: readonly string[];
  readonly archiveBytes: number;
  readonly downloadable: boolean;
}

// One entry per published Terminal release. The pin above stays the
// verification source of truth for omp-read-1; this catalog only
// describes releases to the user.
export const terminalReleases: readonly TerminalReleaseInfo[] = [
  {
    version: terminalRelease.version,
    summary: 'Linux shell with the v86 emulator and kernel, BusyBox ' +
      'applets, the embedded OMP binary, terminal layer and notices.',
    changes: ['First packaged Terminal release.'],
    archiveBytes: terminalRelease.archiveBytes,
    downloadable: true,
  },
];

const repo = 'https://raw.githubusercontent.com/jeremysball/' +
  'webllm-terminal-assets/';
const directory = '/runtime/omp-read-1/';
export const terminalArchiveUrl = repo + 'refs/heads/main' + directory +
  'distribution.json';
const partBytes = 8_388_608;
const rangeBytes = 4_194_304;
const partHashes = [
  '55f3eaac39dc336c39fc80c5360528d8fa9650a2f825f198574d0cfab708ae12',
  '2d476ff6a8a500d6a74436e25bcd04b15488ee9266eca7062d25f1901f2a30f7',
  '59b7cdd94d9833018fe5b6b0d14bbd5ac42aa91742b4eb7b8ee0b02108e7c1f1',
  '064ee4529f601e9fa698b25a294758acc10db88868b1981219db4cceea8a5976',
  '85a2d48e0855bc4cf3fed3af105782222723bd7545870cc5cbb8d18de4eafa60',
  '1d33b6fdc2b9d5b88e463e71f47caaa1ff0fce0862c2af98f065251c2d12bdc6',
  '967b247f7db112db34471a3ea59cf34f073fc54a256ba850e28a071d7e1b1861',
  'a17d1567b9b05511e1c6bedb2bf78a607a45416dcc2eb326758aa97b706fbfeb',
  '3cd452eca5764b80b73c718c623cc7762d39c729a4ae2efe07ec17eb7c9eb1d8',
  'd1b4feaab8a56d9d7d39a326fd081b26d9686f1245e1557cbbaf8d2ab4d47a6f',
  '78e32d9e9faae666a6465d37564cb2a836d5fd2b5abd3f0a581ee41d90f8ef11',
  'bd0dd5949f634a92a68532d2d47a1c42a01e07f40903b91fa387770b0cbc4038',
  'e0cde6c3c55a6c9bc86eb3c2ab3290c206bb2eb3eb486fe3725b446bc51e1e96',
  '95d1e4268de802d5eb32362fd22affc2d0c22cd1ca57792983ba05a0c6733aff',
  '6c6be71b0107ad377044254bfd87f86a80c8b82c5da310f2dc4acdd6a66a24d1',
  'f5671eae66234bfb256aec41d301e9d54ba32426ae04c5af38e9d2517278cc5e',
  'e1d777708da47324b5038d8749ed7cc305e2640999fe26eb0f45c2bef8e6a552',
  'c4272a7c1d37c749fd1f67b22acacf89a3f5cae9f5f0a62b183a1cb9dae4d923',
  '72d1533f8690ac095c3a6c97e2f30d3ae976746f78768744e774a146a52b4496',
  '12ddc45a83d18f787b8e85eaa95ef19cd556a012b12aba21df64915174ba3073',
  'af232ce3d9692c9345af44e3be2eef05616c12e1995c15d1a1349d593681ebf0',
  '03721fa513cf881a97cd268730b62b6877f6f4beb8109de8c9f7681e81c745ea',
  '894bdd5a3a1f7392f29eabad0cd5ac57fb6d6ed24f20ab941eca33b33c9db86d',
];

async function readRaw(
  url: string, limit: number, signal: AbortSignal,
  request: typeof fetch,
  range?: {start: number; end: number; total: number},
): Promise<Uint8Array<ArrayBuffer>> {
  signal.throwIfAborted();
  const response = await request(url, {
    mode: 'cors', credentials: 'omit', redirect: 'error',
    referrerPolicy: 'no-referrer', cache: 'no-store', signal,
    ...(range ? {headers: {
      Range: `bytes=${String(range.start)}-${String(range.end)}`,
    }} : {}),
  });
  const body = response.body;
  if (response.status !== (range ? 206 : 200) || !body) {
    void body?.cancel().catch(() => {});
    throw new Error(
      `Terminal download failed (HTTP ${String(response.status)}).`);
  }

  const actual = response.headers.get('Content-Range');
  const expectedRange = range ? `bytes ${String(range.start)}-` +
    `${String(range.end)}/${String(range.total)}` : '';
  if (range && actual !== null && actual !== expectedRange) {
    void body.cancel().catch(() => {});
    throw new Error('Terminal received an unexpected byte range.');
  }
  const reader = body.getReader();
  const bytes = new Uint8Array(limit);
  let received = 0;
  try {
    for (;;) {
      const chunk = await reader.read();
      signal.throwIfAborted();
      if (chunk.done) break;
      if (received + chunk.value.byteLength > limit) {
        throw new Error('Terminal download exceeds the pinned size.');
      }
      bytes.set(chunk.value, received);
      received += chunk.value.byteLength;

    }
    if (range && received !== limit) {
      throw new TypeError('Terminal range ended before the pinned size.');
    }
    return bytes.subarray(0, received);
  } catch (error: unknown) {
    void reader.cancel().catch(() => {});
    throw error;
  } finally {
    reader.releaseLock();
  }
}

const parseJson: (text: string) => unknown = JSON.parse;

function distributionCommit(value: unknown): string {
  const commit = value && typeof value === 'object' && 'commit' in value
    ? value.commit : undefined;
  if (typeof commit !== 'string' || !/^[a-f0-9]{40}$/.test(commit)) {
    throw new Error('Terminal distribution index has no valid pinned commit.');
  }
  return commit;
}

export async function downloadTerminalArchive(
  url: string, archiveBytes: number, signal: AbortSignal,
  progress: (received: number) => void, request: typeof fetch = fetch,
): Promise<Blob> {
  if (url !== terminalArchiveUrl ||
      archiveBytes !== terminalRelease.archiveBytes) {
    throw new Error('Terminal package download URL or size is not allowed.');
  }
  let commit: string;
  try {
    const index = await readRaw(url, 8192, signal, request);
    commit = distributionCommit(parseJson(new TextDecoder().decode(index)));
  } catch (error: unknown) {
    signal.throwIfAborted();
    throw stageFailure('fetch', error);
  }
  const parts: Uint8Array<ArrayBuffer>[] = [];
  let total = 0;
  for (const [i, hash] of partHashes.entries()) {
    const name = 'part-' + String(i).padStart(2, '0');
    const size = Math.min(archiveBytes - total, partBytes);
    const part = new Uint8Array(size);
    for (let start = 0; start < size; start += rangeBytes) {
      const end = Math.min(size, start + rangeBytes) - 1;
      for (let attempt = 0; ; attempt++) {
        const attemptSignal = AbortSignal.any(
          [signal, AbortSignal.timeout(30_000)]);
        try {
          const bytes = await readRaw(repo + commit + directory + name,
            end - start + 1, attemptSignal, request, {start, end, total: size});
          part.set(bytes, start);
          break;
        } catch (error: unknown) {
          signal.throwIfAborted();
          if (attempt >= 2 || (!(error instanceof TypeError) &&
              !attemptSignal.aborted)) throw stageFailure('fetch', error);
        }
      }
      progress(total + end + 1);
    }
    const digest = await crypto.subtle.digest('SHA-256', part);
    const hex = Array.from(new Uint8Array(digest), n =>
      n.toString(16).padStart(2, '0')).join('');
    signal.throwIfAborted();
    if (hex !== hash) {
      throw stageFailure('hash',
        new Error(`Terminal ZIP ${name} failed its SHA-256.`));
    }
    parts.push(part);
    total += size;
  }
  if (total !== archiveBytes) throw new Error('Terminal ZIP size mismatch.');
  // The shared installer checks whole-archive SHA-256 and every member pin.
  return new Blob(parts);
}

export function openTerminalPackages(): Promise<TerminalPackages> {
  return openPackageStore(
    'webllm-terminal-packages', [terminalRelease], terminalRelease.version,
  );
}
