import * as fs from 'node:fs';
import { observe } from './runtime.mjs';

export async function shellContract(n) {
  const cwd = process.cwd();
  const path = 'shell-contract.txt';
  const overwrite = `echo overwritten > ${path}`;
  const unanalyzable = `${overwrite}; cat <<EOF\n$(\nEOF\n`;
  const session = new n.Shell();
  const supported = await session.run({ cwd, command: `echo original > ${path}` });
  const read = () => fs.readFileSync(path, 'utf8');
  const analysis = n.analyzeBashApproval(unanalyzable, 'bash');
  const blocked = async run => ({ outcome: await observe(run), disk: read() });
  const observed = {
    supported: { exitCode: supported.exitCode, disk: read() },
    analysis: { valid: analysis.valid, restrictionIncomplete: analysis.restrictionIncomplete },
    gitGuard: await blocked(() => session.run({ cwd, command: overwrite, env: { PI_GIT_GUARD: '1' } })),
    shellProfile: await blocked(() => new n.Shell({ snapshotPath: 'host-profile.shell' })
      .run({ cwd, command: overwrite })),
    incompleteApproval: await blocked(() => session.run({ cwd, command: unanalyzable })),
  };

  const original = 'original\n';
  const rejection = message => ({ outcome: { error: { name: 'Error', message } }, disk: original });
  const expected = {
    supported: { exitCode: 0, disk: original },
    analysis: { valid: true, restrictionIncomplete: true },
    gitGuard: rejection('Git guard cannot be enforced by Run Bun; command not executed'),
    shellProfile: rejection('Host shell profiles and OS shell sessions are unavailable in the browser'),
    incompleteApproval: rejection('Browser shell command could not be completely analyzed as Bash; not executed'),
  };
  for (const [key, expectation] of Object.entries(expected)) {
    const actual = observed[key];
    if (JSON.stringify(actual) !== JSON.stringify(expectation)) {
      throw new Error(`Browser shell ${key}: expected ${JSON.stringify(expectation)}, observed ${JSON.stringify(actual)}`);
    }
  }
  return observed;
}
