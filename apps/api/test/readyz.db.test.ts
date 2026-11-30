import { randomBytes } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog } from '@care-pathway/audit';
import { checkDatabase, createPool, migrate, provisionAppLogin, provisionAppRole } from '@care-pathway/adapters-postgres';
import { loadConfig } from '@care-pathway/config';
import { createApp } from '../src/server.js';
import { createTestDb, requireDb, type TestDb } from '../../../packages/adapters-postgres/test/support.js';

// The real service, the real database, over real HTTP: a superuser login is NOT ready; the application login is.
const LOGIN = 'care_app_login_api';
let db: TestDb;
let appUrl = '';
const pools: Pool[] = [];

beforeAll(async () => {
  db = await createTestDb();
  const pw = randomBytes(24).toString('hex');
  await provisionAppRole(db.pool); await migrate(db.pool); await provisionAppLogin(db.pool, { login: LOGIN, password: pw });
  const u = new URL(requireDb()); u.username = LOGIN; u.password = pw; u.pathname = `/${db.name}`;
  appUrl = u.toString();
});
afterAll(async () => {
  await Promise.all(pools.map((p) => p.end().catch(() => undefined)));
  await db.drop();
  const a = new Pool({ connectionString: requireDb(), max: 1 });
  await a.query(`DROP ROLE IF EXISTS ${LOGIN}`).catch(() => undefined);
  await a.end();
});

async function readyz(pool: Pool) {
  const config = loadConfig({ APP_ENV: 'test', DATABASE_URL: 'postgresql://configured/x' });
  const server = createApp(config, new InMemoryAuditLog(), () => checkDatabase(pool));
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/readyz`);
  const body = (await res.json()) as { status: string; database: { status: string; reason?: string } };
  await new Promise<void>((r) => server.close(() => r()));
  return { code: res.status, body };
}

describe('readiness against a real database', () => {
  it('is ready (200) with the application login', async () => {
    const appPool = createPool(appUrl, 2);
    pools.push(appPool);
    const r = await readyz(appPool);
    expect(r.code).toBe(200);
    expect(r.body.database).toEqual({ status: 'ok' });
  });
  it('is NOT ready (503) when connected as a superuser, with only a reason code in the response', async () => {
    const r = await readyz(db.pool);
    expect(r.code).toBe(503);
    expect(r.body.database).toEqual({ status: 'degraded', reason: 'database_user_too_privileged' });
    expect(JSON.stringify(r.body)).not.toMatch(/postgres|password|127\.0\.0\.1/i);
  });
});
