import { createHash } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain, type AuditEvent, type AuditEventInput } from '@care-pathway/audit';
import { loadConfig } from '@care-pathway/config';
import { InMemoryImportStore, InMemoryObjectStore } from '@care-pathway/imports';
import type { Role } from '@care-pathway/policy';
import { InMemorySessionStore, SessionService } from '@care-pathway/sessions';
import type { IntakeOutcome } from '@care-pathway/zip-intake';
import { createApp } from '../src/server.js';
import type { ApiServices, Directory, TenantAudit } from '../src/services.js';

const T1 = 'a0000000-0000-4000-8000-000000000001';
const T2 = 'b0000000-0000-4000-8000-000000000001';
const AUTHOR = 'a0000000-0000-4000-8000-0000000000a2';
const OWNER = 'a0000000-0000-4000-8000-0000000000a3';
const REVIEWER = 'a0000000-0000-4000-8000-0000000000a4';
const CLINICIAN = 'a0000000-0000-4000-8000-0000000000a6';
const AUTHOR_B = 'b0000000-0000-4000-8000-0000000000b2';
const SECRET = 'S'.repeat(32);

class FakeDirectory implements Directory {
  private users = new Map<string, Set<Role>>();
  add(t: string, id: string, roles: Role[]) { this.users.set(`${t}|${id}`, new Set(roles)); }
  async getUser(t: string, id: string) { return this.users.has(`${t}|${id}`) ? { id, displayName: 'Synthetic', synthetic: true } : null; }
  async rolesFor(t: string, id: string) { return [...(this.users.get(`${t}|${id}`) ?? [])]; }
  async grantRole() { /* unused */ }
}
class FakeAudit implements TenantAudit {
  logs = new Map<string, InMemoryAuditLog>();
  private log(t: string) { let l = this.logs.get(t); if (!l) { l = new InMemoryAuditLog(); this.logs.set(t, l); } return l; }
  async append(t: string, i: AuditEventInput): Promise<AuditEvent> { return this.log(t).append(i); }
  async recent(t: string, limit: number) { const all = this.log(t).events(); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; }
}

import { refusedReport, scenario, scenarioWithCandidates } from './fixtures/import-scenario.js';

const runs: string[] = [];
let failNext = false;
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const intake: NonNullable<ApiServices['intake']> = {
  maxBytes: 1000, profile: 'test',
  async run(zip, name): Promise<IntakeOutcome> {
    runs.push(name ?? '');
    const s = sha(zip);
    const meta = { timedOut: false, networkIsolated: false, durationMs: 1 };
    if (failNext) { failNext = false; return { report: { ...refusedReport(s), refusals: [{ code: 'SANDBOX_FAILED', message: 'took too long' }] }, sandbox: { ...meta, timedOut: true } }; }
    return { report: zip.toString().startsWith('REFUSE') ? refusedReport(s) : zip.toString().startsWith('CANDS') ? scenarioWithCandidates(s) : scenario(s), sandbox: meta };
  },
};

const directory = new FakeDirectory();
directory.add(T1, AUTHOR, ['author']); directory.add(T1, OWNER, ['clinical_owner']); directory.add(T1, REVIEWER, ['second_reviewer']); directory.add(T1, CLINICIAN, ['clinician']); directory.add(T2, AUTHOR_B, ['author']);
const audit = new FakeAudit(); const store = new InMemoryImportStore(); const objects = new InMemoryObjectStore();
let base = ''; let close: () => Promise<void>; let withoutBase = ''; let closeWithout: () => Promise<void>;
beforeAll(async () => {
  const config = loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET });
  const services: ApiServices = { sessions: new SessionService(new InMemorySessionStore()), directory, audit, testLoginSecret: SECRET, intake, imports: { store, objects } };
  const s1 = createApp(config, new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => s1.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(s1.address() as AddressInfo).port}`; close = () => new Promise<void>((r) => s1.close(() => r()));
  const s2 = createApp(config, new InMemoryAuditLog(), async () => null, {}, { ...services, imports: undefined });
  await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r)); withoutBase = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`; closeWithout = () => new Promise<void>((r) => s2.close(() => r()));
});
afterAll(async () => { await close(); await closeWithout(); });

const login = async (b: string, t: string, u: string) => ((await (await fetch(`${b}/v0/test/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-login-secret': SECRET }, body: JSON.stringify({ tenantId: t, userId: u }) })).json()) as { accessToken: string }).accessToken;
const upload = (token: string | null, body: string, name = 'Trauma.zip', b = base) => fetch(`${b}/v0/imports`, { method: 'POST', headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), 'content-type': 'application/zip', 'x-upload-name': name }, body });
const get = async (token: string, path: string, b = base) => { const r = await fetch(`${b}${path}`, { headers: { authorization: `Bearer ${token}` } }); return { status: r.status, json: (await r.json()) as Record<string, any> }; };
const decide = async (token: string, id: string, body: unknown) => { const r = await fetch(`${base}/v0/imports/${id}/decisions`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) }); return { status: r.status, json: (await r.json()) as Record<string, any> }; };

describe('storing an upload', () => {
  let author = ''; let id = '';
  beforeAll(async () => { author = await login(base, T1, AUTHOR); });

  it('needs a signed-in user with the upload permission', async () => {
    expect((await upload(null, 'zip-a')).status).toBe(401);
    expect((await upload(await login(base, T1, CLINICIAN), 'zip-a')).status).toBe(403);
    expect((await upload(await login(base, T1, REVIEWER), 'zip-a')).status).toBe(403);
    expect(runs).toEqual([]);
  });
  it('stores an accepted upload with its original, and says what is left to decide', async () => {
    const r = await upload(author, 'zip-a');
    expect(r.status).toBe(201);
    const j = (await r.json()) as Record<string, any>;
    id = j['import'].id;
    expect(j).toMatchObject({ existing: false, import: { status: 'accepted', objectStored: true, uploadName: 'Trauma.zip', progress: { total: 7, decided: 0, open: 7, ready: false } } });
    expect((await objects.get(T1, sha(Buffer.from('zip-a'))))!.toString()).toBe('zip-a');
  });
  it('returns the same record for identical bytes without checking again', async () => {
    const before = runs.length;
    const r = await upload(author, 'zip-a');
    expect(r.status).toBe(200);
    expect(((await r.json()) as Record<string, any>)).toMatchObject({ existing: true, import: { id } });
    expect(runs.length).toBe(before);
  });
  it('records different bytes as a new import', async () => {
    const j = (await (await upload(author, 'zip-b')).json()) as Record<string, any>;
    expect(j['import'].id).not.toBe(id);
  });
  it('stores a refused upload as a report only, with no original, and takes no decisions on it', async () => {
    const r = await upload(author, 'REFUSE-me');
    expect(r.status).toBe(201);
    const j = (await r.json()) as Record<string, any>;
    expect(j['import']).toMatchObject({ status: 'refused', objectStored: false });
    expect(await objects.get(T1, sha(Buffer.from('REFUSE-me')))).toBeNull();
    const d = await decide(author, j['import'].id, { kind: 'library', subject: 'x', choice: { kind: 'library' } });
    expect(d.status).toBe(409);
  });
  it('never stores a failed check, so the same bytes can be tried again', async () => {
    const count = (await get(author, '/v0/imports')).json['imports'].length;
    failNext = true;
    expect((await upload(author, 'zip-c')).status).toBe(503);
    expect((await get(author, '/v0/imports')).json['imports']).toHaveLength(count);
    expect((await upload(author, 'zip-c')).status).toBe(201);
  });
  it('refuses wrong content types, empty bodies and bodies over the limit', async () => {
    const r = (type: string, body: BodyInit) => fetch(`${base}/v0/imports`, { method: 'POST', headers: { authorization: `Bearer ${author}`, 'content-type': type }, body });
    expect((await r('text/plain', 'x')).status).toBe(415);
    expect((await r('application/zip', '')).status).toBe(400);
    expect((await r('application/zip', 'x'.repeat(1001))).status).toBe(413);
  });
});

describe('reading imports', () => {
  it('lets authors, reviewers and the owner read, and not clinicians', async () => {
    const author = await login(base, T1, AUTHOR);
    const id = (await get(author, '/v0/imports')).json['imports'][0].id as string;
    for (const u of [AUTHOR, REVIEWER, OWNER]) expect((await get(await login(base, T1, u), `/v0/imports/${id}`)).status).toBe(200);
    expect((await get(await login(base, T1, CLINICIAN), `/v0/imports/${id}`)).status).toBe(403);
    expect((await get(await login(base, T1, CLINICIAN), '/v0/imports')).status).toBe(403);
  });
  it('returns the report, the progress and the open items', async () => {
    const author = await login(base, T1, AUTHOR);
    const id = (await get(author, '/v0/imports')).json['imports'].find((i: any) => i.status === 'accepted').id as string;
    const j = (await get(author, `/v0/imports/${id}`)).json;
    expect(j['report'].analysis.packages.length).toBeGreaterThan(0);
    expect(j['progress'].openItems.length).toBe(7);
    expect(j['progress'].openItems.map((i: any) => i.kind).sort()).toEqual(['conflict', 'duplicate', 'hub', 'hub', 'link', 'link', 'link']);
  });
  it('shows another tenant nothing', async () => {
    const other = await login(base, T2, AUTHOR_B);
    const id = (await get(await login(base, T1, AUTHOR), '/v0/imports')).json['imports'][0].id as string;
    expect((await get(other, '/v0/imports')).json['imports']).toEqual([]);
    expect((await get(other, `/v0/imports/${id}`)).status).toBe(404);
    expect((await decide(other, id, { kind: 'library', subject: 'x', choice: { kind: 'library' } })).status).toBe(404);
  });
  it('rejects a bad import id, the wrong method, and answers 404 when storing is not enabled', async () => {
    const author = await login(base, T1, AUTHOR);
    expect((await get(author, '/v0/imports/not-a-uuid')).status).toBe(400);
    expect((await fetch(`${base}/v0/imports/${'a'.repeat(8)}-aaaa-4aaa-8aaa-${'a'.repeat(12)}`, { method: 'PUT', headers: { authorization: `Bearer ${author}` } })).status).toBe(405);
    expect((await get(await login(withoutBase, T1, AUTHOR), '/v0/imports', withoutBase)).status).toBe(404);
    expect((await upload(await login(withoutBase, T1, AUTHOR), 'zip-a', 'x.zip', withoutBase)).status).toBe(404);
  });
});

describe('recording decisions', () => {
  let author = ''; let owner = ''; let id = ''; let report: any;
  beforeAll(async () => {
    author = await login(base, T1, AUTHOR); owner = await login(base, T1, OWNER);
    id = ((await (await upload(author, 'zip-for-decisions')).json()) as Record<string, any>)['import'].id;
    report = (await get(author, `/v0/imports/${id}`)).json['report'];
  });
  const open = async () => (await get(author, `/v0/imports/${id}`)).json['progress'].openItems as { kind: string; subject: string; proposed?: string }[];
  const choiceFor = (item: { kind: string; subject: string; proposed?: string }): Record<string, unknown> => {
    const a = report.analysis;
    if (item.kind === 'hub') return { hub: item.proposed };
    if (item.kind === 'conflict') return { action: 'adopt_proposal' };
    if (item.kind === 'duplicate') return { same: true };
    const f = [...a.links.toConfirm, ...a.links.ambiguous, ...a.links.unresolved].find((x: any) => `${x.from}|${x.target}` === item.subject);
    if (f.outcome === 'proposed') return { to: f.to };
    if (f.outcome === 'ambiguous') return { to: f.candidates[0] };
    return { placeholder: true, reason: 'to be written' };
  };

  it('lets an author decide hubs and links but not section conflicts, which are the clinical owner\'s', async () => {
    const items = await open();
    const conflict = items.find((i) => i.kind === 'conflict')!;
    const denied = await decide(author, id, { kind: 'conflict', subject: conflict.subject, choice: { action: 'adopt_proposal' } });
    expect(denied.status).toBe(403);
    expect(denied.json['reasons'].join(' ')).toMatch(/Only the clinical owner/);
    const hub = items.find((i) => i.kind === 'hub')!;
    const r = await decide(author, id, { kind: 'hub', subject: hub.subject, choice: { hub: hub.proposed }, note: 'confirmed after reading' });
    expect(r.status).toBe(201);
    expect(r.json['decision']).toMatchObject({ decidedBy: AUTHOR, note: 'confirmed after reading' });
    expect(r.json['progress']).toMatchObject({ decided: 1, open: 6 });
  });
  it('refuses a reviewer, a wrong kind, malformed input and something that is not in the report', async () => {
    const reviewer = await login(base, T1, REVIEWER);
    expect((await decide(reviewer, id, { kind: 'hub', subject: 'Headache', choice: { library: true } })).status).toBe(403);
    expect((await decide(author, id, { kind: 'nonsense', subject: 'x', choice: {} })).status).toBe(400);
    expect((await decide(author, id, { kind: 'hub', subject: 'Headache', choice: { hub: 'Headache/MENINGITIS.docx' }, extra: 1 })).status).toBe(400);
    expect((await decide(author, id, { kind: 'hub', subject: 'No such package', choice: { library: true } })).status).toBe(422);
    expect((await decide(author, id, { kind: 'link', subject: 'x|y', choice: { placeholder: true } })).status).toBe(422);
  });
  it('lets the latest decision stand and keeps the history', async () => {
    const hub = (await open()).find((i) => i.kind === 'hub')!;
    await decide(author, id, { kind: 'hub', subject: hub.subject, choice: { library: true } });
    const j = (await get(author, `/v0/imports/${id}`)).json;
    expect(j['decisions'].find((d: any) => d.subject === hub.subject).choice).toEqual({ library: true });
    const history = (await get(author, `/v0/imports/${id}/decisions`)).json['decisions'];
    expect(history.filter((d: any) => d.subject === hub.subject).length).toBeGreaterThanOrEqual(1);
  });
  it('reaches "ready" when every item has a decision, the owner taking the conflict and the duplicate', async () => {
    for (const item of await open()) {
      const who = item.kind === 'conflict' || item.kind === 'duplicate' ? owner : author;
      const r = await decide(who, id, { kind: item.kind, subject: item.subject, choice: choiceFor(item) });
      expect(r.status, `${item.kind} ${item.subject}`).toBe(201);
    }
    const j = (await get(author, `/v0/imports/${id}`)).json;
    expect(j['progress']).toMatchObject({ open: 0, ready: true });
  });
  it('audits every upload and decision with identifiers only, never names or choices', async () => {
    const a = audit.logs.get(T1)!.events();
    const actions = a.map((e) => e.action);
    for (const expected of ['import.stored', 'import.reuploaded', 'import.decision_recorded', 'policy.denied']) expect(actions).toContain(expected);
    const text = JSON.stringify(a);
    for (const leaked of ['Trauma.zip', 'MENINGITIS', 'Annotation', 'to be written', 'confirmed after reading']) expect(text).not.toContain(leaked);
    expect(verifyChain(a).ok).toBe(true);
  });
});

describe('reviewing candidate rules through the JSON route', () => {
  let author = ''; let owner = ''; let reviewer = ''; let id = ''; let groups: { id: string; type: string; source: string; occurrences: number }[] = [];
  beforeAll(async () => {
    author = await login(base, T1, AUTHOR); owner = await login(base, T1, OWNER); reviewer = await login(base, T1, REVIEWER);
    id = ((await (await upload(author, 'CANDS-for-review')).json()) as Record<string, any>)['import'].id;
    groups = (await get(author, `/v0/imports/${id}`)).json['candidateGroups'];
  });
  it('lists the candidates the owner reviews, identical ones together, with ids to decide on', async () => {
    expect(groups.map((g) => g.type).sort()).toEqual(['advice_in_option', 'dose_regimen', 'threshold']);
    expect(groups.find((g) => g.type === 'advice_in_option')!.occurrences).toBe(2);
    expect(groups.every((g) => /^[0-9a-f]{16}$/.test(g.id))).toBe(true);
    const j = (await get(author, `/v0/imports/${id}`)).json;
    expect(j['progress']).toMatchObject({ rules: { total: 3, decided: 0 }, ready: false });
  });
  it('is the clinical owner\'s review alone: an author and a reviewer are refused', async () => {
    for (const [who, token] of [['author', author], ['reviewer', reviewer]] as const) {
      const r = await decide(token, id, { kind: 'candidate', subject: groups[0]!.id, choice: { outcome: 'information' } });
      expect(r.status, who).toBe(403);
    }
    expect((await decide(author, id, { kind: 'candidate', subject: groups[0]!.id, choice: { outcome: 'information' } })).json['reasons'].join(' ')).toMatch(/Only the clinical owner/);
  });
  it('records the owner\'s review, counts it apart from what is left to decide, and keeps the latest', async () => {
    const dose = groups.find((g) => g.type === 'dose_regimen')!;
    const r = await decide(owner, id, { kind: 'candidate', subject: dose.id, choice: { outcome: 'rule', population: 'adult' }, note: 'needs a calculator' });
    expect(r.status).toBe(201);
    expect(r.json['decision']).toMatchObject({ kind: 'candidate', decidedBy: OWNER, note: 'needs a calculator', choice: { outcome: 'rule', population: 'adult' } });
    expect(r.json['progress']).toMatchObject({ rules: { total: 3, decided: 1 }, decided: 0 });
    await decide(owner, id, { kind: 'candidate', subject: dose.id, choice: { outcome: 'information' } });
    const j = (await get(author, `/v0/imports/${id}`)).json;
    expect(j['progress'].rules.decided).toBe(1);
    expect(j['decisions'].find((d: any) => d.subject === dose.id).choice).toEqual({ outcome: 'information' });
    expect((await get(author, `/v0/imports/${id}/decisions`)).json['decisions'].filter((d: any) => d.subject === dose.id)).toHaveLength(2);
  });
  it('refuses a rule with no population, an unknown outcome, extra fields and an item that is not in the import', async () => {
    const g = groups[0]!.id;
    expect((await decide(owner, id, { kind: 'candidate', subject: g, choice: { outcome: 'rule' } })).status).toBe(400);
    expect((await decide(owner, id, { kind: 'candidate', subject: g, choice: { outcome: 'approved' } })).status).toBe(400);
    expect((await decide(owner, id, { kind: 'candidate', subject: g, choice: { outcome: 'rule', population: 'adult', approved: true } })).status).toBe(400);
    expect((await decide(owner, id, { kind: 'candidate', subject: g, choice: { outcome: 'information', population: 'adult' } })).status).toBe(400);
    expect((await decide(owner, id, { kind: 'candidate', subject: 'f'.repeat(16), choice: { outcome: 'information' } })).status).toBe(422);
  });
});
