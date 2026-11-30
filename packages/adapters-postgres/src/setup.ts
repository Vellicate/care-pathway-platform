import type { Pool } from 'pg';

const IDENT = /^[a-z_][a-z0-9_]{0,62}$/;

export interface AppLoginOptions {
  /** The login the application connects as. Never a superuser. */
  readonly login: string;
  /** Strong password, at least 24 characters. Never logged. */
  readonly password: string;
  readonly connectionLimit?: number;
  /** The unprivileged group role the login belongs to (created by provisionAppRole). */
  readonly appRole?: string;
}

/**
 * Create (or rotate the password of) the application's login role: not a superuser, cannot create roles
 * or databases, does not bypass row-level security, limited connections. Run by an administrator.
 * Statements are built by PostgreSQL's own quoting functions (%I identifiers, %L literals).
 */
export async function provisionAppLogin(admin: Pool, opts: AppLoginOptions): Promise<void> {
  const appRole = opts.appRole ?? 'care_app';
  const limit = opts.connectionLimit ?? 8;
  if (!IDENT.test(opts.login) || !IDENT.test(appRole)) throw new Error('role names must be plain lowercase identifiers');
  if (opts.password.length < 24) throw new Error('the application password must be at least 24 characters');
  if (opts.password.includes('\0')) throw new Error('invalid password');
  if (!Number.isInteger(limit) || limit < 1 || limit > 50) throw new Error('connectionLimit must be 1 to 50');

  const exists = await admin.query('SELECT 1 FROM pg_roles WHERE rolname = $1', [opts.login]);
  const verb = exists.rowCount === 0 ? 'CREATE' : 'ALTER';
  const stmt = await admin.query<{ s: string }>(
    `SELECT format('${verb} ROLE %I WITH LOGIN NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS INHERIT CONNECTION LIMIT %s PASSWORD %L', $1::text, $2::int, $3::text) AS s`,
    [opts.login, limit, opts.password],
  );
  await admin.query(stmt.rows[0]!.s);
  const grant = await admin.query<{ s: string }>("SELECT format('GRANT %I TO %I', $1::text, $2::text) AS s", [appRole, opts.login]);
  await admin.query(grant.rows[0]!.s);
}
