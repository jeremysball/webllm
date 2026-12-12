import { writeFileSync } from 'node:fs';

export const observations = {};
async function observe(key, action) {
  try { observations[key] = { ok: true, value: await action() }; }
  catch (error) {
    observations[key] = { ok: false, name: error.name, code: error.code ?? null, message: String(error.message) };
  }
}
await observe('bun-module', async () => { const mod = await import('bun'); return { shell: typeof mod.$, plugin: typeof mod.plugin }; });
await observe('shell-global', async () => (await Bun.$`echo cjs-probe`.text()).trim());
await observe('shell-module', async () => { const mod = await import('bun'); return (await mod.$`echo cjs-probe`.text()).trim(); });
await observe('version', () => ({ version: Bun.version, dynamicMatches: Bun['version'] === Bun.version }));
await observe('argv', () => ({ array: Array.isArray(Bun.argv), entry: typeof Bun.argv[1] }));
await observe('env', () => ({ home: Bun.env.HOME, object: typeof Bun.env }));
await observe('gc', () => { Bun.gc(false); return 'returned'; });
await observe('main', () => ({ main: Bun.main, type: typeof Bun.main }));
writeFileSync('cjs-parity.cjs', 'exports.answer = 42; module.exports.folder = __dirname; module.exports.shared = exports === module.exports;');
await observe('resolve', () => Bun.resolveSync('./cjs-parity.cjs', process.cwd()));
await observe('stdio', async () => {
  await Bun.stdout.write('CJS_STDOUT_PROBE\n');
  await Bun.stderr.write('CJS_STDERR_PROBE\n');
  return { stdin: typeof Bun.stdin?.stream, stdout: typeof Bun.stdout?.write, stderr: typeof Bun.stderr?.write };
});
await observe('cjs', () => {
  const value = import.meta.require(process.cwd() + '/cjs-parity.cjs');
  return { answer: value.answer, folder: value.folder, shared: value.shared };
});
await observe('plugin', async () => {
  const mod = await import('bun');
  if (mod.plugin !== Bun.plugin) throw Error('bun plugin export differs from global');
  const name = 'platform-cjs-virtual';
  Bun['plugin']({ name: 'platform-cjs', setup(build) {
    build.onResolve({ filter: /^platform-cjs-virtual$/ }, () => ({ path: name, namespace: 'platform-cjs' }));
    build.onLoad({ filter: /.*/, namespace: 'platform-cjs' }, () => ({ contents: 'export default 42', loader: 'js' }));
  }});
  return (await import(name)).default;
});
await observe('serve', async () => {
  const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch() { return new Response('cjs-serve'); } });
  try { return { response: await (await fetch(server.url)).text() }; }
  finally { server.stop(true); }
});
console.log('PLATFORM_CJS ' + JSON.stringify(observations));
