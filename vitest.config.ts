import { defineConfig } from 'vitest/config';
import { fileURLToPath } from 'node:url';

const p = (x: string) => fileURLToPath(new URL(x, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@care-pathway/ports': p('./packages/ports/src/index.ts'),
      '@care-pathway/audit': p('./packages/audit/src/index.ts'),
      '@care-pathway/package-lifecycle': p('./packages/package-lifecycle/src/index.ts'),
      '@care-pathway/config': p('./packages/config/src/index.ts'),
      '@care-pathway/policy': p('./packages/policy/src/index.ts'),
      '@care-pathway/sessions': p('./packages/sessions/src/index.ts'),
      '@care-pathway/clinical-record': p('./packages/clinical-record/src/index.ts'),
      '@care-pathway/zip-intake': p('./packages/zip-intake/src/index.ts'),
      '@care-pathway/imports': p('./packages/imports/src/index.ts'),
      '@care-pathway/rules': p('./packages/rules/src/index.ts'),
      '@care-pathway/adapters-postgres': p('./packages/adapters-postgres/src/index.ts'),
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tools/*/test/**/*.test.ts'],
    environment: 'node',
    // Tests that start real processes or databases can be slow on a busy CI machine; the default 5 seconds is too tight.
    testTimeout: 30_000,
    hookTimeout: 60_000,
    // Database tests share cluster-level roles, so test files run one at a time.
    fileParallelism: false,
  },
});
