import { createHash } from 'node:crypto';
import type { Pool } from 'pg';
import { MIGRATIONS, type Migration } from './migrations.js';

export class MigrationChecksumError extends Error {
  constructor(readonly version: string) {
    super(`Migration ${version} was already applied but its content has changed. Never edit an applied migration; add a new one.`);
    this.name = 'MigrationChecksumError';
  }
}

const checksum = (sql: string) => createHash('sha256').update(sql).digest('hex');
const LOCK_KEY = 7_272_740_001;

/**
 * Apply pending migrations in order, each in its own transaction, holding an advisory lock so two
 * instances never migrate at once. Returns the versions applied in this run.
 */
export async function migrate(pool: Pool, migrations: readonly Migration[] = MIGRATIONS): Promise<string[]> {
  const client = await pool.connect();
  const applied: string[] = [];
  try {
    await client.query('SELECT pg_advisory_lock($1)', [LOCK_KEY]);
    await client.query('CREATE SCHEMA IF NOT EXISTS cp');
    await client.query(`CREATE TABLE IF NOT EXISTS cp.schema_migrations (
      version text PRIMARY KEY, name text NOT NULL, checksum text NOT NULL, applied_at timestamptz NOT NULL DEFAULT now())`);
    for (const m of migrations) {
      const existing = await client.query<{ checksum: string }>('SELECT checksum FROM cp.schema_migrations WHERE version = $1', [m.version]);
      if (existing.rows[0]) {
        if (existing.rows[0].checksum !== checksum(m.sql)) throw new MigrationChecksumError(m.version);
        continue;
      }
      await client.query('BEGIN');
      try {
        await client.query(m.sql);
        await client.query('INSERT INTO cp.schema_migrations (version, name, checksum) VALUES ($1, $2, $3)', [m.version, m.name, checksum(m.sql)]);
        await client.query('COMMIT');
        applied.push(m.version);
      } catch (e) {
        await client.query('ROLLBACK').catch(() => undefined);
        throw e;
      }
    }
    return applied;
  } finally {
    await client.query('SELECT pg_advisory_unlock($1)', [LOCK_KEY]).catch(() => undefined);
    client.release();
  }
}
