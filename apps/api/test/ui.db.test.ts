import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain } from '@care-pathway/audit';
import {
  PostgresAuditStore, PostgresDirectory, PostgresImportStore, PostgresObjectStore, PostgresSessionStore, SYNTHETIC_TENANT_A, SYNTHETIC_USERS, migrate, provisionAppRole, seedSynthetic,
} from '@care-pathway/adapters-postgres';
import { loadConfig } from '@care-pathway/config';
import { SessionService } from '@care-pathway/sessions';
import { createApp } from '../src/server.js';
import type { ApiServices } from '../src/services.js';
import { UI_TENANT, UI_USERS } from '../src/ui/users.js';
import { createTestDb, type TestDb } from '../../../packages/adapters-postgres/test/support.js';
import { createHash } from 'node:crypto';
import type { IntakeOutcome } from '@care-pathway/zip-intake';
import { multipartBody } from './fixtures/multipart.js';
import { scenario, scenarioWithCandidates } from './fixtures/import-scenario.js';

// The screens on the real database stores, with the real seeded synthetic people.
const SECRET = 'B'.repeat(32);
const ctxFor = (tenantId: string) => ({ tenantId, dataMode: 'synthetic' as const, appRole: 'care_app' });
let db: TestDb; let base = ''; let closeServer: () => Promise<void>; let importId = '';

beforeAll(async () => {
  db = await createTestDb();
  await provisionAppRole(db.pool); await migrate(db.pool); await seedSynthetic(db.pool, 'care_app');
  const auditStore = new PostgresAuditStore(db.pool);
  const store = new PostgresImportStore(db.pool, 'synthetic', 'care_app');
  const services: ApiServices = {
    sessions: new SessionService(new PostgresSessionStore(db.pool, 'synthetic', 'care_app')),
    directory: new PostgresDirectory(db.pool, 'synthetic', 'care_app'),
    audit: { append: (t, i) => auditStore.append(ctxFor(t), i), recent: async (t, limit) => { const all = await auditStore.events(ctxFor(t)); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; } },
    imports: { store, objects: new PostgresObjectStore(db.pool, 'synthetic', 'care_app') },
    intake: { maxBytes: 100_000, profile: 'test', async run(zip): Promise<IntakeOutcome> { return { report: (zip.toString().startsWith('cands') ? scenarioWithCandidates : scenario)(createHash('sha256').update(zip).digest('hex')), sandbox: { timedOut: false, networkIsolated: false, durationMs: 1 } }; } },
    testLoginSecret: SECRET,
  };
  importId = (await store.create(SYNTHETIC_TENANT_A, { uploadedBy: UI_USERS[0]!.userId, uploadName: 'On PostgreSQL', sha256: 'e'.repeat(64), sizeBytes: 1, status: 'accepted', importerVersion: 'v1', limitsProfile: 'test', objectStored: true, report: scenario('e'.repeat(64)) })).id;
  const server = createApp(loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET }), new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  closeServer = () => new Promise<void>((r) => server.close(() => r()));
});
afterAll(async () => { await closeServer(); await db.drop(); });

const jarOf = (r: Response) => Object.fromEntries(r.headers.getSetCookie().map((c) => { const kv = c.split(';')[0]!; const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)]; }));
const hdr = (jar: Record<string, string>) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');

describe('the screens on PostgreSQL', () => {
  it('offers exactly the people who are seeded, with the roles the screen says', () => {
    for (const u of UI_USERS) {
      const seeded = SYNTHETIC_USERS.find((x) => x.id === u.userId)!;
      expect(seeded, u.key).toBeDefined();
      expect(seeded.role).toBe(u.key);
      expect(seeded.tenantId).toBe(UI_TENANT);
    }
  });
  it('signs a seeded author in, lists the import, shows its review page and records a decision that is stored in the database', async () => {
    const signin = await fetch(`${base}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: new URLSearchParams({ who: 'author', secret: SECRET }) });
    expect(signin.status).toBe(303);
    const jar = jarOf(signin);
    const list = await (await fetch(`${base}/ui/imports`, { headers: { cookie: hdr(jar) } })).text();
    expect(list).toContain('On PostgreSQL');
    const page = await (await fetch(`${base}/ui/imports/${importId}`, { headers: { cookie: hdr(jar) } })).text();
    expect(page).toContain('0 of 7 decided');
    const csrf = /name="_csrf" value="([0-9a-f]+)"/.exec(page)![1]!;
    const saved = await fetch(`${base}/ui/imports/${importId}/decide`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: hdr(jar), origin: base }, body: new URLSearchParams({ _csrf: csrf, kind: 'hub', subject: 'Headache', choice: 'proposed' }) });
    expect(saved.status).toBe(303);
    const rows = await db.pool.query('SELECT kind, subject, choice, decided_by FROM cp.import_decision WHERE import_id = $1', [importId]);
    expect(rows.rows).toEqual([{ kind: 'hub', subject: 'Headache', choice: { hub: 'Headache/MENINGITIS.docx' }, decided_by: UI_USERS[0]!.userId }]);
  });
  it('renews the session from the refresh token on the database session store', async () => {
    const signin = await fetch(`${base}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: new URLSearchParams({ who: 'clinical_owner', secret: SECRET }) });
    const jar = jarOf(signin);
    jar['cp_at'] = 'expired-or-tampered-access-token';
    const r = await fetch(`${base}/ui/imports`, { headers: { cookie: hdr(jar) } });
    expect(r.status).toBe(200);
    expect(r.headers.getSetCookie().length).toBe(2);
  });
  it('uploads a ZIP through the screen into the database stores, once for identical bytes', async () => {
    const signin = await fetch(`${base}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: new URLSearchParams({ who: 'author', secret: SECRET }) });
    const jar = jarOf(signin);
    const csrf = /name="_csrf" value="([0-9a-f]+)"/.exec(await (await fetch(`${base}/ui/imports`, { headers: { cookie: hdr(jar) } })).text())![1]!;
    const send = () => fetch(`${base}/ui/imports/upload`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'multipart/form-data; boundary=XB', cookie: hdr(jar), origin: base }, body: multipartBody('XB', [{ name: '_csrf', data: csrf }, { name: 'file', filename: 'From the screen.zip', type: 'application/zip', data: 'bytes-for-the-database' }]) as unknown as BodyInit });
    const first = await send();
    expect(first.status).toBe(303);
    expect(first.headers.get('location')).toMatch(/\?uploaded=new$/);
    const again = await send();
    expect(again.headers.get('location')).toBe(first.headers.get('location')!.replace('uploaded=new', 'uploaded=same'));
    const sha = createHash('sha256').update('bytes-for-the-database').digest('hex');
    const job = await db.pool.query('SELECT upload_name, status, object_stored FROM cp.import_job WHERE sha256 = $1', [sha]);
    expect(job.rows).toEqual([{ upload_name: 'From the screen', status: 'accepted', object_stored: true }]);
    expect((await db.pool.query('SELECT count(*)::int AS n FROM cp.import_object WHERE sha256 = $1', [sha])).rows[0].n).toBe(1);
  });

  it('lets the clinical owner review a candidate rule through the screen, stored once in the database, and refuses an author', async () => {
    const signIn = async (who: string) => jarOf(await fetch(`${base}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: new URLSearchParams({ who, secret: SECRET }) }));
    const get = async (jar: Record<string, string>, path: string) => (await fetch(`${base}${path}`, { redirect: 'manual', headers: { cookie: hdr(jar) } })).text();
    const owner = await signIn('clinical_owner'); const author = await signIn('author');
    const csrf = (html: string) => /name="_csrf" value="([0-9a-f]+)"/.exec(html)![1]!;
    const up = await fetch(`${base}/ui/imports/upload`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'multipart/form-data; boundary=XC', cookie: hdr(owner), origin: base }, body: multipartBody('XC', [{ name: '_csrf', data: csrf(await get(owner, '/ui/imports')) }, { name: 'file', filename: 'Candidates.zip', type: 'application/zip', data: 'cands-for-the-database' }]) as unknown as BodyInit });
    expect(up.status).toBe(303);
    const id = /imports\/([0-9a-f-]{36})/.exec(up.headers.get('location')!)![1]!;
    const page = await get(owner, `/ui/imports/${id}/candidates?type=dose_regimen`);
    const subject = /name="subject" value="([0-9a-f]{16})"/.exec(page)![1]!;
    const post = (jar: Record<string, string>, fields: Record<string, string>) => fetch(`${base}/ui/imports/${id}/decide`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: hdr(jar), origin: base }, body: new URLSearchParams({ _csrf: csrf(page), kind: 'candidate', subject, ...fields }) });
    expect((await post(author, { outcome: 'information' })).status).toBe(403);
    const ok = await post(owner, { outcome: 'rule', population: 'child', note: 'weight based', return: 'dose_regimen|1|all' });
    expect(ok.status).toBe(303);
    const rows = await db.pool.query("SELECT kind, subject, choice, note, decided_by FROM cp.import_decision WHERE import_id = $1 AND kind = 'candidate'", [id]);
    expect(rows.rows).toEqual([{ kind: 'candidate', subject, choice: { outcome: 'rule', population: 'child' }, note: 'weight based', decided_by: UI_USERS[1]!.userId }]);
    expect(await get(owner, `/ui/imports/${id}/candidates?type=dose_regimen`)).toContain('Needs a rule (Child)');
  });
});
