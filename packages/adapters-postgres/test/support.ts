import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';

/** Database tests need a real PostgreSQL. They fail loudly, never skip silently, when none is configured. */
export function requireDb(): string {
  const url = process.env['TEST_DATABASE_URL'];
  if (!url) {
    throw new Error('TEST_DATABASE_URL is not set. Database tests need a PostgreSQL superuser connection string (a throwaway server). Use "npm run test:unit" to run without a database.');
  }
  return url;
}

export interface TestDb {
  readonly pool: Pool;
  readonly name: string;
  drop(): Promise<void>;
}

/** Create a uniquely named throwaway database and return a pool connected to it. */
export async function createTestDb(): Promise<TestDb> {
  const adminUrl = requireDb();
  const name = `cp_test_${randomBytes(6).toString('hex')}`;
  const admin = new Pool({ connectionString: adminUrl, max: 1 });
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const u = new URL(adminUrl);
  u.pathname = `/${name}`;
  const pool = new Pool({ connectionString: u.toString(), max: 10 });
  return {
    pool,
    name,
    async drop() {
      await pool.end();
      const a = new Pool({ connectionString: adminUrl, max: 1 });
      await a.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await a.end();
    },
  };
}
