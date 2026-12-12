import { shellContract } from './shell-contract.mjs';
import { unsupported } from './unsupported.mjs';
import { platformGlobals } from './platform-globals.mjs';
import { platformFs } from './platform-fs.mjs';
import { platformNetwork } from './platform-network.mjs';
import { nativeAlgorithmsUnavailable } from './native-algorithms.mjs';
import { nativeFilesystemLimits } from './native-filesystem.mjs';
import { nativeShell } from './native-shell.mjs';
import { nativeUnavailable } from './native-unavailable.mjs';
import { nativeGlobalsUnavailable } from './native-globals.mjs';
import { nativeIsolationUnavailable } from './native-isolation.mjs';
import { nativeWorkspaceUnavailable } from './native-workspace.mjs';
import { platformOs } from './platform-os.mjs';

const { 'platform-fs-bun-write-destination': sharedFs, ...browserFs } = platformFs;
export const browserFixtures = {
  'shell-contract': shellContract,
  unsupported,
  'platform-globals': platformGlobals,
  'platform-network': platformNetwork,
  'platform-os': platformOs,
  ...browserFs,
  'native-algorithms-unavailable': nativeAlgorithmsUnavailable,
  'native-filesystem-limits': nativeFilesystemLimits,
  'native-shell': nativeShell,
  'native-unavailable': nativeUnavailable,
  'native-globals-unavailable': nativeGlobalsUnavailable,
  'native-workspace-unavailable': nativeWorkspaceUnavailable,
  'native-isolation-unavailable': nativeIsolationUnavailable,
};
