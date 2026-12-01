import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { createPool, migrate, provisionAppLogin, provisionAppRole } from '@care-pathway/adapters-postgres';

/**
 * Smoke test of the BUILT service (not the source): proves the bundle starts, serves the banner,
 * and refuses unsafe configurations for the right reason, not merely with a non-zero exit code.
 */
const BUNDLE = 'apps/api/dist/main.mjs';
if (!existsSync(BUNDLE)) {
  console.error(`smoke: ${BUNDLE} not found; run "npm run build" first.`);
  process.exit(1);
}

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + detail}`);
  if (!ok) failures.push(name);
};

function refuses(name: string, env: Record<string, string>, expected: RegExp): void {
  const r = spawnSync(process.execPath, [BUNDLE], { env: { PATH: process.env['PATH'] ?? '', ...env }, encoding: 'utf8', timeout: 10_000 });
  const out = `${r.stdout}${r.stderr}`;
  check(`${name}: exits non-zero`, r.status === 1, `exit=${r.status}`);
  check(`${name}: says why`, /refusing to start/.test(out) && expected.test(out), out.slice(0, 300));
}

refuses('production without a gate reference', { APP_ENV: 'production', DATA_MODE: 'real' }, /REAL_DATA_GATE_REF/);
refuses('real data in staging', { APP_ENV: 'staging', DATA_MODE: 'real', REAL_DATA_GATE_REF: 'GATE-2027-001' }, /only in production/);
refuses('production in synthetic mode', { APP_ENV: 'production' }, /synthetic mode/);
refuses('missing APP_ENV', {}, /APP_ENV/);

async function startsAndServes(extraEnv: Record<string, string> = {}, label = 'built service'): Promise<void> {
  const port = 18_000 + Math.floor(Math.random() * 1_000);
  const child = spawn(process.execPath, [BUNDLE], { env: { PATH: process.env['PATH'] ?? '', APP_ENV: 'test', PORT: String(port), ...extraEnv }, stdio: 'ignore' });
  try {
    let res: Response | undefined;
    for (let i = 0; i < 40 && !res; i++) {
      try { res = await fetch(`http://127.0.0.1:${port}/readyz`); } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    check(`${label} starts and answers /readyz`, res?.status === 200);
    if (res) { const root = await fetch(`http://127.0.0.1:${port}/`); check(`${label}: root path answers 200`, root.status === 200); }
    if (res) {
      const body = (await res.json()) as { dataMode?: string; banner?: string; database?: { status?: string } };
      if (extraEnv['DATABASE_URL'] || extraEnv['APP_DATABASE_URL']) check(`${label}: database reports ok`, body.database?.status === 'ok', JSON.stringify(body.database));
      check('readyz reports synthetic data mode', body.dataMode === 'synthetic');
      check('readyz carries the test banner', typeof body.banner === 'string' && body.banner.startsWith('TEST:'));
      check('synthetic header present', res.headers.get('x-data-mode') === 'synthetic');
    }
  } finally {
    child.kill('SIGTERM');
  }
}

await startsAndServes();

/** Database checks of the built service, against a throwaway database. Skipped loudly when none is configured. */
async function databaseChecks(): Promise<void> {
  const adminUrl = process.env['TEST_DATABASE_URL'];
  if (!adminUrl) { console.log('SKIP database smoke checks: TEST_DATABASE_URL is not set (CI sets it)'); return; }
  const name = `cp_smoke_${randomBytes(5).toString('hex')}`;
  const login = 'care_app_login_smoke';
  const adminRoot = new Pool({ connectionString: adminUrl, max: 1 });
  await adminRoot.query(`CREATE DATABASE ${name}`);
  const withDb = (user?: string, password?: string) => { const u = new URL(adminUrl); u.pathname = `/${name}`; if (user) { u.username = user; u.password = password ?? ''; } return u.toString(); };
  const admin = createPool(withDb(), 2);
  try {
    const pw = randomBytes(24).toString('hex');
    await provisionAppRole(admin); await migrate(admin); await provisionAppLogin(admin, { login, password: pw });
    refuses('a superuser database login', { APP_ENV: 'test', DATABASE_URL: withDb() }, /superuser/);
    await startsAndServes({ DATABASE_URL: withDb(login, pw) }, 'service with the application login');
    // A platform-supplied administrator DATABASE_URL must not matter when APP_DATABASE_URL holds the limited login.
    await startsAndServes({ DATABASE_URL: withDb(), APP_DATABASE_URL: withDb(login, pw) }, 'service preferring APP_DATABASE_URL over an administrator DATABASE_URL');
  } finally {
    await admin.end().catch(() => undefined);
    await adminRoot.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => undefined);
    await adminRoot.query(`DROP ROLE IF EXISTS ${login}`).catch(() => undefined);
    await adminRoot.end().catch(() => undefined);
  }
}
await databaseChecks();

if (failures.length > 0) {
  console.error(`smoke: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('smoke: OK');
