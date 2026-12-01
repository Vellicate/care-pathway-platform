import type { Pool } from 'pg';
import { MIGRATIONS } from './migrations.js';

export type DatabaseStatus = 'ok' | 'degraded';
export type DatabaseReason = 'database_unreachable' | 'database_user_too_privileged' | 'migrations_pending' | 'row_level_security_not_forced';

export interface DatabaseHealth {
  readonly status: DatabaseStatus;
  readonly reason: DatabaseReason | null;
  /**
   * For logs only (never put in a public response): a short, non-secret code naming why a connection failed,
   * for example ECONNREFUSED, ETIMEDOUT, ENOTFOUND, 28P01 (wrong password), 28000, or a TLS certificate code.
   */
  readonly cause?: string;
}

/** Reduce an error to a safe short code. Never includes messages, host names or credentials. */
export function causeCode(e: unknown): string {
  const pick = (x: unknown): string | null => {
    if (x && typeof x === 'object') {
      const c = (x as { code?: unknown }).code;
      if (typeof c === 'string' && /^[A-Za-z0-9_]{2,40}$/.test(c)) return c;
    }
    return null;
  };
  const direct = pick(e);
  if (direct) return direct;
  const inner = (e as { errors?: unknown[] } | null)?.errors;
  if (Array.isArray(inner)) for (const x of inner) { const c = pick(x); if (c) return c; }
  const n = (e as { name?: unknown } | null)?.name;
  return typeof n === 'string' && /^[A-Za-z0-9_]{1,40}$/.test(n) ? n : 'unknown';
}

const TENANT_TABLES = ['tenant', 'app_user', 'audit_event'];

/**
 * Safety self-check of the database as the application sees it. Degraded, never a crash, when:
 *  - the database cannot be reached;
 *  - the login is a superuser or bypasses row-level security (tenant isolation would not apply);
 *  - migrations are pending (or unreadable by this login);
 *  - row-level security is not forced on the tenant tables.
 * Returns no connection details, names or secrets.
 */
export async function checkDatabase(pool: Pool): Promise<DatabaseHealth> {
  try {
    const who = await pool.query<{ rolsuper: boolean; rolbypassrls: boolean }>('SELECT rolsuper, rolbypassrls FROM pg_roles WHERE rolname = current_user');
    const me = who.rows[0];
    if (!me || me.rolsuper || me.rolbypassrls) return { status: 'degraded', reason: 'database_user_too_privileged' };

    let applied: string | null = null;
    try {
      const v = await pool.query<{ v: string | null }>('SELECT max(version) AS v FROM cp.schema_migrations');
      applied = v.rows[0]?.v ?? null;
    } catch {
      return { status: 'degraded', reason: 'migrations_pending' };
    }
    const latest = MIGRATIONS[MIGRATIONS.length - 1]?.version ?? null;
    if (applied === null || (latest !== null && applied < latest)) return { status: 'degraded', reason: 'migrations_pending' };

    const rls = await pool.query<{ ok: boolean }>(
      "SELECT count(*) = $1 AND bool_and(relrowsecurity AND relforcerowsecurity) AS ok FROM pg_class WHERE relnamespace = 'cp'::regnamespace AND relname = ANY($2::text[])",
      [TENANT_TABLES.length, TENANT_TABLES],
    );
    if (!rls.rows[0]?.ok) return { status: 'degraded', reason: 'row_level_security_not_forced' };
    return { status: 'ok', reason: null };
  } catch (e) {
    return { status: 'degraded', reason: 'database_unreachable', cause: causeCode(e) };
  }
}
