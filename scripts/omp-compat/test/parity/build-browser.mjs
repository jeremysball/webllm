import { join } from 'node:path';
import { browserPlatformPlugin } from '../../../omp-cli/platform.mjs';
import { nativeIsolationCallers } from './native-isolation-callers.mjs';
import { networkCallers } from './network-callers.mjs';
import { nativeDesktopCallers } from './native-desktop-callers.mjs';
import { nativeAlgorithmsCallers } from './native-algorithms-callers.mjs';
import { nativeShellCallers } from './native-shell-callers.mjs';

const [scratch, project] = process.argv.slice(2);
const result = await Bun.build({
  entrypoints: [join(scratch, 'fixtures', 'fixture.mjs')],
  target: 'bun',
  format: 'esm',
  // Probe adapters are candidate input. Bun must not execute their macros in
  // the verifier; only Chromium runs candidate code.
  macros: false,
  plugins: [
    browserPlatformPlugin(scratch, project),
    nativeIsolationCallers(scratch),
    networkCallers(scratch),
    nativeDesktopCallers(scratch),
    nativeAlgorithmsCallers(scratch),
    nativeShellCallers(scratch),
  ],
});
if (!result.success) throw new AggregateError(result.logs, 'Could not bundle Gate B browser fixture');
if (result.outputs.length !== 1) throw Error('Expected one browser fixture bundle');
process.stdout.write(await result.outputs[0].text());
