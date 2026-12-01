import { Pool, type PoolClient } from 'pg';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;

export type DataMode = 'synthetic' | 'real';

export type { Pool, PoolClient } from 'pg';

/**
 * Make the encryption mode explicit. The database library already treats require, prefer and verify-ca as
 * verify-full (full certificate and host name checking); stating it removes a warning and a future surprise.
 */
export function normalizeConnectionString(url: string): string {
  try {
    const u = new URL(url);
    const mode = u.searchParams.get('sslmode');
    if (mode === 'require' || mode === 'prefer' || mode === 'verify-ca') u.searchParams.set('sslmode', 'verify-full');
    return u.toString();
  } catch {
    return url;
  }
}

export function createPool(databaseUrl: string, max = 5): Pool {
  // A connection that cannot be made fails after 10 seconds instead of hanging.
  const pool = new Pool({ connectionString: normalizeConnectionString(databaseUrl), max, connectionTimeoutMillis: 10_000 });
  // An idle connection dropped by the server must not crash the process.
  pool.on('error', () => undefined);
  return pool;
}

export interface TenantContext {
  readonly tenantId: string;
  readonly dataMode: DataMode;
  /** The unprivileged role to act as for the transaction. Strongly recommended; see ACCOUNTS and DP-08. */
  readonly appRole?: string | undefined;
}

/**
 * The single path for tenant data access. Opens a transaction, drops to the application role, and sets
 * the tenant and data-mode context that row-level security and the data-mode trigger rely on.
 * Settings are transaction-local, so they cannot leak to the next user of a pooled connection.
 */
export async function withTenant<T>(pool: Pool, ctx: TenantContext, fn: (client: PoolClient) => Promise<T>): Promise<T> {
  if (!UUID.test(ctx.tenantId)) throw new Error('tenantId must be a UUID');
  if (ctx.dataMode !== 'synthetic' && ctx.dataMode !== 'real') throw new Error('dataMode must be synthetic or real');
  if (ctx.appRole !== undefined && !IDENT.test(ctx.appRole)) throw new Error('appRole must be a plain lowercase identifier');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    if (ctx.appRole) await client.query(`SET LOCAL ROLE ${ctx.appRole}`);
    await client.query("SELECT set_config('care_pathway.data_mode', $1, true), set_config('care_pathway.tenant_id', $2, true)", [ctx.dataMode, ctx.tenantId]);
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}

/** Run once by an administrator: creates the unprivileged application role. */
export async function provisionAppRole(pool: Pool, role = 'care_app'): Promise<void> {
  if (!IDENT.test(role)) throw new Error('role must be a plain lowercase identifier');
  await pool.query(`DO $$ BEGIN IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = '${role}') THEN CREATE ROLE ${role} NOLOGIN; END IF; END $$`);
}

/** Create a tenant. Sets the new tenant's own context so row-level security allows the insert. */
export async function createTenant(pool: Pool, input: { name: string; synthetic: boolean }): Promise<string> {
  const { randomUUID } = await import('node:crypto');
  const id = randomUUID();
  const mode: DataMode = input.synthetic ? 'synthetic' : 'real';
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query("SELECT set_config('care_pathway.data_mode', $1, true), set_config('care_pathway.tenant_id', $2, true)", [mode, id]);
    await client.query('INSERT INTO cp.tenant (id, name, synthetic) VALUES ($1, $2, $3)', [id, input.name, input.synthetic]);
    await client.query('COMMIT');
    return id;
  } catch (e) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw e;
  } finally {
    client.release();
  }
}
