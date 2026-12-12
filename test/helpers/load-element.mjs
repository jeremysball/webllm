import { build } from 'esbuild';

// Lit and Web Awesome expect a browser. The element under test only needs a
// class to construct, so the Web Awesome side effect imports are emptied and
// customElements.define is a no-op.
const emptyWebAwesome = {
  name: 'empty-web-awesome',
  setup(builder) {
    builder.onResolve({ filter: /^@awesome\.me\// }, ({ path }) => ({
      path, namespace: 'empty',
    }));
    builder.onLoad({ filter: /.*/, namespace: 'empty' }, () => ({
      contents: '', loader: 'js',
    }));
  },
};

export async function loadElement(entry) {
  const { outputFiles } = await build({
    entryPoints: [new URL(`../../public/components/${entry}`, import.meta.url)
      .pathname],
    bundle: true, format: 'esm', platform: 'node', write: false,
    plugins: [emptyWebAwesome],
    banner: { js: 'globalThis.customElements ??= { define() {} };' },
  });
  const code = Buffer.from(outputFiles[0].text).toString('base64');
  return import(`data:text/javascript;base64,${code}`);
}
