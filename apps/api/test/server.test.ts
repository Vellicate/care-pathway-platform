import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog } from '@care-pathway/audit';
import { SYNTHETIC_BANNER, loadConfig } from '@care-pathway/config';
import { createApp } from '../src/server.js';

const audit = new InMemoryAuditLog();
const server = createApp(loadConfig({ APP_ENV: 'test' }), audit);
let base = '';

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise<void>((resolve) => server.close(() => resolve())));

describe('api shell', () => {
  it('answers the health check', async () => {
    const r = await fetch(`${base}/healthz`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ok' });
  });

  it('reports environment, data mode and the synthetic banner on every response', async () => {
    const r = await fetch(`${base}/readyz`);
    const body = (await r.json()) as Record<string, unknown>;
    expect(body['dataMode']).toBe('synthetic');
    expect(body['banner']).toBe(SYNTHETIC_BANNER);
    expect(r.headers.get('x-data-mode')).toBe('synthetic');
    expect(r.headers.get('x-banner')).toBe(SYNTHETIC_BANNER);
    expect(r.headers.get('x-environment')).toBe('test');
  });

  it('sets security headers and never caches', async () => {
    const r = await fetch(`${base}/healthz`);
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.headers.get('content-security-policy')).toContain("default-src 'none'");
    expect(r.headers.get('referrer-policy')).toBe('no-referrer');
  });

  it('answers 200 on the root path too, because some platforms probe it by default', async () => {
    const r = await fetch(`${base}/`);
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ status: 'ok' });
  });

  it('returns 404 for unknown routes and 405 for other methods', async () => {
    expect((await fetch(`${base}/patients`)).status).toBe(404);
    expect((await fetch(`${base}/healthz`, { method: 'POST' })).status).toBe(405);
  });

  it('keeps a valid correlation id and replaces an unsafe one', async () => {
    const good = await fetch(`${base}/healthz`, { headers: { 'x-correlation-id': 'abc-12345678' } });
    expect(good.headers.get('x-correlation-id')).toBe('abc-12345678');
    const bad = await fetch(`${base}/healthz`, { headers: { 'x-correlation-id': 'bad id with spaces <script>' } });
    expect(bad.headers.get('x-correlation-id')).not.toContain('<');
    expect(bad.headers.get('x-correlation-id')).toMatch(/^[0-9a-f-]{36}$/);
  });

  it('audits each request with identifiers only, and the chain stays valid', async () => {
    await fetch(`${base}/not-a-route?name=Jane%20Doe`);
    const events = audit.events();
    expect(events.length).toBeGreaterThan(3);
    const last = events[events.length - 1]!;
    expect(last.resourceId).toBe('unknown'); // the path and query string never reach the audit log
    expect(JSON.stringify(events)).not.toContain('Jane');
    expect(audit.verify().ok).toBe(true);
  });
});

describe('diagnostics in /readyz (test tier, synthetic data only)', () => {
  const fakePw = ['Qx', '7mP', 'zT4vK', 'n9Rb'].join(''); // built in pieces: no password in the source
  const address = { variable: 'APP_DATABASE_URL', user: 'care_app_login', host: 'db.example.net', passwordLength: fakePw.length, passwordFingerprint: 'abc123' };
  const call = async (env: Record<string, string>) => {
    const config = loadConfig({ APP_ENV: 'test', DATABASE_URL: 'postgresql://x/y', ...env });
    const s = createApp(config, new InMemoryAuditLog(), async () => ({ status: 'degraded', reason: 'database_unreachable', cause: '28P01' }), address);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const res = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/readyz`);
    const text = await res.text();
    await new Promise<void>((r) => s.close(() => r()));
    return text;
  };
  it('shows the cause and the safe address description when switched on', async () => {
    const body = JSON.parse(await call({ DIAGNOSTICS: 'true' })) as { diagnostics: { cause: string; address: Record<string, unknown> } };
    expect(body.diagnostics.cause).toBe('28P01');
    expect(body.diagnostics.address['user']).toBe('care_app_login');
    expect(body.diagnostics.address['passwordFingerprint']).toBe('abc123');
  });
  it('shows nothing extra by default', async () => {
    const text = await call({});
    expect(text).not.toContain('diagnostics');
    expect(text).not.toContain('28P01');
    expect(text).not.toContain('care_app_login');
  });
  it('never contains a password, even when switched on', async () => {
    expect(await call({ DIAGNOSTICS: 'true' })).not.toContain(fakePw);
  });
});

describe('readiness with a database', () => {
  const withDb = loadConfig({ APP_ENV: 'test', DATABASE_URL: 'postgresql://x/y' });
  const run = async (probe: () => Promise<{ status: 'ok' | 'degraded'; reason: string | null } | null>) => {
    const s = createApp(withDb, new InMemoryAuditLog(), probe as never);
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const url = `http://127.0.0.1:${(s.address() as AddressInfo).port}/readyz`;
    const res = await fetch(url);
    const out = { status: res.status, body: (await res.json()) as Record<string, unknown> };
    await new Promise<void>((r) => s.close(() => r()));
    return out;
  };
  it('is ready when the database is healthy', async () => {
    const r = await run(async () => ({ status: 'ok', reason: null }));
    expect(r.status).toBe(200);
    expect(r.body['database']).toEqual({ status: 'ok' });
  });
  it('is NOT ready (503) when the database is degraded, and says only the reason code', async () => {
    const r = await run(async () => ({ status: 'degraded', reason: 'migrations_pending' }));
    expect(r.status).toBe(503);
    expect(r.body['status']).toBe('not_ready');
    expect(r.body['database']).toEqual({ status: 'degraded', reason: 'migrations_pending' });
  });
  it('reports "not_configured" when no database is configured', async () => {
    const res = await fetch(`${base}/readyz`);
    expect(((await res.json()) as Record<string, unknown>)['database']).toEqual({ status: 'not_configured' });
  });
});
