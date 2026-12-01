import { createHash } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SessionError, SessionService } from '@care-pathway/sessions';
import {
  PostgresDirectory, PostgresSessionStore, SYNTHETIC_TENANT_A, SYNTHETIC_TENANT_B, SYNTHETIC_USERS,
  migrate, provisionAppRole, seedSynthetic, withTenant,
} from '../src/index.js';
import { createTestDb, type TestDb } from './support.js';

const ADMIN_A = SYNTHETIC_USERS.find((u) => u.role === 'administrator' && u.tenantId === SYNTHETIC_TENANT_A)!;
const AUTHOR_A = SYNTHETIC_USERS.find((u) => u.role === 'author')!;
const ADMIN_B = SYNTHETIC_USERS.find((u) => u.tenantId === SYNTHETIC_TENANT_B)!;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return e instanceof SessionError ? e.code : (e as Error).message; } };

let db: TestDb;
let dir: PostgresDirectory;
let store: PostgresSessionStore;
let svc: SessionService;

beforeAll(async () => {
  db = await createTestDb();
  await provisionAppRole(db.pool);
  await migrate(db.pool);
  await seedSynthetic(db.pool, 'care_app');
  dir = new PostgresDirectory(db.pool, 'synthetic', 'care_app');
  store = new PostgresSessionStore(db.pool, 'synthetic', 'care_app');
  svc = new SessionService(store);
});
afterAll(async () => { await db.drop(); });

const create = (u: { id: string; tenantId: string }, over = {}) =>
  svc.create({ userId: u.id, tenantId: u.tenantId, deviceId: 'dev-1', sessionClass: 'standard', authAssurance: 'basic', ...over });

describe('the new tables are tenant-isolated', () => {
  it('force row-level security on roles, sessions and tokens', async () => {
    const r = await db.pool.query("SELECT relname, relforcerowsecurity FROM pg_class WHERE relnamespace = 'cp'::regnamespace AND relname IN ('role_assignment','session','session_token')");
    expect(r.rows).toHaveLength(3);
    for (const row of r.rows) expect(row.relforcerowsecurity).toBe(true);
  });
});

describe('synthetic seed', () => {
  it('is repeatable, and gives each tenant only its own users and roles', async () => {
    expect(await seedSynthetic(db.pool, 'care_app')).toEqual({ tenants: 2, users: SYNTHETIC_USERS.length });
    const a = await withTenant(db.pool, { tenantId: SYNTHETIC_TENANT_A, dataMode: 'synthetic', appRole: 'care_app' }, (c) => c.query('SELECT count(*)::int AS n FROM cp.app_user'));
    const b = await withTenant(db.pool, { tenantId: SYNTHETIC_TENANT_B, dataMode: 'synthetic', appRole: 'care_app' }, (c) => c.query('SELECT count(*)::int AS n FROM cp.app_user'));
    expect(a.rows[0].n).toBe(5);
    expect(b.rows[0].n).toBe(1);
  });
  it('only creates obviously synthetic people', async () => {
    for (const u of SYNTHETIC_USERS) expect(u.name.startsWith('Synthetic')).toBe(true);
  });
});

describe('directory', () => {
  it('returns a user and their roles inside the tenant only', async () => {
    expect(await dir.rolesFor(SYNTHETIC_TENANT_A, ADMIN_A.id)).toEqual(['administrator']);
    expect((await dir.getUser(SYNTHETIC_TENANT_A, ADMIN_A.id))?.synthetic).toBe(true);
    expect(await dir.rolesFor(SYNTHETIC_TENANT_B, ADMIN_A.id)).toEqual([]); // another tenant cannot see them
    expect(await dir.getUser(SYNTHETIC_TENANT_B, ADMIN_A.id)).toBeNull();
    expect(await dir.rolesFor(SYNTHETIC_TENANT_A, 'not-a-uuid')).toEqual([]);
  });
  it('grants a role, and the grant shows up; unknown roles are refused', async () => {
    await dir.grantRole(SYNTHETIC_TENANT_A, { userId: AUTHOR_A.id, role: 'specialty_reviewer', grantedBy: ADMIN_A.id });
    expect(await dir.rolesFor(SYNTHETIC_TENANT_A, AUTHOR_A.id)).toEqual(['author', 'specialty_reviewer']);
    await expect(dir.grantRole(SYNTHETIC_TENANT_A, { userId: AUTHOR_A.id, role: 'root' as never, grantedBy: ADMIN_A.id })).rejects.toThrow(/unknown role/);
  });
  it('cannot grant a role to a user of another tenant, nor have another tenant\'s user do the granting', async () => {
    await expect(dir.grantRole(SYNTHETIC_TENANT_A, { userId: ADMIN_B.id, role: 'administrator', grantedBy: ADMIN_A.id })).rejects.toThrow(/foreign key|violates/);
    await expect(dir.grantRole(SYNTHETIC_TENANT_A, { userId: AUTHOR_A.id, role: 'administrator', grantedBy: ADMIN_B.id })).rejects.toThrow(/foreign key|violates/);
  });
  it('cannot start a session in one tenant for a user of another', async () => {
    await expect(svc.create({ userId: ADMIN_B.id, tenantId: SYNTHETIC_TENANT_A, deviceId: 'd', sessionClass: 'standard', authAssurance: 'basic' })).rejects.toThrow(/foreign key|violates/);
  });
});

describe('sessions on PostgreSQL', () => {
  it('stores only hashes of the tokens', async () => {
    const t = await create(ADMIN_A);
    const rows = await withTenant(db.pool, { tenantId: SYNTHETIC_TENANT_A, dataMode: 'synthetic', appRole: 'care_app' }, (c) => c.query('SELECT hash, kind FROM cp.session_token WHERE session_id = $1', [t.sessionId]));
    const hashes = rows.rows.map((r) => r.hash);
    expect(hashes).toContain(sha(t.accessToken));
    expect(hashes).toContain(sha(t.refreshToken));
    expect(hashes).not.toContain(t.accessToken);
    expect(JSON.stringify(rows.rows)).not.toContain(t.accessToken.split('.')[1]);
  });
  it('authenticates, rotates, and treats reuse of a spent refresh token as theft', async () => {
    const a = await create(ADMIN_A);
    expect((await svc.authenticate(a.accessToken)).userId).toBe(ADMIN_A.id);
    const b = await svc.refresh(a.refreshToken, 'dev-1');
    expect(await code(svc.refresh(a.refreshToken, 'dev-1'))).toBe('REUSE_DETECTED');
    expect(await code(svc.authenticate(b.accessToken))).toBe('REVOKED');
  });
  it('lets exactly one of two simultaneous refreshes win', async () => {
    const a = await create(ADMIN_A);
    const results = await Promise.all([code(svc.refresh(a.refreshToken, 'dev-1')), code(svc.refresh(a.refreshToken, 'dev-1'))]);
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
  });
  it('records a fresh step-up and device trust', async () => {
    const a = await create(ADMIN_A, { deviceTrusted: true });
    await svc.stepUp(SYNTHETIC_TENANT_A, a.sessionId, { method: 'passkey', verifiedAt: new Date().toISOString() });
    const claims = await svc.authenticate(a.accessToken);
    expect(claims).toMatchObject({ authAssurance: 'strong', deviceTrusted: true });
    expect(claims.stepUpAt).toBeTruthy();
  });
  it('revokes one session or all of a user\'s sessions', async () => {
    const a = await create(AUTHOR_A); const b = await create(AUTHOR_A);
    await svc.revoke(SYNTHETIC_TENANT_A, a.sessionId);
    expect(await code(svc.authenticate(a.accessToken))).toBe('REVOKED');
    expect(await svc.revokeAllForUser(SYNTHETIC_TENANT_A, AUTHOR_A.id)).toBeGreaterThanOrEqual(1);
    expect(await code(svc.authenticate(b.accessToken))).toBe('REVOKED');
  });
  it('cannot use one tenant\'s token against another tenant', async () => {
    const a = await create(ADMIN_A);
    const forged = `${SYNTHETIC_TENANT_B}.${a.accessToken.split('.')[1]}`; // right secret, wrong tenant
    expect(await code(svc.authenticate(forged))).toBe('INVALID_TOKEN');
    const seenFromB = await withTenant(db.pool, { tenantId: SYNTHETIC_TENANT_B, dataMode: 'synthetic', appRole: 'care_app' }, (c) => c.query('SELECT count(*)::int AS n FROM cp.session_token WHERE hash = $1', [sha(a.accessToken)]));
    expect(seenFromB.rows[0].n).toBe(0);
  });
});
