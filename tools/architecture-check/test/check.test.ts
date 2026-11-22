import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { checkRepo, extractSpecifiers } from '../check.js';

function repo(files: Record<string, string>): string {
  const root = mkdtempSync(join(tmpdir(), 'arch-'));
  for (const [path, content] of Object.entries(files)) {
    const full = join(root, path);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return root;
}

describe('architecture check', () => {
  it('extracts specifiers from every import form', () => {
    const src = ["import a from 'x';", "import type { B } from '@scope/y';", "import 'side-effect';", "const c = await import('dyn');", "const d = require('cjs');", "export * from './local.js';"].join('\n');
    expect(extractSpecifiers(src).map((s) => s.specifier)).toEqual(['x', '@scope/y', 'side-effect', 'dyn', 'cjs', './local.js']);
  });

  it('passes clean code: relative, node: and workspace imports', () => {
    const root = repo({
      'packages/domain/src/a.ts': "import { x } from './b.js'; import { createHash } from 'node:crypto'; import { y } from '@care-pathway/ports';",
      'apps/api/src/main.ts': "import { z } from '@care-pathway/config';",
    });
    expect(checkRepo(root)).toEqual([]);
  });

  it('R1: refuses a vendor SDK in business code but allows it inside an adapter package', () => {
    const root = repo({
      'packages/domain/src/a.ts': "import { S3Client } from '@aws-sdk/client-s3';",
      'packages/adapters-aws/src/s3.ts': "import { S3Client } from '@aws-sdk/client-s3'; import pg from 'pg';",
    });
    const v = checkRepo(root);
    expect(v).toHaveLength(1);
    expect(v[0]).toMatchObject({ rule: 'R1 vendor-sdk', file: join('packages', 'domain', 'src', 'a.ts') });
  });

  it('R2: refuses an unlisted third-party dependency and accepts it once allowlisted', () => {
    const files = { 'apps/api/src/main.ts': "import express from 'express';" };
    expect(checkRepo(repo(files)).map((x) => x.rule)).toEqual(['R2 third-party']);
    const root = repo({ ...files, '.architecture.json': JSON.stringify({ allowedThirdParty: ['express'] }) });
    expect(checkRepo(root)).toEqual([]);
  });

  it('R3: packages must not import from apps', () => {
    const root = repo({ 'packages/domain/src/a.ts': "import { app } from '../../../apps/api/src/server.js'; import q from '@care-pathway/api';" });
    expect(checkRepo(root).map((x) => x.rule)).toEqual(['R3 layering', 'R3 layering']);
  });

  it('ignores test folders so tests may use test tooling', () => {
    const root = repo({ 'packages/domain/test/a.test.ts': "import { it } from 'vitest';" });
    expect(checkRepo(root)).toEqual([]);
  });
});
