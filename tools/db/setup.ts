import { checkDatabase, createPool, migrate, provisionAppLogin, provisionAppRole, seedSynthetic } from '@care-pathway/adapters-postgres';

/**
 * One-time (and repeatable) database setup, run by an administrator against a TEST or staging database.
 *   ADMIN_DATABASE_URL  administrator connection string (never printed)
 *   APP_DB_PASSWORD     password for the application login, at least 24 characters (never printed)
 *   APP_DB_LOGIN        optional, default care_app_login
 *   SEED_SYNTHETIC      optional, "true" to add the obviously synthetic test tenants and users (test tier only)
 * Creates the unprivileged role and login, applies migrations, then proves the login is safe by
 * connecting as it and running the health check. Prints results only, never secrets.
 */
const adminUrl = process.env['ADMIN_DATABASE_URL'];
const password = process.env['APP_DB_PASSWORD'];
const login = process.env['APP_DB_LOGIN'] ?? 'care_app_login';
if (!adminUrl || !password) {
  console.error('db:setup needs ADMIN_DATABASE_URL and APP_DB_PASSWORD in the environment.');
  process.exit(1);
}

if (password.length < 24) {
  console.error('FAIL APP_DB_PASSWORD must be at least 24 characters. Nothing was changed.');
  process.exit(1);
}

const admin = createPool(adminUrl, 2);
let appPool: ReturnType<typeof createPool> | undefined;
try {
  await provisionAppRole(admin);
  console.log('ok  application role care_app exists');
  const applied = await migrate(admin);
  console.log(`ok  migrations applied now: ${applied.length === 0 ? 'none (already current)' : applied.join(', ')}`);
  await provisionAppLogin(admin, { login, password });
  console.log(`ok  application login "${login}" created or password rotated (limited privileges)`);

  const u = new URL(adminUrl);
  u.username = login;
  u.password = password;
  appPool = createPool(u.toString(), 1);
  const health = await checkDatabase(appPool);
  console.log(`${health.status === 'ok' ? 'ok ' : 'FAIL'} health check as the application login: ${health.status}${health.reason ? ` (${health.reason})` : ''}`);
  if (health.status !== 'ok') process.exitCode = 1;
  else if (process.env['SEED_SYNTHETIC'] === 'true') {
    const seeded = await seedSynthetic(appPool, 'care_app'); // as the limited login, so row-level security is exercised
    console.log(`ok  synthetic test data present: ${seeded.tenants} tenants, ${seeded.users} users`);
  }
} catch (e) {
  console.error('FAIL ' + (e instanceof Error ? e.message : 'unknown error'));
  process.exitCode = 1;
} finally {
  await appPool?.end().catch(() => undefined);
  await admin.end().catch(() => undefined);
}
