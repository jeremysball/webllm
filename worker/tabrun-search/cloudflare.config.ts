import { bindings, defineConfig } from 'cf/config';

export default defineConfig({
  worker: {
    name: 'tabrun-search',
    compatibilityDate: '2025-04-01',
    entrypoint: './index.ts',
    workersDev: true,
    env: {
      RATE_LIMITER: bindings.rateLimit({
        namespace: '1001',
        simple: { limit: 10, period: 60 },
      }),
    },
  },
});
