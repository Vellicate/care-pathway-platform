import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain, type AuditEvent, type AuditEventInput } from '@care-pathway/audit';
import { loadConfig } from '@care-pathway/config';
import type { Role } from '@care-pathway/policy';
import { InMemorySessionStore, SessionService } from '@care-pathway/sessions';
import { createApp } from '../src/server.js';
import type { ApiServices, Directory, TenantAudit } from '../src/services.js';

const T1 = 'a0000000-0000-4000-8000-000000000001';
const T2 = 'b0000000-0000-4000-8000-000000000001';
const ADMIN = 'a0000000-0000-4000-8000-0000000000a1';
const AUTHOR = 'a0000000-0000-4000-8000-0000000000a2';
const OWNER = 'a0000000-0000-4000-8000-0000000000a3';
const ADMIN_B = 'b0000000-0000-4000-8000-0000000000b1';
const SECRET = 'T'.repeat(32);

class FakeDirectory implements Directory {
  private users = new Map<string, { name: string; roles: Set<Role> }>();
  add(t: string, id: string, name: string, roles: Role[]) { this.users.set(`${t}|${id}`, { name, roles: new Set(roles) }); }
  async getUser(t: string, id: string) { const u = this.users.get(`${t}|${id}`); return u ? { id, displayName: u.name, synthetic: true } : null; }
  async rolesFor(t: string, id: string) { return [...(this.users.get(`${t}|${id}`)?.roles ?? [])].sort(); }
  async grantRole(t: string, i: { userId: string; role: Role }) { this.users.get(`${t}|${i.userId}`)?.roles.add(i.role); }
}
class FakeAudit implements TenantAudit {
  logs = new Map<string, InMemoryAuditLog>();
  private log(t: string) { let l = this.logs.get(t); if (!l) { l = new InMemoryAuditLog(); this.logs.set(t, l); } return l; }
  async append(t: string, input: AuditEventInput): Promise<AuditEvent> { return this.log(t).append(input); }
  async recent(t: string, limit: number) { const all = this.log(t).events(); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; }
}

const directory = new FakeDirectory();
directory.add(T1, ADMIN, 'Synthetic Administrator', ['administrator']);
directory.add(T1, AUTHOR, 'Synthetic Author', ['author']);
directory.add(T1, OWNER, 'Synthetic Clinical Owner', ['clinical_owner']);
directory.add(T2, ADMIN_B, 'Synthetic Administrator B', ['administrator']);
const audit = new FakeAudit();
const services: ApiServices = { sessions: new SessionService(new InMemorySessionStore()), directory, audit, testLoginSecret: SECRET };

const config = loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET });
const server = createApp(config, new InMemoryAuditLog(), async () => null, {}, services);
let base = '';
beforeAll(async () => { await new Promise<void>((r) => server.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`; });
afterAll(() => new Promise<void>((r) => server.close(() => r())));

async function call(method: string, path: string, opts: { token?: string; body?: unknown; secret?: string; raw?: string; contentType?: string } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  if (opts.secret) headers['x-test-login-secret'] = opts.secret;
  let body: string | undefined;
  if (opts.raw !== undefined) { body = opts.raw; headers['content-type'] = opts.contentType ?? 'application/json'; }
  else if (opts.body !== undefined) { body = JSON.stringify(opts.body); headers['content-type'] = 'application/json'; }
  const res = await fetch(`${base}${path}`, { method, headers, body });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const login = async (tenantId: string, userId: string) => (await call('POST', '/v0/test/login', { secret: SECRET, body: { tenantId, userId } })).json as { accessToken: string; refreshToken: string };
const stepUp = (token: string) => call('POST', '/v0/test/step-up', { token });

describe('routes exist only when configured', () => {
  it('answers 404 for every /v0 path when there are no services', async () => {
    const s = createApp(loadConfig({ APP_ENV: 'test' }), new InMemoryAuditLog());
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/v0/me`);
    await new Promise<void>((r2) => s.close(() => r2()));
    expect(r.status).toBe(404);
  });
  it('hides the test login when no secret is configured', async () => {
    const s = createApp(loadConfig({ APP_ENV: 'test' }), new InMemoryAuditLog(), async () => null, {}, { sessions: services.sessions, directory, audit });
    await new Promise<void>((r) => s.listen(0, '127.0.0.1', r));
    const r = await fetch(`http://127.0.0.1:${(s.address() as AddressInfo).port}/v0/test/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' });
    await new Promise<void>((r2) => s.close(() => r2()));
    expect(r.status).toBe(404);
  });
});

describe('test login', () => {
  it('refuses a wrong secret and an unknown user without saying which', async () => {
    expect((await call('POST', '/v0/test/login', { secret: 'wrong'.repeat(8), body: { tenantId: T1, userId: ADMIN } })).status).toBe(401);
    expect((await call('POST', '/v0/test/login', { secret: SECRET, body: { tenantId: T1, userId: 'a0000000-0000-4000-8000-0000000000ff' } })).status).toBe(401);
  });
  it('refuses another tenant\'s user and malformed input', async () => {
    expect((await call('POST', '/v0/test/login', { secret: SECRET, body: { tenantId: T2, userId: ADMIN } })).status).toBe(401);
    expect((await call('POST', '/v0/test/login', { secret: SECRET, body: { tenantId: 'x', userId: ADMIN } })).status).toBe(400);
    expect((await call('POST', '/v0/test/login', { secret: SECRET, raw: 'not json' })).status).toBe(400);
    expect((await call('POST', '/v0/test/login', { secret: SECRET, raw: 'x', contentType: 'text/plain' })).status).toBe(415);
    expect((await call('POST', '/v0/test/login', { secret: SECRET, raw: JSON.stringify({ pad: 'x'.repeat(20_000) }) })).status).toBe(413);
    expect((await call('GET', '/v0/test/login')).status).toBe(405);
  });
  it('issues tokens for a synthetic user, labelled as a test login', async () => {
    const r = await call('POST', '/v0/test/login', { secret: SECRET, body: { tenantId: T1, userId: ADMIN } });
    expect(r.status).toBe(200);
    expect(r.json['accessToken']).toMatch(/^a0000000-0000-4000-8000-000000000001\./);
    expect(r.json['note']).toMatch(/TEST LOGIN/);
  });
});

describe('/v0/me', () => {
  it('needs a valid token', async () => {
    expect((await call('GET', '/v0/me')).status).toBe(401);
    expect((await call('GET', '/v0/me', { token: 'not-a-real-token-at-all-0000' })).status).toBe(401);
  });
  it('returns the caller\'s identity, roles and assurance', async () => {
    const { accessToken } = await login(T1, AUTHOR);
    const r = await call('GET', '/v0/me', { token: accessToken });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ userId: AUTHOR, tenantId: T1, roles: ['author'], authAssurance: 'basic', deviceTrusted: true, synthetic: true });
  });
  it('rejects a token whose tenant prefix was swapped', async () => {
    const { accessToken } = await login(T1, ADMIN);
    const forged = `${T2}.${accessToken.split('.')[1]}`;
    expect((await call('GET', '/v0/me', { token: forged })).status).toBe(401);
  });
});

describe('audit log access and every decision is recorded', () => {
  it('denies an author, with the reason, and records the denial', async () => {
    const { accessToken } = await login(T1, AUTHOR);
    const r = await call('GET', '/v0/audit', { token: accessToken });
    expect(r.status).toBe(403);
    expect(r.json['reasons'].join(' ')).toMatch(/administrator may read the audit log/);
    const events = audit.logs.get(T1)!.events();
    expect(events.some((e) => e.action === 'policy.denied' && e.actorId === AUTHOR && e.outcome === 'denied')).toBe(true);
  });
  it('lets an administrator read it, including the denial above, with an intact chain and identifiers only', async () => {
    const { accessToken } = await login(T1, ADMIN);
    const r = await call('GET', '/v0/audit?limit=100', { token: accessToken });
    expect(r.status).toBe(200);
    expect(r.json['chainOk']).toBe(true);
    expect(r.json['events'].some((e: any) => e.action === 'policy.denied' && e.actorId === AUTHOR)).toBe(true);
    expect(r.json['events'].every((e: any) => typeof e.resourceId === 'string')).toBe(true);
  });
  it('never shows another tenant\'s audit events', async () => {
    const { accessToken } = await login(T2, ADMIN_B);
    const r = await call('GET', '/v0/audit?limit=200', { token: accessToken });
    expect(r.status).toBe(200);
    expect(r.json['events'].some((e: any) => e.actorId === AUTHOR || e.actorId === ADMIN)).toBe(false);
  });
});

describe('granting roles needs a fresh step-up', () => {
  it('refuses before the step-up, allows after, and records the grant', async () => {
    const { accessToken } = await login(T1, ADMIN);
    const before = await call('POST', '/v0/admin/roles', { token: accessToken, body: { userId: AUTHOR, role: 'specialty_reviewer' } });
    expect(before.status).toBe(403);
    expect(before.json['reasons'].join(' ')).toMatch(/strong authentication|step-up/);
    expect((await stepUp(accessToken)).status).toBe(200);
    const after = await call('POST', '/v0/admin/roles', { token: accessToken, body: { userId: AUTHOR, role: 'specialty_reviewer' } });
    expect(after.status).toBe(200);
    expect(await directory.rolesFor(T1, AUTHOR)).toContain('specialty_reviewer');
    expect(audit.logs.get(T1)!.events().some((e) => e.action === 'role.granted' && e.resourceId === AUTHOR)).toBe(true);
  });
  it('refuses a role grant by a non-administrator even after step-up', async () => {
    const { accessToken } = await login(T1, OWNER);
    await stepUp(accessToken);
    expect((await call('POST', '/v0/admin/roles', { token: accessToken, body: { userId: AUTHOR, role: 'administrator' } })).status).toBe(403);
  });
  it('refuses a self-grant, a bad role, a bad user id, and a user from another tenant', async () => {
    const { accessToken } = await login(T1, ADMIN);
    await stepUp(accessToken);
    expect((await call('POST', '/v0/admin/roles', { token: accessToken, body: { userId: ADMIN, role: 'author' } })).status).toBe(403);
    expect((await call('POST', '/v0/admin/roles', { token: accessToken, body: { userId: AUTHOR, role: 'root' } })).status).toBe(400);
    expect((await call('POST', '/v0/admin/roles', { token: accessToken, body: { userId: 'nope', role: 'author' } })).status).toBe(400);
    expect((await call('POST', '/v0/admin/roles', { token: accessToken, body: { userId: ADMIN_B, role: 'author' } })).status).toBe(404);
  });
});

describe('routing', () => {
  it('answers 404 for unknown /v0 paths and 405 for the wrong method', async () => {
    const { accessToken } = await login(T1, ADMIN);
    expect((await call('GET', '/v0/nothing', { token: accessToken })).status).toBe(404);
    expect((await call('POST', '/v0/me', { token: accessToken, body: {} })).status).toBe(405);
  });
});

describe('guessing the test secret is slowed down (kept last: it uses up the allowance)', () => {
  it('answers 429 after ten failures', async () => {
    let last = 0;
    for (let i = 0; i < 14; i++) last = (await call('POST', '/v0/test/login', { secret: 'g'.repeat(32), body: { tenantId: T1, userId: ADMIN } })).status;
    expect(last).toBe(429);
  });
});
