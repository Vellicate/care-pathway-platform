import { InMemoryAuditLog } from '@care-pathway/audit';
import { ConfigError, loadConfig } from '@care-pathway/config';
import { checkDatabase, createPool, type DatabaseHealth } from '@care-pathway/adapters-postgres';
import { createApp, type DatabaseProbe } from './server.js';

function log(level: 'info' | 'error', message: string, extra: Record<string, string | number | boolean> = {}): void {
  // Structured, never contains clinical text or secrets.
  process.stdout.write(JSON.stringify({ level, message, ...extra }) + '\n');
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
const databaseUrl = process.env['DATABASE_URL'];
if (config.databaseConfigured && databaseUrl) {
  const pool = createPool(databaseUrl, 3);
  // Cache the check briefly so frequent health probes cannot exhaust the small connection limit.
  let cached: { at: number; value: DatabaseHealth } | null = null;
  probe = async () => {
    if (cached && Date.now() - cached.at < 10_000) return cached.value;
    const value = await checkDatabase(pool);
    cached = { at: Date.now(), value };
    return value;
  };
  const first = await checkDatabase(pool);
  if (first.reason === 'database_user_too_privileged') {
    // Tenant isolation would silently not apply to a superuser. Never run like that.
    log('error', 'refusing to start: the database login is a superuser or bypasses row-level security; use the application login');
    await pool.end().catch(() => undefined);
    process.exit(1);
  }
  log(first.status === 'ok' ? 'info' : 'error', 'database check', { status: first.status, reason: first.reason ?? 'none' });
}

const audit = new InMemoryAuditLog();
const server = createApp(config, audit, probe);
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
