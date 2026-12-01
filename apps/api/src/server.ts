import { randomUUID } from 'node:crypto';
import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http';
import type { AuditLog } from '@care-pathway/audit';
import type { AppConfig } from '@care-pathway/config';
import type { DatabaseHealth } from '@care-pathway/adapters-postgres';

export const SERVICE_VERSION = '0.0.1';
const CORRELATION = /^[A-Za-z0-9-]{8,64}$/;

type RouteName = 'root' | 'healthz' | 'readyz' | 'unknown';

function routeFor(url: string | undefined): RouteName {
  const path = (url ?? '').split('?')[0];
  if (path === '/') return 'root';
  if (path === '/healthz') return 'healthz';
  if (path === '/readyz') return 'readyz';
  return 'unknown';
}

function send(res: ServerResponse, status: number, body: unknown, config: AppConfig, correlationId: string): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Environment': config.env,
    'X-Data-Mode': config.dataMode,
    'X-Correlation-Id': correlationId,
    ...(config.banner ? { 'X-Banner': config.banner } : {}),
  });
  res.end(payload);
}

/** Returns the database health, or null when no database is configured. */
export type DatabaseProbe = () => Promise<DatabaseHealth | null>;

/**
 * Minimal service shell. It has no clinical endpoints yet; it proves configuration, headers,
 * correlation identifiers and audit wiring. Authentication and policy come next (design pack DP-03).
 */
export function createApp(
  config: AppConfig,
  audit: AuditLog,
  probe: DatabaseProbe = async () => null,
  /** Safe, non-secret description of the saved database address; shown by /readyz only when config.diagnostics is on. */
  addressInfo: Record<string, string | number | boolean> = {},
): Server {
  return createServer((req: IncomingMessage, res: ServerResponse) => {
    void handle(req, res);
  });

  async function handle(req: IncomingMessage, res: ServerResponse): Promise<void> {
    const incoming = req.headers['x-correlation-id'];
    const correlationId = typeof incoming === 'string' && CORRELATION.test(incoming) ? incoming : randomUUID();
    const route = routeFor(req.url);

    let status = 200;
    let body: unknown;
    if (req.method !== 'GET') {
      status = 405;
      body = { error: 'method_not_allowed' };
    } else if (route === 'healthz' || route === 'root') {
      // Some platforms probe "/" by default; both answer 200 with the same minimal body.
      body = { status: 'ok' };
    } else if (route === 'readyz') {
      const db = config.databaseConfigured ? await probe() : null;
      const dbBody = db === null ? { status: 'not_configured' } : { status: db.status, ...(db.reason ? { reason: db.reason } : {}) };
      const ready = db === null || db.status === 'ok';
      status = ready ? 200 : 503;
      body = {
        status: ready ? 'ready' : 'not_ready', environment: config.env, dataMode: config.dataMode, banner: config.banner, version: SERVICE_VERSION, database: dbBody,
        ...(config.diagnostics ? { diagnostics: { cause: db?.cause ?? null, address: addressInfo } } : {}),
      };
    } else {
      status = 404;
      body = { error: 'not_found' };
    }

    audit.append({
      actorId: 'anonymous',
      action: 'http.request',
      resourceType: 'route',
      resourceId: route,
      outcome: status < 400 ? 'success' : 'failure',
      correlationId,
      refs: { status: String(status) },
    });
    send(res, status, body, config, correlationId);
  }
}
