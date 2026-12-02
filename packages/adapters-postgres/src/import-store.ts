import { createHash } from 'node:crypto';
import type { ImportDecision, ImportJob, ImportStore, NewDecision, NewImportJob, ObjectStore } from '@care-pathway/imports';
import type { IntakeReport } from '@care-pathway/zip-intake';
import type { Pool } from 'pg';
import { withTenant, type DataMode } from './db.js';

interface JobRow {
  id: string; tenant_id: string; uploaded_by: string; upload_name: string; sha256: string; size_bytes: number; status: 'accepted' | 'refused';
  importer_version: string; limits_profile: string; object_stored: boolean; report: IntakeReport; created_at: Date;
}
const toJob = (r: JobRow): ImportJob => ({
  id: r.id, tenantId: r.tenant_id, uploadedBy: r.uploaded_by, uploadName: r.upload_name, sha256: r.sha256, sizeBytes: r.size_bytes, status: r.status,
  importerVersion: r.importer_version, limitsProfile: r.limits_profile, objectStored: r.object_stored, report: r.report, createdAt: r.created_at.toISOString(),
});
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

/** The original upload, content-addressed and immutable, per tenant. */
export class PostgresObjectStore implements ObjectStore {
  constructor(private readonly pool: Pool, private readonly dataMode: DataMode, private readonly appRole?: string) {}
  private ctx(tenantId: string) { return { tenantId, dataMode: this.dataMode, appRole: this.appRole }; }
  async put(tenantId: string, bytes: Buffer): Promise<{ sha256: string; sizeBytes: number }> {
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await withTenant(this.pool, this.ctx(tenantId), (c) => c.query('INSERT INTO cp.import_object (tenant_id, sha256, size_bytes, content) VALUES ($1,$2,$3,$4) ON CONFLICT (tenant_id, sha256) DO NOTHING', [tenantId, sha256, bytes.length, bytes]));
    return { sha256, sizeBytes: bytes.length };
  }
  async get(tenantId: string, sha256: string): Promise<Buffer | null> {
    if (!/^[0-9a-f]{64}$/.test(sha256)) return null;
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<{ content: Buffer }>('SELECT content FROM cp.import_object WHERE sha256 = $1', [sha256]));
    return r.rows[0]?.content ?? null;
  }
}

/** Import jobs (immutable) and the decisions recorded against them (append-only), inside the tenant's row-level security. */
export class PostgresImportStore implements ImportStore {
  constructor(private readonly pool: Pool, private readonly dataMode: DataMode, private readonly appRole?: string) {}
  private ctx(tenantId: string) { return { tenantId, dataMode: this.dataMode, appRole: this.appRole }; }

  async findExisting(tenantId: string, sha256: string, importerVersion: string, limitsProfile: string): Promise<ImportJob | null> {
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<JobRow>('SELECT * FROM cp.import_job WHERE sha256 = $1 AND importer_version = $2 AND limits_profile = $3', [sha256, importerVersion, limitsProfile]));
    return r.rows[0] ? toJob(r.rows[0]) : null;
  }

  async create(tenantId: string, job: NewImportJob): Promise<ImportJob> {
    try {
      const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<JobRow>(
        `INSERT INTO cp.import_job (tenant_id, uploaded_by, upload_name, sha256, size_bytes, status, importer_version, limits_profile, object_stored, report)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [tenantId, job.uploadedBy, job.uploadName, job.sha256, job.sizeBytes, job.status, job.importerVersion, job.limitsProfile, job.objectStored, JSON.stringify(job.report)]));
      return toJob(r.rows[0]!);
    } catch (e) {
      // Two uploads of the same bytes at once: the second finds the first (identical bytes give one job).
      if ((e as { code?: string }).code === '23505') {
        const existing = await this.findExisting(tenantId, job.sha256, job.importerVersion, job.limitsProfile);
        if (existing) return existing;
      }
      throw e;
    }
  }

  async get(tenantId: string, id: string): Promise<ImportJob | null> {
    if (!UUID.test(id)) return null;
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<JobRow>('SELECT * FROM cp.import_job WHERE id = $1', [id]));
    return r.rows[0] ? toJob(r.rows[0]) : null;
  }

  async list(tenantId: string, limit: number): Promise<ImportJob[]> {
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<JobRow>('SELECT * FROM cp.import_job ORDER BY created_at DESC, id LIMIT $1', [Math.max(1, Math.min(limit, 200))]));
    return r.rows.map(toJob);
  }

  async addDecision(tenantId: string, d: NewDecision): Promise<ImportDecision> {
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<{ seq: string; id: string; decided_at: Date }>(
      'INSERT INTO cp.import_decision (tenant_id, import_id, kind, subject, choice, note, decided_by) VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING seq, id, decided_at',
      [tenantId, d.importId, d.kind, d.subject, JSON.stringify(d.choice), d.note, d.decidedBy]));
    const row = r.rows[0]!;
    return { seq: Number(row.seq), id: row.id, importId: d.importId, kind: d.kind, subject: d.subject, choice: d.choice, note: d.note, decidedBy: d.decidedBy, decidedAt: row.decided_at.toISOString() };
  }

  async decisions(tenantId: string, importId: string): Promise<ImportDecision[]> {
    if (!UUID.test(importId)) return [];
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<{ seq: string; id: string; import_id: string; kind: ImportDecision['kind']; subject: string; choice: Record<string, unknown>; note: string; decided_by: string; decided_at: Date }>(
      'SELECT seq, id, import_id, kind, subject, choice, note, decided_by, decided_at FROM cp.import_decision WHERE import_id = $1 ORDER BY seq', [importId]));
    return r.rows.map((x) => ({ seq: Number(x.seq), id: x.id, importId: x.import_id, kind: x.kind, subject: x.subject, choice: x.choice, note: x.note, decidedBy: x.decided_by, decidedAt: x.decided_at.toISOString() }));
  }
}
