import { browserCapabilityModule } from '../../../omp-cli/module-map.mjs';
import { nativePinnedCallers } from './native-isolation-callers.mjs';

export function nativeShellCallers(sourceRoot) {
  return nativePinnedCallers(sourceRoot, {
    alias: 'parity:native-shell-callers',
    selections: [
      ['coding-agent/src/daemon/protocol.ts', { variables: ['DAEMON_DIR_ENV', 'DAEMON_TCP_ENV'] }],
      ['coding-agent/src/daemon/paths.ts', {
        functions: ['daemonDir', 'daemonEndpoint', 'daemonTokenPath', 'daemonTcpAddress'],
        imports: { '@oh-my-pi/pi-natives': ['ipcEndpoint'] }, namespaces: { 'node:path': 'path' },
      }],
      ['coding-agent/src/daemon/client.ts', {
        classes: ['DaemonConnection'],
        functions: ['daemonClient', 'probeDaemon', 'readOrCreateToken', 'readToken', 'dial'],
        variables: ['shared', 'DIAL_TIMEOUT_MS', 'START_TIMEOUT_MS', 'RECONNECT_MIN_MS', 'UPGRADE_RETRY_MIN_MS'],
        imports: {
          [browserCapabilityModule]: ['requireNativeCapability'],
          '@oh-my-pi/pi-natives': ['IpcConnection'],
        },
        namespaces: { 'node:fs/promises': 'fs' },
      }],
    ],
  });
}
