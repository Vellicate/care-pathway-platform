import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain, type AuditEvent, type AuditEventInput } from '@care-pathway/audit';
import { loadConfig } from '@care-pathway/config';
import type { Role } from '@care-pathway/policy';
import { InMemorySessionStore, SessionService } from '@care-pathway/sessions';
import type { IntakeOutcome, IntakeReport } from '@care-pathway/zip-intake';
import { createApp } from '../src/server.js';
import type { ApiServices, Directory, TenantAudit } from '../src/services.js';

const T1 = 'a0000000-0000-4000-8000-000000000001';
const AUTHOR = 'a0000000-0000-4000-8000-0000000000a2';
const CLINICIAN = 'a0000000-0000-4000-8000-0000000000a6';
const ADMIN = 'a0000000-0000-4000-8000-0000000000a1';
const SECRET = 'I'.repeat(32);

class FakeDirectory implements Directory {
  private users = new Map<string, Set<Role>>();
  add(id: string, roles: Role[]) { this.users.set(id, new Set(roles)); }
  async getUser(_t: string, id: string) { return this.users.has(id) ? { id, displayName: 'Synthetic', synthetic: true } : null; }
  async rolesFor(_t: string, id: string) { return [...(this.users.get(id) ?? [])]; }
  async grantRole() { /* unused */ }
}
class FakeAudit implements TenantAudit {
  log = new InMemoryAuditLog();
  async append(_t: string, i: AuditEventInput): Promise<AuditEvent> { return this.log.append(i); }
  async recent(_t: string, limit: number) { const all = this.log.events(); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; }
}

const directory = new FakeDirectory();
directory.add(AUTHOR, ['author']); directory.add(CLINICIAN, ['clinician']); directory.add(ADMIN, ['administrator']);
const audit = new FakeAudit();
const calls: number[] = [];
let release: (() => void) | null = null;
let slow = false;
const report = (accepted: boolean): IntakeReport => ({ accepted, sha256: 'ab'.repeat(32), sizeBytes: 5, counts: { entries: 1, files: 1, accepted: accepted ? 1 : 0, ignored: 0 }, refusals: accepted ? [] : [{ code: 'EMAIL_FILE', message: 'an email file' }], ignored: [], notes: [], files: [] });
let nextAccepted = true;

let base = ''; let close: () => Promise<void>; let noIntakeBase = ''; let closeNo: () => Promise<void>;
const MAX = 1000;
beforeAll(async () => {
  const config = loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET });
  const intake: ApiServices['intake'] = {
    maxBytes: MAX,
    profile: 'test',
    async run(zip): Promise<IntakeOutcome> {
      calls.push(zip.length);
      if (slow) await new Promise<void>((r) => { release = r; });
      return { report: report(nextAccepted), sandbox: { timedOut: false, networkIsolated: false, durationMs: 1 } };
    },
  };
  const services: ApiServices = { sessions: new SessionService(new InMemorySessionStore()), directory, audit, testLoginSecret: SECRET, intake };
  const s1 = createApp(config, new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => s1.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(s1.address() as AddressInfo).port}`; close = () => new Promise<void>((r) => s1.close(() => r()));
  const s2 = createApp(config, new InMemoryAuditLog(), async () => null, {}, { ...services, intake: undefined });
  await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r)); noIntakeBase = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`; closeNo = () => new Promise<void>((r) => s2.close(() => r()));
});
afterAll(async () => { await close(); await closeNo(); });

const login = async (b: string, u: string) => ((await (await fetch(`${b}/v0/test/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-login-secret': SECRET }, body: JSON.stringify({ tenantId: T1, userId: u }) })).json()) as { accessToken: string }).accessToken;
const post = (b: string, token: string | null, body: Buffer | string, type = 'application/zip') =>
  fetch(`${b}/v0/imports/check`, { method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': type }, body: body as BodyInit });

describe('POST /v0/imports/check', () => {
  it('needs a signed-in user, and the package.upload permission', async () => {
    expect((await post(base, null, Buffer.from('PK'))).status).toBe(401);
    for (const u of [CLINICIAN, ADMIN]) expect((await post(base, await login(base, u), Buffer.from('PK'))).status).toBe(403);
    expect(calls).toEqual([]); // the check never ran for them
  });
  it('lets an author upload, runs the check, and returns the report as a dry run', async () => {
    const r = await post(base, await login(base, AUTHOR), Buffer.from('zipbytes'));
    expect(r.status).toBe(200);
    const body = (await r.json()) as Record<string, any>;
    expect(body['accepted']).toBe(true);
    expect(body['sandbox']).toMatchObject({ timedOut: false });
    expect(body['note']).toMatch(/nothing was stored/i);
    expect(calls).toEqual([8]);
  });
  it('returns a refusal as a normal answer with the reasons', async () => {
    nextAccepted = false;
    const r = await post(base, await login(base, AUTHOR), Buffer.from('zipbytes'));
    nextAccepted = true;
    expect(r.status).toBe(200);
    expect(((await r.json()) as Record<string, any>)['refusals'][0].code).toBe('EMAIL_FILE');
  });
  it('refuses other content types, empty bodies, and bodies over the limit, before the check runs', async () => {
    const token = await login(base, AUTHOR);
    const before = calls.length;
    expect((await post(base, token, 'x', 'text/plain')).status).toBe(415);
    expect((await post(base, token, Buffer.alloc(0))).status).toBe(400);
    expect((await post(base, token, Buffer.alloc(MAX + 1, 1))).status).toBe(413);
    expect(calls.length).toBe(before);
  });
  it('rejects the wrong method', async () => {
    expect((await fetch(`${base}/v0/imports/check`, { headers: { authorization: `Bearer ${await login(base, AUTHOR)}` } })).status).toBe(405);
  });
  it('answers 404 when the importer is not available', async () => {
    expect((await post(noIntakeBase, await login(noIntakeBase, AUTHOR), Buffer.from('x'))).status).toBe(404);
  });
  it('audits each check with identifiers only (a short hash, never file names or contents)', async () => {
    const events = audit.log.events().filter((e) => e.action === 'import.checked');
    expect(events.length).toBeGreaterThanOrEqual(2);
    expect(events[0]).toMatchObject({ actorId: AUTHOR, resourceType: 'import', outcome: 'success' });
    expect(events[0]!.resourceId).toMatch(/^[0-9a-f]{32}$/);
    expect(verifyChain(audit.log.events()).ok).toBe(true);
  });
  it('runs one check at a time: a second upload while one is running is told to wait', async () => {
    const token = await login(base, AUTHOR);
    slow = true;
    const first = post(base, token, Buffer.from('first'));
    for (let i = 0; i < 50 && !release; i++) await new Promise((r) => setTimeout(r, 20));
    expect(release).not.toBeNull();
    expect((await post(base, token, Buffer.from('second'))).status).toBe(429);
    slow = false; release!(); release = null;
    expect((await first).status).toBe(200);
    expect((await post(base, token, Buffer.from('third'))).status).toBe(200); // free again afterwards
  });
});
