import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RecordError, deriveView, verifyHistory, type PatientEvent } from '@care-pathway/clinical-record';
import {
  PostgresRecordStore, SYNTHETIC_TENANT_A, SYNTHETIC_TENANT_B, SYNTHETIC_USERS, migrate, provisionAppRole, seedSynthetic, withTenant,
} from '../src/index.js';
import { createTestDb, type TestDb } from './support.js';

const CLINICIAN = SYNTHETIC_USERS.find((u) => u.role === 'clinician')!;
const NURSE = SYNTHETIC_USERS.find((u) => u.role === 'nurse')!;
const ADMIN_B = SYNTHETIC_USERS.find((u) => u.tenantId === SYNTHETIC_TENANT_B)!;
const ctx = (tenantId: string) => ({ tenantId, dataMode: 'synthetic' as const, appRole: 'care_app' });
const msg = async (p: Promise<unknown>) => { try { await p; return 'no error'; } catch (e) { return e instanceof RecordError ? `${e.code}: ${e.message}` : (e as Error).message; } };

let db: TestDb;
let store: PostgresRecordStore;
let patientId: string;

beforeAll(async () => {
  db = await createTestDb();
  await provisionAppRole(db.pool); await migrate(db.pool); await seedSynthetic(db.pool, 'care_app');
  store = new PostgresRecordStore(db.pool, 'synthetic', 'care_app');
  patientId = (await store.registerPatient(SYNTHETIC_TENANT_A, CLINICIAN.id, { label: 'Synthetic Patient 0001' })).patientId;
});
afterAll(async () => { await db.drop(); });

describe('the new tables', () => {
  it('force row-level security and refuse changes to history', async () => {
    const r = await db.pool.query("SELECT relname, relforcerowsecurity FROM pg_class WHERE relnamespace = 'cp'::regnamespace AND relname IN ('patient','care_relationship','patient_event')");
    expect(r.rows).toHaveLength(3);
    for (const row of r.rows) expect(row.relforcerowsecurity).toBe(true);
  });
});

describe('registering a patient', () => {
  it('creates the registry row, the first event and a care relationship for the registering user', async () => {
    const h = await store.history(SYNTHETIC_TENANT_A, patientId);
    expect(h).toHaveLength(1);
    expect(h[0]).toMatchObject({ kind: 'patient.registered', sequence: 0, recordedBy: CLINICIAN.id });
    expect(verifyHistory(h).ok).toBe(true);
    expect(await store.hasCareRelationship(SYNTHETIC_TENANT_A, CLINICIAN.id, patientId)).toBe(true);
    expect(await store.hasCareRelationship(SYNTHETIC_TENANT_A, NURSE.id, patientId)).toBe(false);
  });
  it('lists only the patients the user has a care relationship with', async () => {
    expect(await store.listPatientsFor(SYNTHETIC_TENANT_A, CLINICIAN.id)).toEqual([{ patientId, label: 'Synthetic Patient 0001' }]);
    expect(await store.listPatientsFor(SYNTHETIC_TENANT_A, NURSE.id)).toEqual([]);
  });
  it('refuses an invalid payload without leaving a half-registered patient', async () => {
    const before = await db.pool.query('SELECT count(*)::int AS n FROM cp.patient');
    expect(await msg(store.registerPatient(SYNTHETIC_TENANT_A, CLINICIAN.id, { label: '' }))).toMatch(/INVALID_INPUT/);
    expect((await db.pool.query('SELECT count(*)::int AS n FROM cp.patient')).rows[0].n).toBe(before.rows[0].n);
  });
});

describe('the history', () => {
  it('runs a visit: open, note, correction, close, and verifies', async () => {
    const opened = await store.append(SYNTHETIC_TENANT_A, patientId, CLINICIAN.id, { kind: 'encounter.opened', payload: { reason: 'Synthetic visit' } });
    const note = await store.append(SYNTHETIC_TENANT_A, patientId, CLINICIAN.id, { kind: 'note.added', encounterId: opened.id, payload: { text: 'first note' } });
    await store.append(SYNTHETIC_TENANT_A, patientId, CLINICIAN.id, { kind: 'correction.added', correctsEventId: note.id, payload: { text: 'corrected note' } });
    await store.append(SYNTHETIC_TENANT_A, patientId, CLINICIAN.id, { kind: 'encounter.closed', encounterId: opened.id, payload: {} });
    const h = await store.history(SYNTHETIC_TENANT_A, patientId);
    expect(h.map((e) => e.kind)).toEqual(['patient.registered', 'encounter.opened', 'note.added', 'correction.added', 'encounter.closed']);
    expect(verifyHistory(h).ok).toBe(true);
    const view = deriveView(h);
    expect(view.encounters[0]!.notes[0]!.text).toBe('first note'); // the original is still there
    expect(view.encounters[0]!.notes[0]!.corrections[0]!.text).toBe('corrected note');
  });
  it('enforces the rules inside the transaction', async () => {
    expect(await msg(store.append(SYNTHETIC_TENANT_A, patientId, CLINICIAN.id, { kind: 'note.added', encounterId: '00000000-0000-4000-8000-000000000000', payload: { text: 'x' } }))).toMatch(/RULE_VIOLATION/);
    expect(await msg(store.append(SYNTHETIC_TENANT_A, '00000000-0000-4000-8000-0000000000ff', CLINICIAN.id, { kind: 'encounter.opened', payload: { reason: 'x' } }))).toMatch(/RULE_VIOLATION/);
  });
  it('keeps one unbroken chain with twenty simultaneous writers', async () => {
    const p = (await store.registerPatient(SYNTHETIC_TENANT_A, CLINICIAN.id, { label: 'Synthetic Patient 0002' })).patientId;
    const enc = await store.append(SYNTHETIC_TENANT_A, p, CLINICIAN.id, { kind: 'encounter.opened', payload: { reason: 'Synthetic busy visit' } });
    const results = await Promise.allSettled(Array.from({ length: 20 }, (_, i) => store.append(SYNTHETIC_TENANT_A, p, CLINICIAN.id, { kind: 'note.added', encounterId: enc.id, payload: { text: `note ${i}` } })));
    expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
    const h = await store.history(SYNTHETIC_TENANT_A, p);
    expect(h).toHaveLength(22);
    expect(h.map((e) => e.sequence)).toEqual(h.map((_, i) => i));
    expect(verifyHistory(h).ok).toBe(true);
  });
});

describe('tenant isolation', () => {
  it('shows another tenant nothing, and lets it write nothing into this patient', async () => {
    expect(await store.history(SYNTHETIC_TENANT_B, patientId)).toEqual([]);
    expect(await store.hasCareRelationship(SYNTHETIC_TENANT_B, CLINICIAN.id, patientId)).toBe(false);
    expect(await msg(store.append(SYNTHETIC_TENANT_B, patientId, ADMIN_B.id, { kind: 'encounter.opened', payload: { reason: 'x' } }))).toMatch(/RULE_VIOLATION/);
    // and the database itself refuses an event for another tenant's patient (tenant-aware foreign key)
    const m = await msg(withTenant(db.pool, ctx(SYNTHETIC_TENANT_B), (c) => c.query(
      `INSERT INTO cp.patient_event (tenant_id, patient_id, sequence, id, kind, recorded_by, recorded_at_iso, payload, previous_hash, hash, synthetic)
       VALUES ($1,$2,1,gen_random_uuid(),'note.added',$3,'t','{}',$4,$4,true)`, [SYNTHETIC_TENANT_B, patientId, ADMIN_B.id, '0'.repeat(64)])));
    expect(m).toMatch(/foreign key|violates/);
  });
  it('cannot register a patient for a user of another tenant', async () => {
    expect(await msg(store.registerPatient(SYNTHETIC_TENANT_A, ADMIN_B.id, { label: 'Synthetic Patient X' }))).toMatch(/foreign key|violates/);
  });
});

/** Run SQL as the superuser with the data mode declared, so that the append-only protection itself is what answers. */
async function asSuperuser(sql: string): Promise<string> {
  const c = await db.pool.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('care_pathway.data_mode', 'synthetic', true)");
    await c.query(sql);
    await c.query('ROLLBACK');
    return 'no error';
  } catch (e) {
    await c.query('ROLLBACK').catch(() => undefined);
    return (e as Error).message;
  } finally { c.release(); }
}

describe('history cannot be changed', () => {
  it('blocks update, delete and truncate even for a superuser, and the application role lacks the privilege', async () => {
    expect(await asSuperuser("UPDATE cp.patient_event SET kind = 'note.added'")).toMatch(/append-only/);
    expect(await asSuperuser('DELETE FROM cp.patient_event')).toMatch(/append-only/);
    expect(await asSuperuser('TRUNCATE cp.patient_event')).toMatch(/append-only/);
    expect(await asSuperuser('DELETE FROM cp.patient')).toMatch(/append-only/);
    expect(await msg(withTenant(db.pool, ctx(SYNTHETIC_TENANT_A), (c) => c.query("UPDATE cp.patient_event SET kind = 'note.added'")))).toMatch(/permission denied/);
    expect(await msg(withTenant(db.pool, ctx(SYNTHETIC_TENANT_A), (c) => c.query('DELETE FROM cp.patient_event')))).toMatch(/permission denied/);
  });
  it('still detects an edit by someone who bypasses the triggers, and then refuses to extend that history', async () => {
    const p = (await store.registerPatient(SYNTHETIC_TENANT_A, CLINICIAN.id, { label: 'Synthetic Patient 0003' })).patientId;
    const enc = await store.append(SYNTHETIC_TENANT_A, p, CLINICIAN.id, { kind: 'encounter.opened', payload: { reason: 'Synthetic visit' } });
    await store.append(SYNTHETIC_TENANT_A, p, CLINICIAN.id, { kind: 'note.added', encounterId: enc.id, payload: { text: 'original' } });
    const c = await db.pool.connect();
    try {
      await c.query('ALTER TABLE cp.patient_event DISABLE TRIGGER patient_event_no_change');
      await c.query("SELECT set_config('care_pathway.data_mode', 'synthetic', false)");
      await c.query("UPDATE cp.patient_event SET payload = '{\"text\":\"rewritten\"}'::jsonb WHERE patient_id = $1 AND kind = 'note.added'", [p]);
      await c.query('ALTER TABLE cp.patient_event ENABLE TRIGGER patient_event_no_change');
    } finally { c.release(); }
    const h: PatientEvent[] = await store.history(SYNTHETIC_TENANT_A, p);
    expect(verifyHistory(h).ok).toBe(false);
    expect(await msg(store.append(SYNTHETIC_TENANT_A, p, CLINICIAN.id, { kind: 'encounter.closed', encounterId: enc.id, payload: {} }))).toMatch(/no longer verifies/);
  });
});

describe('the data-mode guard', () => {
  it('refuses a non-synthetic patient or event in synthetic mode', async () => {
    expect(await msg(withTenant(db.pool, ctx(SYNTHETIC_TENANT_A), (c) => c.query('INSERT INTO cp.patient (id, tenant_id, synthetic, created_by) VALUES (gen_random_uuid(), $1, false, $2)', [SYNTHETIC_TENANT_A, CLINICIAN.id])))).toMatch(/non-synthetic row refused/);
  });
  it('a store in real mode cannot write real rows into a synthetic tenant', async () => {
    const real = new PostgresRecordStore(db.pool, 'real', 'care_app');
    expect(await msg(real.registerPatient(SYNTHETIC_TENANT_A, CLINICIAN.id, { label: 'Synthetic Patient R' }))).toMatch(/does not match its tenant/);
  });
  it('a row\'s synthetic flag must match its tenant even when written directly', async () => {
    const m = await msg(withTenant(db.pool, { tenantId: SYNTHETIC_TENANT_A, dataMode: 'real', appRole: 'care_app' }, (c) => c.query('INSERT INTO cp.patient (id, tenant_id, synthetic, created_by) VALUES (gen_random_uuid(), $1, false, $2)', [SYNTHETIC_TENANT_A, CLINICIAN.id])));
    expect(m).toMatch(/does not match its tenant/);
  });
});
