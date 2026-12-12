import {readFile, writeFile} from 'node:fs/promises';
import {parseArgs} from 'node:util';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';
import {build} from 'esbuild';

export async function buildBrowserFixture(projectRoot) {
  const source = await readFile(new URL('browser-fixture.js', import.meta.url), 'utf8');
  const {outputFiles: [fixture]} = await build({
    stdin: {contents: source, sourcefile: 'gate-c-browser-fixture.js', resolveDir: projectRoot},
    bundle: true, format: 'esm', platform: 'browser', write: false,
  });
  return fixture.text;
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  const {values} = parseArgs({options: {
    'project-root': {type: 'string'}, output: {type: 'string'},
  }});
  if (!values['project-root'] || !values.output) {
    throw new Error('Usage: browser-fixture.mjs --project-root <staged> --output <file>');
  }
  await writeFile(values.output, await buildBrowserFixture(resolve(values['project-root'])));
}
