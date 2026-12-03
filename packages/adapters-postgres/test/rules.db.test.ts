import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RuleError, describeRule, evaluateApproved, hashOf, parseDefinition, type GoldenCase, type ScoreDefinition } from '@care-pathway/rules';
import { PostgresRuleStore, SYNTHETIC_TENANT_A, SYNTHETIC_TENANT_B, SYNTHETIC_USERS, migrate, provisionAppRole, seedSynthetic, withTenant } from '../src/index.js';
import { createTestDb, type TestDb } from './support.js';

const user = (role: string, tenant = SYNTHETIC_TENANT_A) => SYNTHETIC_USERS.find((u) => u.role === role && u.tenantId === tenant)!;
const OWNER = user('clinical_owner'); const REVIEWER = user('second_reviewer'); const AUTHOR = user('author'); const ADMIN_B = user('administrator', SYNTHETIC_TENANT_B);
const ctx = (tenantId: string) => ({ tenantId, dataMode: 'synthetic' as const, appRole: 'care_app' });
const msg = async (p: Promise<unknown>) => { try { await p; return 'no error'; } catch (e) { return (e as Error).message; } };
const codeOf = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return e instanceof RuleError ? e.code : 'other'; } };

// Invented wording.
const def = (name = 'Test score'): ScoreDefinition => parseDefinition({
  kind: 'score', name, population: 'adult',
  components: [
    { id: 'alpha', label: 'Alpha', options: [{ id: 'a0', label: 'None', points: 0 }, { id: 'a1', label: 'Some', points: 1 }, { id: 'a2', label: 'Lots', points: 2 }] },
    { id: 'gamma', label: 'Gamma', options: [{ id: 'g0', label: 'No', points: 0 }, { id: 'g1', label: 'Yes', points: 1 }] },
  ],
  bands: [{ id: 'low', from: 0, to: 1, label: 'Low' }, { id: 'high', from: 2, to: 3, label: 'High' }],
});
const gold = (): GoldenCase[] => [
  { id: 'lowest', label: 'Bottom', answers: { alpha: 'a0', gamma: 'g0' }, expectedTotal: 0, expectedBand: 'low' },
  { id: 'middle', label: 'Edge of low', answers: { alpha: 'a1', gamma: 'g0' }, expectedTotal: 1, expectedBand: 'low' },
  { id: 'highest', label: 'Top', answers: { alpha: 'a2', gamma: 'g1' }, expectedTotal: 3, expectedBand: 'high' },
];

let db: TestDb; let store: PostgresRuleStore;
beforeAll(async () => {
  db = await createTestDb();
  await provisionAppRole(db.pool); await migrate(db.pool); await seedSynthetic(db.pool, 'care_app');
  store = new PostgresRuleStore(db.pool, 'synthetic', 'care_app');
});
afterAll(async () => { await db.drop(); });
const make = (name = 'Test score') => store.create(SYNTHETIC_TENANT_A, { name, createdBy: OWNER.id, definition: def(name), golden: gold(), note: 'first' });

describe('the rule tables', () => {
  it('force row-level security and cannot be changed or emptied, even by a superuser; the application role lacks the privilege', async () => {
    for (const t of ['rule', 'rule_version', 'rule_review']) {
      const f = await db.pool.query('SELECT relrowsecurity, relforcerowsecurity FROM pg_class WHERE oid = $1::regclass', [`cp.${t}`]);
      expect(f.rows[0], t).toEqual({ relrowsecurity: true, relforcerowsecurity: true });
      expect((await db.pool.query('SELECT has_table_privilege($1, $2, $3) AS p', ['care_app', `cp.${t}`, 'UPDATE'])).rows[0].p, t).toBe(false);
      expect((await db.pool.query('SELECT has_table_privilege($1, $2, $3) AS p', ['care_app', `cp.${t}`, 'DELETE'])).rows[0].p, t).toBe(false);
    }
    const rec = await make('Immutable');
    expect(await msg(db.pool.query("UPDATE cp.rule_version SET note = 'x' WHERE rule_id = $1", [rec.id]))).toMatch(/append-only|not allowed|cannot be/i);
    expect(await msg(db.pool.query('DELETE FROM cp.rule WHERE id = $1', [rec.id]))).toMatch(/append-only|not allowed|cannot be/i);
    expect(await msg(db.pool.query('TRUNCATE cp.rule_review CASCADE'))).toMatch(/append-only|not allowed|cannot be/i);
  });
  it('refuse malformed rows at the database level too', async () => {
    const rec = await make('Constraints');
    const insert = (sql: string, params: unknown[]) => msg(withTenant(db.pool, ctx(SYNTHETIC_TENANT_A), (c) => c.query(sql, params)));
    expect(await insert("INSERT INTO cp.rule (tenant_id, kind, name, created_by) VALUES ($1, 'dose', 'x', $2)", [SYNTHETIC_TENANT_A, OWNER.id])).toMatch(/check constraint/);
    expect(await insert("INSERT INTO cp.rule (tenant_id, kind, name, created_by) VALUES ($1, 'score', '', $2)", [SYNTHETIC_TENANT_A, OWNER.id])).toMatch(/check constraint/);
    expect(await insert("INSERT INTO cp.rule_version (tenant_id, rule_id, version, definition, golden, hash, authored_by) VALUES ($1, $2, 9, '{}', '[]', 'nothex', $3)", [SYNTHETIC_TENANT_A, rec.id, OWNER.id])).toMatch(/check constraint/);
    expect(await insert("INSERT INTO cp.rule_version (tenant_id, rule_id, version, definition, golden, hash, authored_by) VALUES ($1, $2, 0, '{}', '[]', $4, $3)", [SYNTHETIC_TENANT_A, rec.id, OWNER.id, 'a'.repeat(64)])).toMatch(/check constraint/);
    expect(await insert("INSERT INTO cp.rule_version (tenant_id, rule_id, version, definition, golden, hash, authored_by) VALUES ($1, $2, 1, '{}', '[]', $4, $3)", [SYNTHETIC_TENANT_A, rec.id, OWNER.id, 'a'.repeat(64)])).toMatch(/unique|duplicate/i);
    expect(await insert("INSERT INTO cp.rule_review (tenant_id, rule_id, version, hash, decision, reviewed_by) VALUES ($1, $2, 1, $4, 'maybe', $3)", [SYNTHETIC_TENANT_A, rec.id, REVIEWER.id, rec.versions[0]!.hash])).toMatch(/check constraint/);
  });
});

describe('creating rules and their versions', () => {
  it('stores a rule with its first version, and reads back exactly what was stored', async () => {
    const rec = await make('Round trip');
    expect(rec).toMatchObject({ name: 'Round trip', kind: 'score', createdBy: OWNER.id });
    expect(rec.versions).toHaveLength(1);
    expect(rec.versions[0]).toMatchObject({ version: 1, authoredBy: OWNER.id, note: 'first', hash: hashOf(def('Round trip'), gold()) });
    expect(rec.versions[0]!.definition).toEqual(def('Round trip'));
    expect(rec.versions[0]!.golden).toEqual(gold());
    expect(await store.get(SYNTHETIC_TENANT_A, rec.id)).toEqual(rec);
  });
  it('numbers new versions in order, and keeps every one', async () => {
    const rec = await make('Versions');
    const v2 = await store.addVersion(SYNTHETIC_TENANT_A, { ruleId: rec.id, definition: def('Versions edited'), golden: gold(), note: 'wording', authoredBy: OWNER.id });
    expect(v2.version).toBe(2);
    expect((await store.get(SYNTHETIC_TENANT_A, rec.id))!.versions.map((v) => v.version)).toEqual([1, 2]);
  });
  it('gives each of eight simultaneous saves its own version number', async () => {
    const rec = await make('Concurrent');
    const saved = await Promise.all(Array.from({ length: 8 }, (_, i) => store.addVersion(SYNTHETIC_TENANT_A, { ruleId: rec.id, definition: def(`Concurrent ${i}`), golden: gold(), note: `n${i}`, authoredBy: OWNER.id })));
    expect(saved.map((v) => v.version).sort((a, b) => a - b)).toEqual([2, 3, 4, 5, 6, 7, 8, 9]);
  });
  it('lists the newest rules first, up to a limit', async () => {
    const a = await make('List one'); const b = await make('List two');
    const l = await store.list(SYNTHETIC_TENANT_A, 200);
    expect(l.findIndex((r) => r.id === b.id)).toBeLessThan(l.findIndex((r) => r.id === a.id));
    expect((await store.list(SYNTHETIC_TENANT_A, 1))).toHaveLength(1);
  });
  it('says there is no such rule for an unknown or malformed id', async () => {
    expect(await store.get(SYNTHETIC_TENANT_A, 'not-a-uuid')).toBeNull();
    expect(await store.get(SYNTHETIC_TENANT_A, '00000000-0000-4000-8000-000000000000')).toBeNull();
    expect(await codeOf(store.addVersion(SYNTHETIC_TENANT_A, { ruleId: 'not-a-uuid', definition: def(), golden: gold(), note: '', authoredBy: OWNER.id }))).toBe('NOT_FOUND');
    expect(await codeOf(store.addVersion(SYNTHETIC_TENANT_A, { ruleId: '00000000-0000-4000-8000-000000000000', definition: def(), golden: gold(), note: '', authoredBy: OWNER.id }))).toBe('NOT_FOUND');
  });
});

describe('reviewing', () => {
  it('records a review with the hash of the version, and the pure lifecycle then reads it as approved', async () => {
    const rec = await make('Reviewed');
    const r = await store.addReview(SYNTHETIC_TENANT_A, { ruleId: rec.id, version: 1, decision: 'approve', note: 'checked the cases', reviewedBy: REVIEWER.id });
    expect(r).toMatchObject({ version: 1, decision: 'approve', reviewedBy: REVIEWER.id, hash: rec.versions[0]!.hash });
    const after = (await store.get(SYNTHETIC_TENANT_A, rec.id))!;
    expect(describeRule(after).state).toBe('approved');
    expect(evaluateApproved(after, { alpha: 'a2', gamma: 'g1' })).toMatchObject({ total: 3, band: { id: 'high' } });
  });
  it('refuses a review by the version\'s author, and of a version that does not exist', async () => {
    const rec = await make('Own work');
    expect(await codeOf(store.addReview(SYNTHETIC_TENANT_A, { ruleId: rec.id, version: 1, decision: 'approve', note: '', reviewedBy: OWNER.id }))).toBe('NOT_ALLOWED');
    expect(await codeOf(store.addReview(SYNTHETIC_TENANT_A, { ruleId: rec.id, version: 7, decision: 'approve', note: '', reviewedBy: REVIEWER.id }))).toBe('NOT_FOUND');
    expect(await codeOf(store.addReview(SYNTHETIC_TENANT_A, { ruleId: 'not-a-uuid', version: 1, decision: 'approve', note: '', reviewedBy: REVIEWER.id }))).toBe('NOT_FOUND');
    expect((await store.get(SYNTHETIC_TENANT_A, rec.id))!.reviews).toEqual([]);
  });
  it('is guarded by the database itself, whatever the application does: no review by the author, none with another version\'s hash', async () => {
    const rec = await make('Guarded');
    const v1 = rec.versions[0]!;
    const raw = (reviewer: string, hash: string, version = 1) => msg(withTenant(db.pool, ctx(SYNTHETIC_TENANT_A), (c) => c.query("INSERT INTO cp.rule_review (tenant_id, rule_id, version, hash, decision, reviewed_by) VALUES ($1, $2, $3, $4, 'approve', $5)", [SYNTHETIC_TENANT_A, rec.id, version, hash, reviewer])));
    expect(await raw(OWNER.id, v1.hash)).toMatch(/author of a version cannot review it/);
    expect(await raw(REVIEWER.id, 'b'.repeat(64))).toMatch(/must carry the hash of the version/);
    expect(await raw(REVIEWER.id, v1.hash, 9)).toMatch(/foreign key|no such version/i);
    expect(await raw(REVIEWER.id, v1.hash)).toBe('no error'); // the honest path still works
  });
  it('lets a request for changes and a later approval of the same version both be kept', async () => {
    const rec = await make('Changes');
    await store.addReview(SYNTHETIC_TENANT_A, { ruleId: rec.id, version: 1, decision: 'changes_requested', note: 'band names', reviewedBy: REVIEWER.id });
    expect(describeRule((await store.get(SYNTHETIC_TENANT_A, rec.id))!).state).toBe('changes_requested');
    await store.addReview(SYNTHETIC_TENANT_A, { ruleId: rec.id, version: 1, decision: 'approve', note: '', reviewedBy: AUTHOR.id });
    const after = (await store.get(SYNTHETIC_TENANT_A, rec.id))!;
    expect(after.reviews.map((r) => r.decision)).toEqual(['changes_requested', 'approve']);
    expect(describeRule(after).state).toBe('approved');
  });
});

describe('tenants', () => {
  it('see nothing of each other\'s rules, and cannot add to them', async () => {
    const rec = await make('Tenant A only');
    expect(await store.get(SYNTHETIC_TENANT_B, rec.id)).toBeNull();
    expect((await store.list(SYNTHETIC_TENANT_B, 50)).some((r) => r.id === rec.id)).toBe(false);
    expect(await codeOf(store.addVersion(SYNTHETIC_TENANT_B, { ruleId: rec.id, definition: def(), golden: gold(), note: '', authoredBy: ADMIN_B.id }))).toBe('NOT_FOUND');
    expect(await codeOf(store.addReview(SYNTHETIC_TENANT_B, { ruleId: rec.id, version: 1, decision: 'approve', note: '', reviewedBy: ADMIN_B.id }))).toBe('NOT_FOUND');
    expect(await msg(store.create(SYNTHETIC_TENANT_A, { name: 'Wrong tenant user', createdBy: ADMIN_B.id, definition: def(), golden: gold(), note: '' }))).toMatch(/foreign key|violates/);
  });
});
