import { InMemoryAuditLog, verifyChain } from '@care-pathway/audit';
import { ConfigError, loadConfig } from '@care-pathway/config';
import { PostgresAuditStore, PostgresDirectory, PostgresImportStore, PostgresRuleStore, PostgresObjectStore, PostgresRecordStore, PostgresSessionStore, checkDatabase, createPool, describeConnectionString, type DatabaseHealth, type Pool } from '@care-pathway/adapters-postgres';
import { SessionService } from '@care-pathway/sessions';
import { PRODUCTION_LIMITS, TEST_TIER_LIMITS, intakeInSandbox, networkIsolationAvailable } from '@care-pathway/zip-intake';
import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createApp, type DatabaseProbe } from './server.js';
import type { ApiServices } from './services.js';

function log(level: 'info' | 'error', message: string, extra: Record<string, string | number | boolean> = {}): void {
  // Structured, never contains clinical text or secrets.
  process.stdout.write(JSON.stringify({ level, message, ...extra }) + '\n');
}

// First line of output, before anything can fail: which settings exist (names only, never values).
log('info', 'starting', {
  node: process.version,
  hasAppEnv: process.env['APP_ENV'] !== undefined,
  hasDataMode: process.env['DATA_MODE'] !== undefined,
  hasAiProvider: process.env['AI_PROVIDER'] !== undefined,
  hasAppDatabaseUrl: Boolean(process.env['APP_DATABASE_URL']),
  hasDatabaseUrl: Boolean(process.env['DATABASE_URL']),
  hasPort: process.env['PORT'] !== undefined,
});

// APP_DATABASE_URL (the application's limited login) takes priority over DATABASE_URL, which a hosting platform
// may fill in by itself with the administrator address.
const databaseVariable = process.env['APP_DATABASE_URL'] ? 'APP_DATABASE_URL' : process.env['DATABASE_URL'] ? 'DATABASE_URL' : null;
const databaseUrl = databaseVariable ? process.env[databaseVariable] : undefined;
if (process.env['APP_DATABASE_URL'] && process.env['DATABASE_URL']) log('info', 'both database variables are set; using APP_DATABASE_URL and ignoring DATABASE_URL');

// Safe description of the database address (never the password): who, where, how, and a short fingerprint.
let addressInfo: Record<string, string | number | boolean> = {};
if (databaseUrl) {
  const i = describeConnectionString(databaseUrl);
  addressInfo = {
    variable: databaseVariable ?? 'none', valid: i.valid, user: i.user, host: i.host, port: i.port, database: i.database, sslMode: i.sslMode,
    passwordLength: i.passwordLength, passwordFingerprint: i.passwordFingerprint, hasOuterWhitespace: i.hasOuterWhitespace, hasQuotes: i.hasQuotes,
    hasAppDatabaseUrl: Boolean(process.env['APP_DATABASE_URL']), hasDatabaseUrl: Boolean(process.env['DATABASE_URL']), node: process.version,
  };
  log('info', 'database address as saved', {
    variable: databaseVariable ?? 'none', valid: i.valid, user: i.user, host: i.host, port: i.port, database: i.database, sslMode: i.sslMode,
    passwordLength: i.passwordLength, passwordFingerprint: i.passwordFingerprint, hasOuterWhitespace: i.hasOuterWhitespace, hasQuotes: i.hasQuotes,
  });
}

let config;
try {
  config = loadConfig(process.env);
} catch (e) {
  if (e instanceof ConfigError) {
    log('error', 'refusing to start: invalid configuration', { issues: e.issues.join(' | ') });
    process.exit(1);
  }
  throw e;
}

let probe: DatabaseProbe = async () => null;
let pool: Pool | undefined;
if (config.databaseConfigured && databaseUrl) {
  const p = createPool(databaseUrl, 5);
  pool = p;
  // Cache the check briefly so frequent health probes cannot exhaust the small connection limit.
  let cached: { at: number; value: DatabaseHealth } | null = null;
  probe = async () => {
    if (cached && Date.now() - cached.at < 10_000) return cached.value;
    const value = await checkDatabase(p);
    cached = { at: Date.now(), value };
    if (value.status !== 'ok') log('error', 'database check', { status: value.status, reason: value.reason ?? 'none', cause: value.cause ?? 'none' });
    return value;
  };
  const first = await checkDatabase(p);
  if (first.reason === 'database_user_too_privileged') {
    // Tenant isolation would silently not apply to a superuser. Never run like that.
    log('error', 'refusing to start: the database login is a superuser or bypasses row-level security; use the application login');
    await p.end().catch(() => undefined);
    process.exit(1);
  }
  log(first.status === 'ok' ? 'info' : 'error', 'database check', { status: first.status, reason: first.reason ?? 'none', cause: first.cause ?? 'none' });
}

// Protected /v0 routes: sessions, directory and audit on PostgreSQL, inside each tenant's row-level-security context.
let services: ApiServices | undefined;
if (pool) {
  const appRole = process.env['DB_APP_ROLE'] ?? 'care_app';
  const auditStore = new PostgresAuditStore(pool);
  const ctxFor = (tenantId: string) => ({ tenantId, dataMode: config.dataMode, appRole });
  services = {
    sessions: new SessionService(new PostgresSessionStore(pool, config.dataMode, appRole)),
    directory: new PostgresDirectory(pool, config.dataMode, appRole),
    records: new PostgresRecordStore(pool, config.dataMode, appRole),
    audit: {
      append: (tenantId, input) => auditStore.append(ctxFor(tenantId), input),
      recent: async (tenantId, limit) => { const all = await auditStore.events(ctxFor(tenantId)); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; },
    },
    ...(config.testLoginEnabled ? { testLoginSecret: process.env['TEST_LOGIN_SECRET'] as string } : {}),
  };
  // The importer's safe intake runs in a separate sandboxed process (the worker file is built next to this one).
  const workerPath = process.env['INTAKE_WORKER_PATH'] ?? join(dirname(fileURLToPath(import.meta.url)), 'intake-worker.mjs');
  const limits = config.env === 'production' ? PRODUCTION_LIMITS : TEST_TIER_LIMITS;
  const intakeEnabled = existsSync(workerPath);
  if (intakeEnabled) services = { ...services, intake: { maxBytes: limits.maxCompressedBytes, profile: config.env === 'production' ? 'production' : 'test', run: (zip, uploadName) => intakeInSandbox(zip, limits, { workerPath, isolateNetwork: true }, uploadName) } };
  if (intakeEnabled && config.pathwayContentStorage) services = { ...services, imports: { store: new PostgresImportStore(pool, config.dataMode, appRole), objects: new PostgresObjectStore(pool, config.dataMode, appRole) }, rules: new PostgresRuleStore(pool, config.dataMode, appRole) };
  log('info', 'importer intake', { enabled: intakeEnabled, maxUploadMb: Math.round(limits.maxCompressedBytes / 1048576), networkIsolationAvailable: networkIsolationAvailable(), storingImports: Boolean(services.imports) });
  log('info', 'protected routes enabled', { testLogin: config.testLoginEnabled, testClinicalScope: config.testClinicalScope });
} else if (config.testLoginEnabled) {
  log('error', 'refusing to start: the test login needs a database (set APP_DATABASE_URL)');
  process.exit(1);
}

const audit = new InMemoryAuditLog();
const server = createApp(config, audit, probe, addressInfo, services);
server.listen(config.port, '0.0.0.0', () => {
  log('info', 'listening', { port: config.port, environment: config.env, dataMode: config.dataMode });
});

const shutdown = (signal: string) => {
  log('info', 'shutting down', { signal });
  server.close(() => process.exit(0));
  setTimeout(() => process.exit(1), 10_000).unref();
};
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
