import '@oh-my-pi/pi-natives';
import { fileURLToPath } from 'node:url';
import { nativeAddonStatus } from '../../node_modules/@oh-my-pi/pi-natives/native/loader-state.js';

const version = process.argv[2];
const status = nativeAddonStatus();
const expected = fileURLToPath(new URL(
  '../node_modules/@oh-my-pi/pi-natives-linux-x64/pi_natives.linux-x64.node', import.meta.url,
));
if (status?.path !== expected || status.stale || status.version !== version ||
    status.packageVersion !== version) {
  throw Error(`Wrong upstream native addon loaded: ${JSON.stringify(status)}`);
}
await import('./fixture.mjs');
await import('./platform-cjs-fixture.mjs');
