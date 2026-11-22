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
