import { RuleError, hashOf, type GoldenCase, type NewReview, type NewRule, type NewVersion, type RuleRecord, type RuleReview, type RuleStore, type RuleVersion, type ScoreDefinition } from '@care-pathway/rules';
import type { Pool, PoolClient } from 'pg';
import { withTenant, type DataMode } from './db.js';

interface RuleRow { id: string; name: string; created_by: string; created_at: Date }
interface VersionRow { seq: string; id: string; rule_id: string; version: number; definition: ScoreDefinition; golden: GoldenCase[]; hash: string; note: string; authored_by: string; created_at: Date }
interface ReviewRow { seq: string; id: string; rule_id: string; version: number; hash: string; decision: 'approve' | 'changes_requested'; note: string; reviewed_by: string; created_at: Date }
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const toVersion = (r: VersionRow): RuleVersion => ({ seq: Number(r.seq), id: r.id, ruleId: r.rule_id, version: r.version, definition: r.definition, golden: r.golden, hash: r.hash, note: r.note, authoredBy: r.authored_by, createdAt: r.created_at.toISOString() });
const toReview = (r: ReviewRow): RuleReview => ({ seq: Number(r.seq), id: r.id, ruleId: r.rule_id, version: r.version, hash: r.hash, decision: r.decision, note: r.note, reviewedBy: r.reviewed_by, createdAt: r.created_at.toISOString() });
const SELECT_VERSION = 'SELECT seq, id, rule_id, version, definition, golden, hash, note, authored_by, created_at FROM cp.rule_version';
const SELECT_REVIEW = 'SELECT seq, id, rule_id, version, hash, decision, note, reviewed_by, created_at FROM cp.rule_review';

/** Rules, their versions and the reviews of them, inside the tenant's row-level security. Append-only; the database also refuses a review by the author. */
export class PostgresRuleStore implements RuleStore {
  constructor(private readonly pool: Pool, private readonly dataMode: DataMode, private readonly appRole?: string) {}
  private ctx(tenantId: string) { return { tenantId, dataMode: this.dataMode, appRole: this.appRole }; }

  private async load(c: PoolClient, ids: string[]): Promise<RuleRecord[]> {
    if (ids.length === 0) return [];
    const [rules, versions, reviews] = await Promise.all([
      c.query<RuleRow>('SELECT id, name, created_by, created_at FROM cp.rule WHERE id = ANY($1::uuid[])', [ids]),
      c.query<VersionRow>(`${SELECT_VERSION} WHERE rule_id = ANY($1::uuid[]) ORDER BY version`, [ids]),
      c.query<ReviewRow>(`${SELECT_REVIEW} WHERE rule_id = ANY($1::uuid[]) ORDER BY seq`, [ids]),
    ]);
    return ids.flatMap((id) => {
      const r = rules.rows.find((x) => x.id === id);
      return r ? [{ id, kind: 'score' as const, name: r.name, createdBy: r.created_by, createdAt: r.created_at.toISOString(), versions: versions.rows.filter((v) => v.rule_id === id).map(toVersion), reviews: reviews.rows.filter((v) => v.rule_id === id).map(toReview) }] : [];
    });
  }

  async create(tenantId: string, n: NewRule): Promise<RuleRecord> {
    const id = await withTenant(this.pool, this.ctx(tenantId), async (c) => {
      const r = await c.query<{ id: string }>('INSERT INTO cp.rule (tenant_id, kind, name, created_by) VALUES ($1, $2, $3, $4) RETURNING id', [tenantId, 'score', n.name, n.createdBy]);
      const rid = r.rows[0]!.id;
      await c.query('INSERT INTO cp.rule_version (tenant_id, rule_id, version, definition, golden, hash, note, authored_by) VALUES ($1, $2, 1, $3, $4, $5, $6, $7)', [tenantId, rid, JSON.stringify(n.definition), JSON.stringify(n.golden), hashOf(n.definition, n.golden), n.note, n.createdBy]);
      return rid;
    });
    return (await this.get(tenantId, id))!;
  }

  async addVersion(tenantId: string, n: NewVersion): Promise<RuleVersion> {
    if (!UUID.test(n.ruleId)) throw new RuleError('NOT_FOUND', 'There is no such rule.');
    return withTenant(this.pool, this.ctx(tenantId), async (c) => {
      // Two people saving at once are taken one after the other, so version numbers never collide.
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`rule:${n.ruleId}`]);
      const exists = await c.query('SELECT 1 FROM cp.rule WHERE id = $1', [n.ruleId]);
      if (exists.rowCount === 0) throw new RuleError('NOT_FOUND', 'There is no such rule.');
      const r = await c.query<VersionRow>(
        `INSERT INTO cp.rule_version (tenant_id, rule_id, version, definition, golden, hash, note, authored_by)
         SELECT $1, $2, COALESCE(MAX(version), 0) + 1, $3, $4, $5, $6, $7 FROM cp.rule_version WHERE rule_id = $2
         RETURNING seq, id, rule_id, version, definition, golden, hash, note, authored_by, created_at`,
        [tenantId, n.ruleId, JSON.stringify(n.definition), JSON.stringify(n.golden), hashOf(n.definition, n.golden), n.note, n.authoredBy]);
      return toVersion(r.rows[0]!);
    });
  }

  async addReview(tenantId: string, n: NewReview): Promise<RuleReview> {
    if (!UUID.test(n.ruleId)) throw new RuleError('NOT_FOUND', 'There is no such version of this rule.');
    try {
      return await withTenant(this.pool, this.ctx(tenantId), async (c) => {
        // The hash is taken from the stored version, never from the reviewer.
        const r = await c.query<ReviewRow>(
          `INSERT INTO cp.rule_review (tenant_id, rule_id, version, hash, decision, note, reviewed_by)
           SELECT $1, v.rule_id, v.version, v.hash, $4, $5, $6 FROM cp.rule_version v WHERE v.rule_id = $2 AND v.version = $3
           RETURNING seq, id, rule_id, version, hash, decision, note, reviewed_by, created_at`,
          [tenantId, n.ruleId, n.version, n.decision, n.note, n.reviewedBy]);
        if (r.rowCount === 0) throw new RuleError('NOT_FOUND', 'There is no such version of this rule.');
        return toReview(r.rows[0]!);
      });
    } catch (e) {
      if (e instanceof RuleError) throw e;
      if ((e as { code?: string }).code === '23514' && /author of a version/.test((e as Error).message)) throw new RuleError('NOT_ALLOWED', 'The author of a version cannot review it.');
      throw e;
    }
  }

  async get(tenantId: string, id: string): Promise<RuleRecord | null> {
    if (!UUID.test(id)) return null;
    return (await withTenant(this.pool, this.ctx(tenantId), (c) => this.load(c, [id])))[0] ?? null;
  }

  async list(tenantId: string, limit: number): Promise<RuleRecord[]> {
    return withTenant(this.pool, this.ctx(tenantId), async (c) => {
      const ids = await c.query<{ id: string }>('SELECT id FROM cp.rule ORDER BY created_at DESC, id LIMIT $1', [Math.max(1, Math.min(limit, 200))]);
      return this.load(c, ids.rows.map((x) => x.id));
    });
  }
}
