import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { AuditValidationError, verifyChain } from '@care-pathway/audit';
import { MIGRATIONS, MigrationChecksumError, PostgresAuditStore, createTenant, migrate, provisionAppRole, withTenant, type TenantContext } from '../src/index.js';
import { createTestDb, type TestDb } from './support.js';

let db: TestDb;
let tenantA: string;
let tenantB: string;
const ctx = (tenantId: string): TenantContext => ({ tenantId, dataMode: 'synthetic', appRole: 'care_app' });
const msg = async (p: Promise<unknown>) => { try { await p; return 'no error'; } catch (e) { return (e as Error).message; } };

beforeAll(async () => {
  db = await createTestDb();
  await provisionAppRole(db.pool);
  await migrate(db.pool);
  tenantA = await createTenant(db.pool, { name: 'Synthetic Hospital A', synthetic: true });
  tenantB = await createTenant(db.pool, { name: 'Synthetic Hospital B', synthetic: true });
});
afterAll(async () => { await db.drop(); });

describe('migrations', () => {
  it('apply once and are idempotent', async () => {
    expect(await migrate(db.pool)).toEqual([]);
    const r = await db.pool.query('SELECT version FROM cp.schema_migrations ORDER BY version');
    expect(r.rows.map((x) => x.version)).toEqual(['0001']);
  });
  it('refuse to continue if an applied migration was edited', async () => {
    const edited = MIGRATIONS.map((m) => ({ ...m, sql: m.sql + '\n-- edited' }));
    await expect(migrate(db.pool, edited)).rejects.toBeInstanceOf(MigrationChecksumError);
  });
  it('roll a failing migration back completely', async () => {
    const bad = [...MIGRATIONS, { version: '0002', name: 'bad', sql: 'CREATE TABLE cp.half_done (id int); SELECT 1/0;' }];
    await expect(migrate(db.pool, bad)).rejects.toThrow(/division by zero/);
    const t = await db.pool.query("SELECT to_regclass('cp.half_done') AS t");
    expect(t.rows[0].t).toBeNull();
    const v = await db.pool.query("SELECT 1 FROM cp.schema_migrations WHERE version = '0002'");
    expect(v.rowCount).toBe(0);
  });
  it('force row-level security on every tenant table', async () => {
    const r = await db.pool.query("SELECT relname, relrowsecurity, relforcerowsecurity FROM pg_class WHERE relnamespace = 'cp'::regnamespace AND relname IN ('tenant','app_user','audit_event')");
    expect(r.rows).toHaveLength(3);
    for (const row of r.rows) { expect(row.relrowsecurity).toBe(true); expect(row.relforcerowsecurity).toBe(true); }
  });
});

describe('tenant isolation (row-level security)', () => {
  it('shows each tenant only its own rows, and none without a tenant context', async () => {
    await withTenant(db.pool, ctx(tenantA), (c) => c.query("INSERT INTO cp.app_user (tenant_id, display_name, synthetic) VALUES ($1, 'Synthetic A1', true), ($1, 'Synthetic A2', true)", [tenantA]));
    await withTenant(db.pool, ctx(tenantB), (c) => c.query("INSERT INTO cp.app_user (tenant_id, display_name, synthetic) VALUES ($1, 'Synthetic B1', true)", [tenantB]));
    const a = await withTenant(db.pool, ctx(tenantA), (c) => c.query('SELECT display_name FROM cp.app_user ORDER BY display_name'));
    const b = await withTenant(db.pool, ctx(tenantB), (c) => c.query('SELECT display_name FROM cp.app_user ORDER BY display_name'));
    expect(a.rows.map((r) => r.display_name)).toEqual(['Synthetic A1', 'Synthetic A2']);
    expect(b.rows.map((r) => r.display_name)).toEqual(['Synthetic B1']);
    // No tenant context at all, acting as the application role: nothing is visible.
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN'); await c.query('SET LOCAL ROLE care_app');
      expect((await c.query('SELECT 1 FROM cp.app_user')).rowCount).toBe(0);
      expect((await c.query('SELECT 1 FROM cp.tenant')).rowCount).toBe(0);
      await c.query('ROLLBACK');
    } finally { c.release(); }
  });
  it('refuses to write a row into another tenant', async () => {
    const m = await msg(withTenant(db.pool, ctx(tenantA), (c) => c.query("INSERT INTO cp.app_user (tenant_id, display_name, synthetic) VALUES ($1, 'Intruder', true)", [tenantB])));
    expect(m).toMatch(/row-level security/);
  });
  it('cannot update or see another tenant\'s rows', async () => {
    const r = await withTenant(db.pool, ctx(tenantA), (c) => c.query("UPDATE cp.app_user SET display_name = 'Hijacked' WHERE tenant_id = $1", [tenantB]));
    expect(r.rowCount).toBe(0);
    const b = await withTenant(db.pool, ctx(tenantB), (c) => c.query('SELECT display_name FROM cp.app_user'));
    expect(b.rows.map((x) => x.display_name)).toEqual(['Synthetic B1']);
  });
  it('does not leak context between pooled connections', async () => {
    const pool = db.pool;
    for (let i = 0; i < 20; i++) {
      const t = i % 2 === 0 ? tenantA : tenantB;
      const r = await withTenant(pool, ctx(t), (c) => c.query('SELECT count(*)::int AS n FROM cp.app_user'));
      expect(r.rows[0].n).toBe(t === tenantA ? 2 : 1);
    }
  });
  it('validates the tenant identifier and the role name before use', async () => {
    await expect(withTenant(db.pool, { tenantId: "x'; DROP TABLE cp.tenant;--", dataMode: 'synthetic' }, async () => 1)).rejects.toThrow(/UUID/);
    await expect(withTenant(db.pool, { tenantId: tenantA, dataMode: 'synthetic', appRole: 'care_app; DROP' }, async () => 1)).rejects.toThrow(/identifier/);
  });
});

describe('data-mode guard in the database', () => {
  it('refuses a non-synthetic row in synthetic mode', async () => {
    const m = await msg(withTenant(db.pool, ctx(tenantA), (c) => c.query("INSERT INTO cp.app_user (tenant_id, display_name, synthetic) VALUES ($1, 'Real Person', false)", [tenantA])));
    expect(m).toMatch(/non-synthetic row refused in synthetic data mode/);
  });
  it('refuses a synthetic row in real mode', async () => {
    const m = await msg(withTenant(db.pool, { tenantId: tenantA, dataMode: 'real', appRole: 'care_app' }, (c) => c.query("INSERT INTO cp.app_user (tenant_id, display_name, synthetic) VALUES ($1, 'Fake', true)", [tenantA])));
    expect(m).toMatch(/synthetic row refused in real data mode/);
  });
  it('refuses any write when the mode has not been declared', async () => {
    const c = await db.pool.connect();
    try {
      await c.query('BEGIN'); await c.query('SET LOCAL ROLE care_app');
      await c.query("SELECT set_config('care_pathway.tenant_id', $1, true)", [tenantA]);
      const m = await msg(c.query("INSERT INTO cp.app_user (tenant_id, display_name, synthetic) VALUES ($1, 'No mode', true)", [tenantA]));
      expect(m).toMatch(/data_mode is not set/);
      await c.query('ROLLBACK');
    } finally { c.release(); }
  });
  it('refuses to flip an existing row from synthetic to real', async () => {
    const m = await msg(withTenant(db.pool, ctx(tenantA), (c) => c.query("UPDATE cp.app_user SET synthetic = false WHERE tenant_id = $1", [tenantA])));
    expect(m).toMatch(/non-synthetic row refused/);
  });
});

describe('least privilege', () => {
  it('lets the application role neither delete tenants or users nor change the audit log', async () => {
    expect(await msg(withTenant(db.pool, ctx(tenantA), (c) => c.query('DELETE FROM cp.tenant')))).toMatch(/permission denied/);
    expect(await msg(withTenant(db.pool, ctx(tenantA), (c) => c.query('DELETE FROM cp.app_user')))).toMatch(/permission denied/);
    expect(await msg(withTenant(db.pool, ctx(tenantA), (c) => c.query("UPDATE cp.audit_event SET outcome = 'success'")))).toMatch(/permission denied/);
  });
});

describe('durable audit log', () => {
  const input = { actorId: 'user:synthetic-001', action: 'package.release', resourceType: 'package_version', resourceId: 'pv_0001', outcome: 'success', correlationId: 'corr-0001' } as const;
  let store: PostgresAuditStore;
  beforeAll(() => { store = new PostgresAuditStore(db.pool, () => new Date('2026-11-23T10:00:00.000Z')); });

  it('chains events per tenant and verifies', async () => {
    const e0 = await store.append(ctx(tenantA), input);
    const e1 = await store.append(ctx(tenantA), { ...input, resourceId: 'pv_0002', refs: { status: '200' } });
    expect(e0.sequence).toBe(0);
    expect(e1.previousHash).toBe(e0.hash);
    expect((await store.verify(ctx(tenantA))).ok).toBe(true);
    expect(await store.events(ctx(tenantB))).toHaveLength(0); // other tenant sees nothing
    const b0 = await store.append(ctx(tenantB), input);
    expect(b0.sequence).toBe(0); // separate chain
  });
  it('keeps one unbroken chain under concurrent writers', async () => {
    await Promise.all(Array.from({ length: 20 }, (_, i) => store.append(ctx(tenantA), { ...input, resourceId: `pv_c${i}` })));
    const events = await store.events(ctx(tenantA));
    expect(events.map((e) => e.sequence)).toEqual(events.map((_, i) => i));
    expect(verifyChain(events).ok).toBe(true);
    expect(events).toHaveLength(22);
  });
  it('refuses free text before anything is written', async () => {
    const before = (await store.events(ctx(tenantA))).length;
    await expect(store.append(ctx(tenantA), { ...input, resourceId: 'Patient has chest pain' })).rejects.toBeInstanceOf(AuditValidationError);
    expect((await store.events(ctx(tenantA))).length).toBe(before);
  });
  it('blocks update, delete and truncate even for a superuser, through triggers', async () => {
    expect(await msg(db.pool.query("UPDATE cp.audit_event SET outcome = 'denied'"))).toMatch(/append-only/);
    expect(await msg(db.pool.query('DELETE FROM cp.audit_event'))).toMatch(/append-only/);
    expect(await msg(db.pool.query('TRUNCATE cp.audit_event'))).toMatch(/append-only/);
  });
  it('still detects tampering by someone who bypasses the triggers', async () => {
    const c = await db.pool.connect();
    try {
      await c.query('ALTER TABLE cp.audit_event DISABLE TRIGGER audit_event_no_update');
      await c.query("SET LOCAL row_security = off").catch(() => undefined);
      await c.query("SELECT set_config('care_pathway.tenant_id', $1, false)", [tenantB]);
      await c.query("UPDATE cp.audit_event SET outcome = 'denied' WHERE tenant_id = $1 AND sequence = 0", [tenantB]);
      await c.query('ALTER TABLE cp.audit_event ENABLE TRIGGER audit_event_no_update');
    } finally { c.release(); }
    const v = await store.verify(ctx(tenantB));
    expect(v.ok).toBe(false);
    expect(v.brokenAt).toBe(0);
  });
});
