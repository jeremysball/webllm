import { defineConfig } from 'eslint/config';
import tseslint from 'typescript-eslint';

export default defineConfig([
  {
    files: [
      'public/components/**/*.ts',
      'public/pwa.ts',
      'worker/tabrun-search/**/*.ts',
    ],
    extends: [tseslint.configs.strictTypeChecked],
    languageOptions: { parserOptions: { project: ['./tsconfig.json', './public/components/omp-native/tsconfig.json'] } },
    rules: {
      '@typescript-eslint/explicit-module-boundary-types': 'error',
      '@typescript-eslint/consistent-type-imports': 'error',
      '@typescript-eslint/no-explicit-any': 'error',
      '@typescript-eslint/no-unsafe-type-assertion': 'error',
      '@typescript-eslint/ban-ts-comment': ['error', {
        'ts-check': false, 'ts-ignore': true, 'ts-expect-error': true, 'ts-nocheck': true,
      }],
    },
  },
]);
