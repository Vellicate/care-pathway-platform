import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain } from '@care-pathway/audit';
import {
  PostgresAuditStore, PostgresDirectory, PostgresSessionStore, SYNTHETIC_TENANT_A, SYNTHETIC_TENANT_B, SYNTHETIC_USERS,
  migrate, provisionAppRole, seedSynthetic,
} from '@care-pathway/adapters-postgres';
import { loadConfig } from '@care-pathway/config';
import { SessionService } from '@care-pathway/sessions';
import { createApp } from '../src/server.js';
import type { ApiServices } from '../src/services.js';
import { createTestDb, type TestDb } from '../../../packages/adapters-postgres/test/support.js';

// The real routes, over real HTTP, on the real database: sessions, roles and audit all inside row-level security.
const SECRET = 'D'.repeat(32);
const ADMIN_A = SYNTHETIC_USERS.find((u) => u.role === 'administrator' && u.tenantId === SYNTHETIC_TENANT_A)!;
const AUTHOR_A = SYNTHETIC_USERS.find((u) => u.role === 'author')!;
const ADMIN_B = SYNTHETIC_USERS.find((u) => u.tenantId === SYNTHETIC_TENANT_B)!;

let db: TestDb; let base = ''; let closeServer: () => Promise<void>;
const ctxFor = (tenantId: string) => ({ tenantId, dataMode: 'synthetic' as const, appRole: 'care_app' });

beforeAll(async () => {
  db = await createTestDb();
  await provisionAppRole(db.pool); await migrate(db.pool); await seedSynthetic(db.pool, 'care_app');
  const auditStore = new PostgresAuditStore(db.pool);
  const services: ApiServices = {
    sessions: new SessionService(new PostgresSessionStore(db.pool, 'synthetic', 'care_app')),
    directory: new PostgresDirectory(db.pool, 'synthetic', 'care_app'),
    audit: {
      append: (t, i) => auditStore.append(ctxFor(t), i),
      recent: async (t, limit) => { const all = await auditStore.events(ctxFor(t)); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; },
    },
    testLoginSecret: SECRET,
  };
  const server = createApp(loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET }), new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeServer = () => new Promise<void>((r) => server.close(() => r()));
});
afterAll(async () => { await closeServer(); await db.drop(); });

async function call(method: string, path: string, opts: { token?: string; body?: unknown; secret?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  if (opts.secret) headers['x-test-login-secret'] = opts.secret;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${base}${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const login = async (t: string, u: string) => (await call('POST', '/v0/test/login', { secret: SECRET, body: { tenantId: t, userId: u } })).json['accessToken'] as string;

describe('protected routes on PostgreSQL', () => {
  it('signs in a seeded synthetic user and shows their role', async () => {
    const token = await login(SYNTHETIC_TENANT_A, AUTHOR_A.id);
    const me = await call('GET', '/v0/me', { token });
    expect(me.status).toBe(200);
    expect(me.json).toMatchObject({ userId: AUTHOR_A.id, roles: ['author'], synthetic: true });
  });

  it('refuses a user who belongs to another tenant, and a forged tenant prefix', async () => {
    expect((await call('POST', '/v0/test/login', { secret: SECRET, body: { tenantId: SYNTHETIC_TENANT_B, userId: ADMIN_A.id } })).status).toBe(401);
    const token = await login(SYNTHETIC_TENANT_A, ADMIN_A.id);
    expect((await call('GET', '/v0/me', { token: `${SYNTHETIC_TENANT_B}.${token.split('.')[1]}` })).status).toBe(401);
  });

  it('refuses a role grant before step-up, allows it after, stores it, and audits both', async () => {
    const token = await login(SYNTHETIC_TENANT_A, ADMIN_A.id);
    expect((await call('POST', '/v0/admin/roles', { token, body: { userId: AUTHOR_A.id, role: 'specialty_reviewer' } })).status).toBe(403);
    expect((await call('POST', '/v0/test/step-up', { token })).status).toBe(200);
    expect((await call('POST', '/v0/admin/roles', { token, body: { userId: AUTHOR_A.id, role: 'specialty_reviewer' } })).status).toBe(200);
    const author = await login(SYNTHETIC_TENANT_A, AUTHOR_A.id);
    expect((await call('GET', '/v0/me', { token: author })).json['roles']).toEqual(['author', 'specialty_reviewer']);
    const audit = await call('GET', '/v0/audit?limit=200', { token });
    expect(audit.status).toBe(200);
    expect(audit.json['chainOk']).toBe(true);
    const actions = audit.json['events'].map((e: any) => e.action);
    expect(actions).toContain('policy.denied');
    expect(actions).toContain('role.granted');
    expect(actions).toContain('auth.test_login');
  });

  it('keeps each tenant\'s audit log to itself, and the author cannot read the log', async () => {
    const tokenB = await login(SYNTHETIC_TENANT_B, ADMIN_B.id);
    const b = await call('GET', '/v0/audit?limit=200', { token: tokenB });
    expect(b.status).toBe(200);
    expect(b.json['events'].some((e: any) => e.actorId === ADMIN_A.id || e.actorId === AUTHOR_A.id)).toBe(false);
    const author = await login(SYNTHETIC_TENANT_A, AUTHOR_A.id);
    expect((await call('GET', '/v0/audit', { token: author })).status).toBe(403);
  });
});
