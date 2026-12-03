import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { IntakeReport } from '@care-pathway/zip-intake';
import { PostgresImportStore, PostgresObjectStore, SYNTHETIC_TENANT_A, SYNTHETIC_TENANT_B, SYNTHETIC_USERS, migrate, provisionAppRole, seedSynthetic, withTenant } from '../src/index.js';
import { createTestDb, type TestDb } from './support.js';

const AUTHOR_A = SYNTHETIC_USERS.find((u) => u.role === 'author' && u.tenantId === SYNTHETIC_TENANT_A)!;
const ADMIN_B = SYNTHETIC_USERS.find((u) => u.tenantId === SYNTHETIC_TENANT_B)!;
const ctx = (tenantId: string) => ({ tenantId, dataMode: 'synthetic' as const, appRole: 'care_app' });
const msg = async (p: Promise<unknown>) => { try { await p; return 'no error'; } catch (e) { return (e as Error).message; } };
const report = (n = 0): IntakeReport => ({ accepted: true, sha256: 'a'.repeat(64), sizeBytes: n, counts: { entries: 1, files: 1, accepted: 1, ignored: 0 }, refusals: [], ignored: [], notes: [], files: [] });
const hex = (c: string) => c.repeat(64);

let db: TestDb; let objects: PostgresObjectStore; let store: PostgresImportStore;
beforeAll(async () => {
  db = await createTestDb();
  await provisionAppRole(db.pool); await migrate(db.pool); await seedSynthetic(db.pool, 'care_app');
  objects = new PostgresObjectStore(db.pool, 'synthetic', 'care_app'); store = new PostgresImportStore(db.pool, 'synthetic', 'care_app');
});
afterAll(async () => { await db.drop(); });

const newJob = (sha: string, over: Partial<Parameters<PostgresImportStore['create']>[1]> = {}) => ({ uploadedBy: AUTHOR_A.id, uploadName: 'Trauma', sha256: sha, sizeBytes: 10, status: 'accepted' as const, importerVersion: 'v1', limitsProfile: 'test', objectStored: true, report: report(10), ...over });

describe('the import tables', () => {
  it('force row-level security', async () => {
    const r = await db.pool.query("SELECT relname, relforcerowsecurity FROM pg_class WHERE relnamespace = 'cp'::regnamespace AND relname IN ('import_object','import_job','import_decision')");
    expect(r.rows).toHaveLength(3);
    for (const row of r.rows) expect(row.relforcerowsecurity).toBe(true);
  });
  it('cannot be emptied by a cascading truncate either', async () => {
    expect(await msg(db.pool.query('TRUNCATE cp.import_job CASCADE'))).toMatch(/append-only/);
  });
  it('cannot be changed or emptied, even by a superuser, and the application role lacks the privilege', async () => {
    await objects.put(SYNTHETIC_TENANT_A, Buffer.from('immutable'));
    const job = await store.create(SYNTHETIC_TENANT_A, newJob(hex('1')));
    await store.addDecision(SYNTHETIC_TENANT_A, { importId: job.id, kind: 'library', subject: 'Annotation', choice: { kind: 'library' }, note: '', decidedBy: AUTHOR_A.id });
    for (const t of ['import_object', 'import_job', 'import_decision']) {
      expect(await msg(db.pool.query(`UPDATE cp.${t} SET tenant_id = tenant_id`))).toMatch(/append-only/);
      expect(await msg(db.pool.query(`DELETE FROM cp.${t}`))).toMatch(/append-only/);
      // import_job is referenced by import_decision, so PostgreSQL may refuse the plain form before the trigger runs; either way it is refused.
      expect(await msg(db.pool.query(`TRUNCATE cp.${t}`))).toMatch(/append-only|cannot truncate a table referenced/);
      expect(await msg(withTenant(db.pool, ctx(SYNTHETIC_TENANT_A), (c) => c.query(`UPDATE cp.${t} SET tenant_id = tenant_id`)))).toMatch(/permission denied/);
      expect(await msg(withTenant(db.pool, ctx(SYNTHETIC_TENANT_A), (c) => c.query(`DELETE FROM cp.${t}`)))).toMatch(/permission denied/);
    }
  });
});

describe('the object store', () => {
  it('keeps a large original byte for byte, once, and returns it', async () => {
    const big = randomBytes(6 * 1024 * 1024);
    const a = await objects.put(SYNTHETIC_TENANT_A, big);
    const b = await objects.put(SYNTHETIC_TENANT_A, big);
    expect(b.sha256).toBe(a.sha256);
    expect((await objects.get(SYNTHETIC_TENANT_A, a.sha256))!.equals(big)).toBe(true);
    expect((await db.pool.query('SELECT count(*)::int AS n FROM cp.import_object WHERE sha256 = $1', [a.sha256])).rows[0].n).toBe(1);
  });
  it('shows another tenant nothing, and refuses an inconsistent size', async () => {
    const a = await objects.put(SYNTHETIC_TENANT_A, Buffer.from('tenant a only'));
    expect(await objects.get(SYNTHETIC_TENANT_B, a.sha256)).toBeNull();
    expect(await objects.get(SYNTHETIC_TENANT_A, 'not-a-hash')).toBeNull();
    expect(await msg(withTenant(db.pool, ctx(SYNTHETIC_TENANT_A), (c) => c.query('INSERT INTO cp.import_object (tenant_id, sha256, size_bytes, content) VALUES ($1,$2,5,$3)', [SYNTHETIC_TENANT_A, hex('9'), Buffer.from('four')])))).toMatch(/check constraint/);
  });
});

describe('import jobs', () => {
  it('records a job and finds it by bytes, version and limits', async () => {
    const job = await store.create(SYNTHETIC_TENANT_A, newJob(hex('2')));
    expect((await store.get(SYNTHETIC_TENANT_A, job.id))!.report.accepted).toBe(true);
    expect((await store.findExisting(SYNTHETIC_TENANT_A, hex('2'), 'v1', 'test'))!.id).toBe(job.id);
    expect(await store.findExisting(SYNTHETIC_TENANT_A, hex('2'), 'v2', 'test')).toBeNull();
    expect(await store.findExisting(SYNTHETIC_TENANT_A, hex('2'), 'v1', 'production')).toBeNull();
    expect((await store.list(SYNTHETIC_TENANT_A, 50)).some((j) => j.id === job.id)).toBe(true);
  });
  it('gives one job for identical bytes even with eight simultaneous uploads', async () => {
    const jobs = await Promise.all(Array.from({ length: 8 }, () => store.create(SYNTHETIC_TENANT_A, newJob(hex('3')))));
    expect(new Set(jobs.map((j) => j.id)).size).toBe(1);
    expect((await db.pool.query('SELECT count(*)::int AS n FROM cp.import_job WHERE sha256 = $1', [hex('3')])).rows[0].n).toBe(1);
  });
  it('lets a new importer version record a new job, keeping the old one', async () => {
    const a = await store.create(SYNTHETIC_TENANT_A, newJob(hex('4'), { importerVersion: 'v1' }));
    const b = await store.create(SYNTHETIC_TENANT_A, newJob(hex('4'), { importerVersion: 'v2' }));
    expect(b.id).not.toBe(a.id);
  });
  it('refuses a refused job that claims its original was kept, and a user from another tenant', async () => {
    expect(await msg(store.create(SYNTHETIC_TENANT_A, newJob(hex('5'), { status: 'refused', objectStored: true })))).toMatch(/check constraint/);
    expect(await msg(store.create(SYNTHETIC_TENANT_A, newJob(hex('6'), { uploadedBy: ADMIN_B.id })))).toMatch(/foreign key|violates/);
  });
  it('shows another tenant nothing', async () => {
    const job = await store.create(SYNTHETIC_TENANT_A, newJob(hex('7')));
    expect(await store.get(SYNTHETIC_TENANT_B, job.id)).toBeNull();
    expect(await store.findExisting(SYNTHETIC_TENANT_B, hex('7'), 'v1', 'test')).toBeNull();
    expect((await store.list(SYNTHETIC_TENANT_B, 50)).some((j) => j.id === job.id)).toBe(false);
    expect(await store.get(SYNTHETIC_TENANT_A, 'not-a-uuid')).toBeNull();
  });
});

describe('decisions', () => {
  it('are recorded in order with who and when, and read back', async () => {
    const job = await store.create(SYNTHETIC_TENANT_A, newJob(hex('8')));
    const d1 = await store.addDecision(SYNTHETIC_TENANT_A, { importId: job.id, kind: 'hub', subject: 'Headache', choice: { hub: 'Headache/MENINGITIS.docx' }, note: 'confirmed', decidedBy: AUTHOR_A.id });
    const d2 = await store.addDecision(SYNTHETIC_TENANT_A, { importId: job.id, kind: 'link', subject: 'a|b', choice: { placeholder: true, reason: 'to come' }, note: '', decidedBy: AUTHOR_A.id });
    expect(d2.seq).toBeGreaterThan(d1.seq);
    const all = await store.decisions(SYNTHETIC_TENANT_A, job.id);
    expect(all.map((d) => d.kind)).toEqual(['hub', 'link']);
    expect(all[0]).toMatchObject({ subject: 'Headache', choice: { hub: 'Headache/MENINGITIS.docx' }, note: 'confirmed', decidedBy: AUTHOR_A.id });
    expect(all[1]!.choice).toEqual({ placeholder: true, reason: 'to come' });
    expect(await store.decisions(SYNTHETIC_TENANT_B, job.id)).toEqual([]);
    expect(await store.decisions(SYNTHETIC_TENANT_A, 'not-a-uuid')).toEqual([]);
  });
  it('keep the review of a candidate rule too (migration 0006 allows the kind), and still refuse other kinds', async () => {
    const job = await store.create(SYNTHETIC_TENANT_A, newJob(hex('c')));
    const d = await store.addDecision(SYNTHETIC_TENANT_A, { importId: job.id, kind: 'candidate', subject: '0123456789abcdef', choice: { outcome: 'rule', population: 'adult' }, note: 'to build', decidedBy: AUTHOR_A.id });
    expect(d).toMatchObject({ kind: 'candidate', choice: { outcome: 'rule', population: 'adult' } });
    expect((await store.decisions(SYNTHETIC_TENANT_A, job.id)).map((x) => x.kind)).toEqual(['candidate']);
    expect(await msg(store.addDecision(SYNTHETIC_TENANT_A, { importId: job.id, kind: 'approved', subject: 'x', choice: {}, note: '', decidedBy: AUTHOR_A.id } as never))).toMatch(/check constraint/);
  });
  it('cannot be recorded against another tenant\'s import or by another tenant\'s user', async () => {
    const job = await store.create(SYNTHETIC_TENANT_A, newJob(hex('a')));
    expect(await msg(store.addDecision(SYNTHETIC_TENANT_B, { importId: job.id, kind: 'library', subject: 'x', choice: { kind: 'library' }, note: '', decidedBy: ADMIN_B.id }))).toMatch(/foreign key|violates/);
    expect(await msg(store.addDecision(SYNTHETIC_TENANT_A, { importId: job.id, kind: 'library', subject: 'x', choice: { kind: 'library' }, note: '', decidedBy: ADMIN_B.id }))).toMatch(/foreign key|violates/);
  });
  it('are refused when malformed at the database level too', async () => {
    const job = await store.create(SYNTHETIC_TENANT_A, newJob(hex('b')));
    const add = (over: Record<string, unknown>) => store.addDecision(SYNTHETIC_TENANT_A, { importId: job.id, kind: 'library', subject: 'x', choice: { kind: 'library' }, note: '', decidedBy: AUTHOR_A.id, ...over } as never);
    expect(await msg(add({ kind: 'nonsense' }))).toMatch(/check constraint/);
    expect(await msg(add({ subject: '' }))).toMatch(/check constraint/);
    expect(await msg(add({ subject: 'x'.repeat(701) }))).toMatch(/check constraint/);
    expect(await msg(add({ note: 'x'.repeat(501) }))).toMatch(/check constraint/);
  });
});
