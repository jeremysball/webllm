import {openPackageStore} from './terminal-package-store.js';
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

export function openTerminalPackages(): Promise<TerminalPackages> {
  return openPackageStore('webllm-terminal-packages', [terminalRelease]);
}
