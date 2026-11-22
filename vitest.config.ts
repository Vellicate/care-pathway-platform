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
    },
  },
  test: {
    include: ['packages/*/test/**/*.test.ts', 'apps/*/test/**/*.test.ts', 'tools/*/test/**/*.test.ts'],
    environment: 'node',
  },
});
