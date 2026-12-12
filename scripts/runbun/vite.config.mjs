import upstream from './vite.config.ts';

// Keep the upstream worker, hosting, packaging and alias plugins. These three
// plugins concern only the playground or a separate VM, not the OMP frame.
const disabled = ['examples-submodule', 'configure-dist', 'unkernel-images'];

export default async function ompConfig(env) {
  if (typeof upstream !== 'function') {
    throw Error('Run Bun config: expected an upstream config factory');
  }
  const config = await upstream(env);
  const { plugins, build } = config;
  if (!Array.isArray(plugins) || !build?.rollupOptions?.input) {
    throw Error('Run Bun config: expected plugins and rollup input');
  }
  for (const name of ['service-worker', 'third-party-licenses', ...disabled]) {
    const count = plugins.filter(plugin => plugin?.name === name).length;
    if (count !== 1) throw Error(`Run Bun config: expected one ${name}; found ${count}`);
  }
  return {
    ...config,
    plugins: plugins.filter(plugin => !disabled.includes(plugin?.name)),
    publicDir: 'omp-runtime-public',
    build: {
      ...build,
      rollupOptions: { ...build.rollupOptions, input: { index: 'index.html' } },
    },
  };
}
