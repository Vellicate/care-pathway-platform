// Bundles the API into one file for deployment.
// The database library is CommonJS; a small shim lets it load inside the ES-module bundle.
import { build } from 'esbuild';

await build({
  entryPoints: ['apps/api/src/main.ts'],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node22',
  outfile: 'apps/api/dist/main.mjs',
  external: ['pg-native'], // optional native driver; not used
  banner: { js: "import { createRequire as __createRequire } from 'node:module'; const require = __createRequire(import.meta.url);" },
  logLevel: 'info',
});
