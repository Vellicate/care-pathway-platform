import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain } from '@care-pathway/audit';
import {
  PostgresAuditStore, PostgresDirectory, PostgresRecordStore, PostgresSessionStore, SYNTHETIC_TENANT_A, SYNTHETIC_TENANT_B, SYNTHETIC_USERS,
  migrate, provisionAppRole, seedSynthetic,
} from '@care-pathway/adapters-postgres';
import { loadConfig } from '@care-pathway/config';
import { SessionService } from '@care-pathway/sessions';
import { createApp } from '../src/server.js';
import type { ApiServices } from '../src/services.js';
import { createTestDb, type TestDb } from '../../../packages/adapters-postgres/test/support.js';

// Real routes, real HTTP, real database: the synthetic visit with records in PostgreSQL under row-level security.
const SECRET = 'P'.repeat(32);
const user = (role: string, tenant = SYNTHETIC_TENANT_A) => SYNTHETIC_USERS.find((u) => u.role === role && u.tenantId === tenant)!;
const CLINICIAN = user('clinician'); const NURSE = user('nurse'); const ADMIN_B = user('administrator', SYNTHETIC_TENANT_B);

let db: TestDb; let base = ''; let closeServer: () => Promise<void>;
const ctxFor = (tenantId: string) => ({ tenantId, dataMode: 'synthetic' as const, appRole: 'care_app' });

beforeAll(async () => {
  db = await createTestDb();
  await provisionAppRole(db.pool); await migrate(db.pool); await seedSynthetic(db.pool, 'care_app');
  const auditStore = new PostgresAuditStore(db.pool);
  const services: ApiServices = {
    sessions: new SessionService(new PostgresSessionStore(db.pool, 'synthetic', 'care_app')),
    directory: new PostgresDirectory(db.pool, 'synthetic', 'care_app'),
    records: new PostgresRecordStore(db.pool, 'synthetic', 'care_app'),
    audit: {
      append: (t, i) => auditStore.append(ctxFor(t), i),
      recent: async (t, limit) => { const all = await auditStore.events(ctxFor(t)); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; },
    },
    testLoginSecret: SECRET,
  };
  const server = createApp(loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET, TEST_CLINICAL_SCOPE: 'true' }), new InMemoryAuditLog(), async () => null, {}, services);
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

describe('clinical records on PostgreSQL', () => {
  it('runs a synthetic visit and reads it back with an intact chain', async () => {
    const token = await login(SYNTHETIC_TENANT_A, CLINICIAN.id);
    const p = await call('POST', '/v0/patients', { token, body: { label: 'Synthetic Patient 0100' } });
    expect(p.status).toBe(201);
    const patientId = p.json['patientId'] as string;
    const e = await call('POST', `/v0/patients/${patientId}/encounters`, { token, body: { reason: 'Synthetic visit' } });
    expect(e.status).toBe(201);
    const n = await call('POST', `/v0/patients/${patientId}/encounters/${e.json['encounterId']}/notes`, { token, body: { text: 'a synthetic note' } });
    expect(n.status).toBe(201);
    expect((await call('POST', `/v0/patients/${patientId}/corrections`, { token, body: { correctsEventId: n.json['eventId'], text: 'a synthetic correction' } })).status).toBe(201);
    expect((await call('POST', `/v0/patients/${patientId}/encounters/${e.json['encounterId']}/close`, { token, body: {} })).status).toBe(201);
    const h = await call('GET', `/v0/patients/${patientId}/history`, { token });
    expect(h.status).toBe(200);
    expect(h.json['chainOk']).toBe(true);
    expect(h.json['events']).toHaveLength(5);
    expect(h.json['encounters'][0].notes[0].corrections[0].text).toBe('a synthetic correction');
    const stored = await db.pool.query('SELECT count(*)::int AS n FROM cp.patient_event WHERE patient_id = $1', [patientId]);
    expect(stored.rows[0].n).toBe(5);
  });

  it('keeps the patient from a nurse and from another tenant, and an existing patient looks the same as a missing one to the same caller', async () => {
    const token = await login(SYNTHETIC_TENANT_A, CLINICIAN.id);
    const patientId = (await call('POST', '/v0/patients', { token, body: { label: 'Synthetic Patient 0101' } })).json['patientId'] as string;
    const missing = '00000000-0000-4000-8000-0000000000ee';
    const nurseToken = await login(SYNTHETIC_TENANT_A, NURSE.id);
    const otherToken = await login(SYNTHETIC_TENANT_B, ADMIN_B.id);
    for (const t of [nurseToken, otherToken]) {
      const existing = await call('GET', `/v0/patients/${patientId}/history`, { token: t });
      const absent = await call('GET', `/v0/patients/${missing}/history`, { token: t });
      expect(existing.status).toBe(403);
      expect(absent.status).toBe(403);
      expect(existing.json).toEqual(absent.json); // no way to tell "exists" from "does not exist"
    }
    // and writing into another tenant's patient is refused too
    expect((await call('POST', `/v0/patients/${patientId}/encounters`, { token: otherToken, body: { reason: 'x' } })).status).toBe(403);
  });

  it('audits the registrations and refusals in the tenant\'s own log', async () => {
    const admin = await login(SYNTHETIC_TENANT_A, user('administrator').id);
    const a = await call('GET', '/v0/audit?limit=200', { token: admin });
    const actions: string[] = a.json['events'].map((e: any) => e.action);
    expect(actions).toContain('record.patient_registered');
    expect(actions).toContain('record.note_added');
    expect(actions).toContain('policy.denied');
    expect(a.json['chainOk']).toBe(true);
    expect(JSON.stringify(a.json)).not.toContain('a synthetic note');
  });
});
