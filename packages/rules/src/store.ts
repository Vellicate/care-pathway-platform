import { randomUUID } from 'node:crypto';
import { hashOf } from './score.js';
import { RuleError, type GoldenCase, type RuleRecord, type RuleReview, type RuleVersion, type ScoreDefinition } from './types.js';

export interface NewRule { readonly name: string; readonly createdBy: string; readonly definition: ScoreDefinition; readonly golden: readonly GoldenCase[]; readonly note: string }
export interface NewVersion { readonly ruleId: string; readonly definition: ScoreDefinition; readonly golden: readonly GoldenCase[]; readonly note: string; readonly authoredBy: string }
/** The store works out the hash of the version being reviewed itself: the reviewer says which version, never which content. */
export interface NewReview { readonly ruleId: string; readonly version: number; readonly decision: 'approve' | 'changes_requested'; readonly note: string; readonly reviewedBy: string }

/** Append-only: versions and reviews are added, never changed or removed. The database keeps the same contract. */
export interface RuleStore {
  create(tenantId: string, n: NewRule): Promise<RuleRecord>;
  addVersion(tenantId: string, n: NewVersion): Promise<RuleVersion>;
  addReview(tenantId: string, n: NewReview): Promise<RuleReview>;
  get(tenantId: string, id: string): Promise<RuleRecord | null>;
  list(tenantId: string, limit: number): Promise<RuleRecord[]>;
}

export class InMemoryRuleStore implements RuleStore {
  private rules = new Map<string, { id: string; name: string; createdBy: string; createdAt: string; tenantId: string }>();
  private versions: RuleVersion[] = []; private reviews: RuleReview[] = []; private tenantOf = new Map<string, string>(); private seq = 0;

  private record(tenantId: string, id: string): RuleRecord | null {
    const r = this.rules.get(id);
    if (!r || r.tenantId !== tenantId) return null;
    return { id: r.id, kind: 'score', name: r.name, createdBy: r.createdBy, createdAt: r.createdAt, versions: this.versions.filter((v) => v.ruleId === id).sort((a, b) => a.version - b.version), reviews: this.reviews.filter((x) => x.ruleId === id).sort((a, b) => a.seq - b.seq) };
  }
  async create(tenantId: string, n: NewRule): Promise<RuleRecord> {
    const id = randomUUID(); const at = new Date().toISOString();
    this.rules.set(id, { id, name: n.name, createdBy: n.createdBy, createdAt: at, tenantId });
    this.versions.push({ seq: ++this.seq, id: randomUUID(), ruleId: id, version: 1, definition: n.definition, golden: n.golden, hash: hashOf(n.definition, n.golden), note: n.note, authoredBy: n.createdBy, createdAt: at });
    return this.record(tenantId, id)!;
  }
  async addVersion(tenantId: string, n: NewVersion): Promise<RuleVersion> {
    const rec = this.record(tenantId, n.ruleId);
    if (!rec) throw new RuleError('NOT_FOUND', 'There is no such rule.');
    const v: RuleVersion = { seq: ++this.seq, id: randomUUID(), ruleId: n.ruleId, version: Math.max(...rec.versions.map((x) => x.version)) + 1, definition: n.definition, golden: n.golden, hash: hashOf(n.definition, n.golden), note: n.note, authoredBy: n.authoredBy, createdAt: new Date().toISOString() };
    this.versions.push(v);
    return v;
  }
  async addReview(tenantId: string, n: NewReview): Promise<RuleReview> {
    const rec = this.record(tenantId, n.ruleId);
    const v = rec?.versions.find((x) => x.version === n.version);
    if (!rec || !v) throw new RuleError('NOT_FOUND', 'There is no such version of this rule.');
    if (v.authoredBy === n.reviewedBy) throw new RuleError('NOT_ALLOWED', 'The author of a version cannot review it.');
    const r: RuleReview = { seq: ++this.seq, id: randomUUID(), ruleId: n.ruleId, version: n.version, hash: v.hash, decision: n.decision, note: n.note, reviewedBy: n.reviewedBy, createdAt: new Date().toISOString() };
    this.reviews.push(r);
    return r;
  }
  async get(tenantId: string, id: string): Promise<RuleRecord | null> { return this.record(tenantId, id); }
  async list(tenantId: string, limit: number): Promise<RuleRecord[]> {
    return [...this.rules.values()].filter((r) => r.tenantId === tenantId).sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1)).slice(0, limit).map((r) => this.record(tenantId, r.id)!);
  }
}
