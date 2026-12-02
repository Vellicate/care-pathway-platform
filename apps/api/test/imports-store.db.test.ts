import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain } from '@care-pathway/audit';
import {
  PostgresAuditStore, PostgresDirectory, PostgresImportStore, PostgresObjectStore, PostgresSessionStore, SYNTHETIC_TENANT_A, SYNTHETIC_USERS, migrate, provisionAppRole, seedSynthetic,
} from '@care-pathway/adapters-postgres';
import { loadConfig } from '@care-pathway/config';
import { SessionService } from '@care-pathway/sessions';
import type { IntakeOutcome } from '@care-pathway/zip-intake';
import { createApp } from '../src/server.js';
import type { ApiServices } from '../src/services.js';
import { createTestDb, type TestDb } from '../../../packages/adapters-postgres/test/support.js';
import { scenario } from './fixtures/import-scenario.js';

// Real routes, real HTTP, real PostgreSQL for the stores (the checker itself is faked: it is tested with its real sandbox elsewhere).
const SECRET = 'D'.repeat(32);
const user = (role: string) => SYNTHETIC_USERS.find((u) => u.role === role && u.tenantId === SYNTHETIC_TENANT_A)!;
const AUTHOR = user('author'); const OWNER = user('clinical_owner'); const CLINICIAN = user('clinician');
const ctxFor = (tenantId: string) => ({ tenantId, dataMode: 'synthetic' as const, appRole: 'care_app' });
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

let db: TestDb; let base = ''; let closeServer: () => Promise<void>; let runs = 0;
beforeAll(async () => {
  db = await createTestDb();
  await provisionAppRole(db.pool); await migrate(db.pool); await seedSynthetic(db.pool, 'care_app');
  const auditStore = new PostgresAuditStore(db.pool);
  const services: ApiServices = {
    sessions: new SessionService(new PostgresSessionStore(db.pool, 'synthetic', 'care_app')),
    directory: new PostgresDirectory(db.pool, 'synthetic', 'care_app'),
    audit: { append: (t, i) => auditStore.append(ctxFor(t), i), recent: async (t, limit) => { const all = await auditStore.events(ctxFor(t)); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; } },
    imports: { store: new PostgresImportStore(db.pool, 'synthetic', 'care_app'), objects: new PostgresObjectStore(db.pool, 'synthetic', 'care_app') },
    intake: { maxBytes: 100_000, profile: 'test', async run(zip): Promise<IntakeOutcome> { runs++; return { report: scenario(sha(zip)), sandbox: { timedOut: false, networkIsolated: false, durationMs: 1 } }; } },
    testLoginSecret: SECRET,
  };
  const server = createApp(loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET }), new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeServer = () => new Promise<void>((r) => server.close(() => r()));
});
afterAll(async () => { await closeServer(); await db.drop(); });

const login = async (u: string) => ((await (await fetch(`${base}/v0/test/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-login-secret': SECRET }, body: JSON.stringify({ tenantId: SYNTHETIC_TENANT_A, userId: u }) })).json()) as { accessToken: string }).accessToken;
const call = async (token: string, method: string, path: string, body?: unknown, raw?: string) => {
  const headers: Record<string, string> = { authorization: `Bearer ${token}` };
  if (raw !== undefined) headers['content-type'] = 'application/zip'; else if (body !== undefined) headers['content-type'] = 'application/json';
  const r = await fetch(`${base}${path}`, { method, headers, body: raw ?? (body !== undefined ? JSON.stringify(body) : undefined) });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
};

describe('stored imports on PostgreSQL', () => {
  it('stores an upload with its original, returns the same record for identical bytes, and keeps one row', async () => {
    const author = await login(AUTHOR.id);
    const first = await call(author, 'POST', '/v0/imports', undefined, 'the-zip-bytes');
    expect(first.status).toBe(201);
    const again = await call(author, 'POST', '/v0/imports', undefined, 'the-zip-bytes');
    expect(again.status).toBe(200);
    expect(again.json['import'].id).toBe(first.json['import'].id);
    expect(runs).toBe(1);
    expect((await db.pool.query('SELECT count(*)::int AS n FROM cp.import_job WHERE sha256 = $1', [sha(Buffer.from('the-zip-bytes'))])).rows[0].n).toBe(1);
    expect((await db.pool.query('SELECT content FROM cp.import_object WHERE sha256 = $1', [sha(Buffer.from('the-zip-bytes'))])).rows[0].content.toString()).toBe('the-zip-bytes');
  });

  it('records decisions through to "ready", with the owner taking the conflict and the duplicate, and reads them back', async () => {
    const author = await login(AUTHOR.id); const owner = await login(OWNER.id);
    const id = (await call(author, 'POST', '/v0/imports', undefined, 'zip-for-decisions')).json['import'].id as string;
    const detail = (await call(author, 'GET', `/v0/imports/${id}`)).json;
    expect(detail['progress']).toMatchObject({ open: 7, ready: false });
    const a = detail['report'].analysis;
    for (const item of detail['progress'].openItems as { kind: string; subject: string; proposed?: string }[]) {
      const f = [...a.links.toConfirm, ...a.links.ambiguous, ...a.links.unresolved].find((x: any) => `${x.from}|${x.target}` === item.subject);
      const choice = item.kind === 'hub' ? { hub: item.proposed } : item.kind === 'conflict' ? { action: 'adopt_proposal' } : item.kind === 'duplicate' ? { same: true }
        : f.outcome === 'proposed' ? { to: f.to } : f.outcome === 'ambiguous' ? { to: f.candidates[0] } : { placeholder: true, reason: 'to be written' };
      const who = item.kind === 'conflict' || item.kind === 'duplicate' ? owner : author;
      expect((await call(who, 'POST', `/v0/imports/${id}/decisions`, { kind: item.kind, subject: item.subject, choice })).status).toBe(201);
    }
    const done = (await call(author, 'GET', `/v0/imports/${id}`)).json;
    expect(done['progress']).toMatchObject({ open: 0, ready: true });
    expect((await call(author, 'GET', `/v0/imports/${id}/decisions`)).json['decisions']).toHaveLength(7);
    const stored = await db.pool.query('SELECT count(*)::int AS n FROM cp.import_decision WHERE import_id = $1', [id]);
    expect(stored.rows[0].n).toBe(7);
  });

  it('refuses a clinician and an author deciding a conflict, and records neither', async () => {
    const author = await login(AUTHOR.id);
    const id = (await call(author, 'POST', '/v0/imports', undefined, 'zip-permissions')).json['import'].id as string;
    expect((await call(await login(CLINICIAN.id), 'GET', `/v0/imports/${id}`)).status).toBe(403);
    const conflict = (await call(author, 'GET', `/v0/imports/${id}`)).json['progress'].openItems.find((i: any) => i.kind === 'conflict');
    expect((await call(author, 'POST', `/v0/imports/${id}/decisions`, { kind: 'conflict', subject: conflict.subject, choice: { action: 'keep_separate' } })).status).toBe(403);
    expect((await db.pool.query('SELECT count(*)::int AS n FROM cp.import_decision WHERE import_id = $1', [id])).rows[0].n).toBe(0);
  });

  it('writes audit entries for the upload and each decision', async () => {
    const owner = await login(OWNER.id);
    const log = await call(await login(user('administrator').id), 'GET', '/v0/audit?limit=300');
    const actions: string[] = log.json['events'].map((e: any) => e.action);
    expect(actions).toContain('import.stored');
    expect(actions).toContain('import.decision_recorded');
    expect(actions).toContain('import.reuploaded');
    expect(log.json['chainOk']).toBe(true);
    void owner;
  });
});
