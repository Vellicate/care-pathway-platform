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
    expect(r.rows.map((x) => x.version)).toEqual(['0001', '0002', '0003', '0004', '0005', '0006', '0007']);
  });
  it('refuse to continue if an applied migration was edited', async () => {
    const edited = MIGRATIONS.map((m) => ({ ...m, sql: m.sql + '\n-- edited' }));
    await expect(migrate(db.pool, edited)).rejects.toBeInstanceOf(MigrationChecksumError);
  });
  it('roll a failing migration back completely', async () => {
    const next = String(MIGRATIONS.length + 1).padStart(4, '0'); // numbered after the real ones, whatever their number
    const bad = [...MIGRATIONS, { version: next, name: 'bad', sql: 'CREATE TABLE cp.half_done (id int); SELECT 1/0;' }];
    await expect(migrate(db.pool, bad)).rejects.toThrow(/division by zero/);
    const t = await db.pool.query("SELECT to_regclass('cp.half_done') AS t");
    expect(t.rows[0].t).toBeNull();
    const v = await db.pool.query(`SELECT 1 FROM cp.schema_migrations WHERE version = '${next}'`);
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
    // Refused either by the data-mode trigger (it cannot find the row's tenant in this context) or, behind it, by row-level security.
    expect(m).toMatch(/row-level security|does not match its tenant/);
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

// ---------------------------------------------------------------------------------------------
import { checkDatabase, createPool, provisionAppLogin } from '../src/index.js';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { requireDb } from './support.js';

const LOGIN = 'care_app_login_test';
const strongPassword = () => randomBytes(24).toString('hex'); // 48 hex characters
const urlFor = (dbName: string, password: string) => {
  const u = new URL(requireDb());
  u.username = LOGIN; u.password = password; u.pathname = `/${dbName}`;
  return u.toString();
};

describe('application login and database safety check', () => {
  let pw: string;
  const pools: Pool[] = [];
  const track = (p: Pool) => { pools.push(p); return p; };
  afterAll(async () => {
    await Promise.all(pools.map((p) => p.end().catch(() => undefined)));
    const a = new Pool({ connectionString: requireDb(), max: 1 });
    await a.query(`DROP ROLE IF EXISTS ${LOGIN}`).catch(() => undefined);
    await a.end();
  });

  it('creates a login that is not a superuser, cannot create roles or databases, and cannot bypass row-level security', async () => {
    pw = strongPassword();
    await provisionAppLogin(db.pool, { login: LOGIN, password: pw });
    const r = await db.pool.query('SELECT rolcanlogin, rolsuper, rolcreaterole, rolcreatedb, rolbypassrls, rolreplication, rolconnlimit FROM pg_roles WHERE rolname = $1', [LOGIN]);
    expect(r.rows[0]).toEqual({ rolcanlogin: true, rolsuper: false, rolcreaterole: false, rolcreatedb: false, rolbypassrls: false, rolreplication: false, rolconnlimit: 8 });
    const m = await db.pool.query("SELECT 1 FROM pg_auth_members m JOIN pg_roles g ON g.oid = m.roleid JOIN pg_roles u ON u.oid = m.member WHERE g.rolname = 'care_app' AND u.rolname = $1", [LOGIN]);
    expect(m.rowCount).toBe(1);
  });

  it('refuses weak passwords and unsafe role names', async () => {
    await expect(provisionAppLogin(db.pool, { login: LOGIN, password: 'short' })).rejects.toThrow(/at least 24/);
    await expect(provisionAppLogin(db.pool, { login: 'x; drop', password: strongPassword() })).rejects.toThrow(/identifiers/);
  });

  it('health is OK for the application login on a migrated database', async () => {
    const app = track(createPool(urlFor(db.name, pw), 2));
    expect(await checkDatabase(app)).toEqual({ status: 'ok', reason: null });
  });

  it('health is DEGRADED for a superuser login: tenant isolation would not apply', async () => {
    expect(await checkDatabase(db.pool)).toEqual({ status: 'degraded', reason: 'database_user_too_privileged' });
  });

  it('the login cannot change the schema, delete, or see another tenant, but works through withTenant', async () => {
    const app = track(createPool(urlFor(db.name, pw), 2));
    expect(await msg(app.query('CREATE TABLE cp.sneaky (id int)'))).toMatch(/permission denied/);
    expect(await msg(app.query('DROP TABLE cp.tenant'))).toMatch(/must be owner|permission denied/);
    expect(await msg(app.query('DELETE FROM cp.app_user'))).toMatch(/permission denied/);
    expect((await app.query('SELECT 1 FROM cp.app_user')).rowCount).toBe(0); // no tenant context: nothing visible
    const n = await withTenant(app, ctx(tenantA), (c) => c.query('SELECT count(*)::int AS n FROM cp.app_user'));
    expect(n.rows[0].n).toBeGreaterThanOrEqual(2);
  });

  it('rotating the password locks out the old one', async () => {
    const old = pw;
    pw = strongPassword();
    await provisionAppLogin(db.pool, { login: LOGIN, password: pw });
    const oldPool = track(createPool(urlFor(db.name, old), 1));
    expect(await msg(oldPool.query('SELECT 1'))).toMatch(/password authentication failed/);
    const newPool = track(createPool(urlFor(db.name, pw), 1));
    expect((await newPool.query('SELECT 1 AS ok')).rows[0].ok).toBe(1);
  });

  it('health reports migrations_pending when migrations are missing', async () => {
    const fresh = await createTestDb();
    try {
      await migrate(fresh.pool, [MIGRATIONS[0]!]); // 0001 only: the login cannot read the ledger yet
      const app = track(createPool(urlFor(fresh.name, pw), 1));
      expect((await checkDatabase(app)).reason).toBe('migrations_pending');
      await migrate(fresh.pool); // applies 0002
      expect(await checkDatabase(app)).toEqual({ status: 'ok', reason: null });
    } finally { await fresh.drop(); }
  });

  it('health reports row_level_security_not_forced if protection was weakened', async () => {
    const fresh = await createTestDb();
    try {
      await migrate(fresh.pool);
      await fresh.pool.query('ALTER TABLE cp.app_user NO FORCE ROW LEVEL SECURITY');
      const app = track(createPool(urlFor(fresh.name, pw), 1));
      expect((await checkDatabase(app)).reason).toBe('row_level_security_not_forced');
    } finally { await fresh.drop(); }
  });

  it('health reports database_unreachable instead of crashing', async () => {
    const dead = track(createPool('postgresql://nobody:pw@127.0.0.1:1/none', 1));
    expect(await checkDatabase(dead)).toMatchObject({ status: 'degraded', reason: 'database_unreachable', cause: 'ECONNREFUSED' });
  });

  it('names the cause of a failed login, without any secret, so the right fix is obvious', async () => {
    const wrong = track(createPool(urlFor(db.name, 'wrongwrongwrongwrongwrongwrong1234'), 1));
    const h = await checkDatabase(wrong);
    expect(h).toMatchObject({ status: 'degraded', reason: 'database_unreachable', cause: '28P01' });
    expect(JSON.stringify(h)).not.toMatch(/wrongwrong|password|127\.0\.0\.1/i);
  });
});
