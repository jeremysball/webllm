import { build } from 'esbuild';

// Node strips types but cannot resolve a TypeScript file's './x.js' imports,
// so bundle the entry first and import the result from a data URL.
export async function loadTs(entry) {
  const { outputFiles } = await build({
    entryPoints: [new URL(`../../public/components/${entry}`, import.meta.url)
      .pathname],
    bundle: true, format: 'esm', platform: 'node', write: false,
  });
  const code = Buffer.from(outputFiles[0].text).toString('base64');
  return import(`data:text/javascript;base64,${code}`);
}
