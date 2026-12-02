// Bundles the API and the importer's sandboxed worker for deployment.
// The database library is CommonJS; a small shim lets it load inside the ES-module bundle.
import { build } from 'esbuild';

await build({
  entryPoints: { main: 'apps/api/src/main.ts', 'intake-worker': 'packages/zip-intake/src/worker.ts' },
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outdir: 'apps/api/dist',
  outExtension: { '.js': '.mjs' },
  external: ['pg-native'], // optional native driver; not used
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'info',
});
