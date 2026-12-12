import * as api from '@oh-my-pi/pi-natives';
import * as clipboard from '@oh-my-pi/pi-natives/clipboard';
import * as desktop from '@oh-my-pi/pi-natives/desktop';
import * as paths from '@oh-my-pi/pi-natives/path';
import * as locks from '@oh-my-pi/pi-natives/sqlite-locks';
import * as vcs from '@oh-my-pi/pi-natives/vcs';
import { approval, highlight, terminal, tokenizer } from './core.mjs';
import { editing, filesystem, platform, search, shell } from './runtime.mjs';
import { inspection } from './inspect.mjs';
import { searchMount } from './search-mount.mjs';
import { platformFs } from './platform-fs.mjs';
import { nativeAlgorithms } from './native-algorithms.mjs';
import { nativeFilesystem } from './native-filesystem.mjs';
import { nativeGlobals } from './native-globals.mjs';
import { nativeIsolation } from './native-isolation.mjs';
import { nativeWorkspace } from './native-workspace.mjs';

const native = { ...api, ...clipboard, ...desktop, ...paths, ...locks, ...vcs };
const writeDestination = 'platform-fs-bun-write-destination';
const fixtures = {
  terminal, tokenizer, highlight, approval, editing, inspection,
  search, 'search-mount': searchMount, shell, filesystem, platform,
  'native-algorithms': nativeAlgorithms, 'native-filesystem': nativeFilesystem,
  'native-globals': nativeGlobals, 'native-isolation': nativeIsolation,
  'native-workspace': nativeWorkspace,
  [writeDestination]: platformFs[writeDestination],
  ...(Bun.version.endsWith('-browser') ? (await import('./browser-fixtures.mjs')).browserFixtures : {}),
};
const results = {};
for (const [id, fixture] of Object.entries(fixtures)) {
  try {
    results[id] = { observed: await fixture(native) };
  } catch (error) {
    results[id] = { failed: error?.stack ?? String(error) };
  }
}
process.stdout.write(`OMP_PARITY_OBSERVATIONS ${JSON.stringify(results)}\n`);
