import { randomUUID } from 'node:crypto';
import {
  GENESIS, RecordError, hashEvent, planNextEvent, verifyHistory,
  type EventKind, type EventRequest, type PatientEvent, type RecordStore,
} from '@care-pathway/clinical-record';
import type { Pool, PoolClient } from 'pg';
import { withTenant, type DataMode } from './db.js';

interface EventRow {
  patient_id: string; sequence: string; id: string; kind: EventKind; encounter_id: string | null; recorded_by: string;
  recorded_at_iso: string; payload: Record<string, unknown>; corrects_event_id: string | null; previous_hash: string; hash: string;
}
const toEvent = (r: EventRow): PatientEvent => ({
  patientId: r.patient_id, sequence: Number(r.sequence), id: r.id, kind: r.kind, encounterId: r.encounter_id, recordedBy: r.recorded_by,
  recordedAt: r.recorded_at_iso, payload: r.payload, correctsEventId: r.corrects_event_id, previousHash: r.previous_hash, hash: r.hash,
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function loadHistory(c: PoolClient, patientId: string): Promise<PatientEvent[]> {
  const r = await c.query<EventRow>('SELECT * FROM cp.patient_event WHERE patient_id = $1 ORDER BY sequence', [patientId]);
  return r.rows.map(toEvent);
}

async function insertEvent(c: PoolClient, tenantId: string, synthetic: boolean, e: PatientEvent): Promise<void> {
  await c.query(
    `INSERT INTO cp.patient_event (tenant_id, patient_id, sequence, id, kind, encounter_id, recorded_by, recorded_at_iso, payload, corrects_event_id, previous_hash, hash, synthetic)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
    [tenantId, e.patientId, e.sequence, e.id, e.kind, e.encounterId, e.recordedBy, e.recordedAt, JSON.stringify(e.payload), e.correctsEventId, e.previousHash, e.hash, synthetic],
  );
}

/** Clinical record on PostgreSQL: append-only, hash-chained per patient, serialised per patient, inside row-level security. */
export class PostgresRecordStore implements RecordStore {
  constructor(private readonly pool: Pool, private readonly dataMode: DataMode, private readonly appRole?: string, private readonly now: () => Date = () => new Date()) {}
  private ctx(tenantId: string) { return { tenantId, dataMode: this.dataMode, appRole: this.appRole }; }
  private get synthetic() { return this.dataMode === 'synthetic'; }

  private build(history: readonly PatientEvent[], patientId: string, recordedBy: string, req: EventRequest): PatientEvent {
    const plan = planNextEvent(history, req);
    const base = {
      patientId, sequence: history.length, id: randomUUID(), kind: plan.kind, encounterId: plan.encounterId, recordedBy,
      recordedAt: this.now().toISOString(), payload: plan.payload, correctsEventId: plan.correctsEventId,
      previousHash: history.length > 0 ? history[history.length - 1]!.hash : GENESIS,
    };
    return { ...base, hash: hashEvent(base) };
  }

  async registerPatient(tenantId: string, recordedBy: string, payload: unknown): Promise<{ patientId: string; event: PatientEvent }> {
    const patientId = randomUUID();
    return withTenant(this.pool, this.ctx(tenantId), async (c) => {
      await c.query('INSERT INTO cp.patient (id, tenant_id, synthetic, created_by) VALUES ($1,$2,$3,$4)', [patientId, tenantId, this.synthetic, recordedBy]);
      const event = this.build([], patientId, recordedBy, { kind: 'patient.registered', payload });
      await insertEvent(c, tenantId, this.synthetic, event);
      await c.query('INSERT INTO cp.care_relationship (tenant_id, patient_id, user_id) VALUES ($1,$2,$3)', [tenantId, patientId, recordedBy]);
      return { patientId, event };
    });
  }

  async append(tenantId: string, patientId: string, recordedBy: string, request: EventRequest): Promise<PatientEvent> {
    if (!UUID.test(patientId)) throw new RecordError('RULE_VIOLATION', 'Unknown patient.');
    return withTenant(this.pool, this.ctx(tenantId), async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 1))', [patientId]); // one writer per patient at a time
      const history = await loadHistory(c, patientId);
      if (history.length > 0 && !verifyHistory(history).ok) throw new RecordError('RULE_VIOLATION', 'This history no longer verifies and cannot be extended.');
      const event = this.build(history, patientId, recordedBy, request);
      await insertEvent(c, tenantId, this.synthetic, event);
      return event;
    });
  }

  async history(tenantId: string, patientId: string): Promise<PatientEvent[]> {
    if (!UUID.test(patientId)) return [];
    return withTenant(this.pool, this.ctx(tenantId), (c) => loadHistory(c, patientId));
  }

  async hasCareRelationship(tenantId: string, userId: string, patientId: string): Promise<boolean> {
    if (!UUID.test(patientId) || !UUID.test(userId)) return false;
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query('SELECT 1 FROM cp.care_relationship WHERE user_id = $1 AND patient_id = $2 AND ended_at IS NULL', [userId, patientId]));
    return (r.rowCount ?? 0) > 0;
  }

  async listPatientsFor(tenantId: string, userId: string): Promise<{ patientId: string; label: string }[]> {
    if (!UUID.test(userId)) return [];
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<{ patient_id: string; label: string }>(
      `SELECT r.patient_id, e.payload->>'label' AS label
         FROM cp.care_relationship r
         JOIN cp.patient_event e ON e.tenant_id = r.tenant_id AND e.patient_id = r.patient_id AND e.sequence = 0
        WHERE r.user_id = $1 AND r.ended_at IS NULL ORDER BY e.recorded_at_iso, r.patient_id`, [userId]));
    return r.rows.map((x) => ({ patientId: x.patient_id, label: x.label }));
  }
}
