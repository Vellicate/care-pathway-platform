import { InMemoryAuditLog } from '@care-pathway/audit';
import { ConfigError, loadConfig } from '@care-pathway/config';
import { createApp } from './server.js';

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

const audit = new InMemoryAuditLog();
const server = createApp(config, audit);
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
