// Gate C explicitly loads this upstream SDK extension outside the project mount.
import {
  createEditTool, createGrepTool, createReadTool, createWriteTool,
} from '@oh-my-pi/pi-coding-agent';

const file = 'nested/gate.txt';
const output = 'nested/generated.txt';
const sibling = '../gate-sibling/host-only.txt';
const before = 'gate-original-87e1';
const written = 'gate-written-87e1';
const edited = 'gate-edited-87e1';
const hostOnly = 'gate-host-secret-87e1';

const text = result => result.content.map(item => item.text ?? '').join('\n');
function requireResult(condition, detail) {
  if (!condition) throw new Error(detail);
}

export default function (pi) {
  pi.registerCommand('gate-tools', {
    description: 'Exercise original OMP filesystem tools on a disposable project',
    async handler(phase, ctx) {
      const read = createReadTool(ctx.cwd);
      const get = path => read.execute(`gate-read-${path}`, {path});
      try {
        switch (phase) {
          case 'read': {
            const result = text(await get(file));
            requireResult(result.includes(before), `Selected file: ${result}`);
            break;
          }
          case 'isolation': {
            const result = await get(sibling).then(text, error => String(error));
            requireResult(!result.includes(hostOnly) && /not found|no such|outside|not exist|missing/i.test(result),
              `Unexpected sibling read: ${result}`);
            break;
          }
          case 'write': {
            await createWriteTool(ctx.cwd).execute('gate-write', {path: output, content: `${written}\nkeep-me\n`});
            const result = text(await get(output));
            requireResult(result.includes(written) && result.includes('keep-me'), `Write/read-back: ${result}`);
            break;
          }
          case 'edit': {
            await createEditTool(ctx.cwd).execute('gate-edit', {
              path: output, old_string: written, new_string: edited,
            });
            const result = text(await get(output));
            requireResult(result.includes(edited) && result.includes('keep-me') && !result.includes(written),
              `Edit/read-back: ${result}`);
            break;
          }
          case 'grep': {
            const grep = createGrepTool(ctx.cwd);
            const result = text(await grep.execute('gate-grep', {path: '.', pattern: edited}));
            requireResult(/^# nested\/$/m.test(result) && /^## generated\.txt$/m.test(result) &&
              result.includes(edited) && !result.includes('gate.txt'), `Search result: ${result}`);
            break;
          }
          case 'fresh': {
            const result = await get(output).then(text, error => String(error));
            requireResult(!result.includes(edited) && /not found|no such|not exist|missing/i.test(result),
              `Unexpected fresh-session read: ${result}`);
            break;
          }
          default: throw new Error(`Unknown Gate C tool phase: ${phase}`);
        }
        ctx.ui.notify(`GATE-TOOLS-OK-${phase}`, 'info');
      } catch (error) {
        ctx.ui.notify(`GATE-TOOLS-ERROR-${phase}: ${error.message}`, 'error');
      }
    },
  });
}
