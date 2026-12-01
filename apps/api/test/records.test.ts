import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain, type AuditEvent, type AuditEventInput } from '@care-pathway/audit';
import { GENESIS, hashEvent, planNextEvent, type EventRequest, type PatientEvent, type RecordStore } from '@care-pathway/clinical-record';
import { loadConfig } from '@care-pathway/config';
import type { Role } from '@care-pathway/policy';
import { InMemorySessionStore, SessionService } from '@care-pathway/sessions';
import { createApp } from '../src/server.js';
import type { ApiServices, Directory, TenantAudit } from '../src/services.js';

const T1 = 'a0000000-0000-4000-8000-000000000001';
const T2 = 'b0000000-0000-4000-8000-000000000001';
const ADMIN = 'a0000000-0000-4000-8000-0000000000a1';
const CLINICIAN = 'a0000000-0000-4000-8000-0000000000a6';
const NURSE = 'a0000000-0000-4000-8000-0000000000a7';
const CLINICIAN_B = 'b0000000-0000-4000-8000-0000000000b2';
const SECRET = 'R'.repeat(32);

class FakeDirectory implements Directory {
  private users = new Map<string, Set<Role>>();
  add(t: string, id: string, roles: Role[]) { this.users.set(`${t}|${id}`, new Set(roles)); }
  async getUser(t: string, id: string) { return this.users.has(`${t}|${id}`) ? { id, displayName: `Synthetic ${id.slice(-2)}`, synthetic: true } : null; }
  async rolesFor(t: string, id: string) { return [...(this.users.get(`${t}|${id}`) ?? [])].sort(); }
  async grantRole() { /* not used here */ }
}
class FakeAudit implements TenantAudit {
  logs = new Map<string, InMemoryAuditLog>();
  private log(t: string) { let l = this.logs.get(t); if (!l) { l = new InMemoryAuditLog(); this.logs.set(t, l); } return l; }
  async append(t: string, i: AuditEventInput): Promise<AuditEvent> { return this.log(t).append(i); }
  async recent(t: string, limit: number) { const all = this.log(t).events(); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; }
}
/** Uses the real rules and hash chain from the clinical-record package; only storage is in memory. */
class FakeRecords implements RecordStore {
  private histories = new Map<string, PatientEvent[]>();
  private relations = new Set<string>();
  private build(h: readonly PatientEvent[], patientId: string, by: string, req: EventRequest): PatientEvent {
    const plan = planNextEvent(h, req);
    const base = { patientId, sequence: h.length, id: randomUUID(), kind: plan.kind, encounterId: plan.encounterId, recordedBy: by, recordedAt: new Date().toISOString(), payload: plan.payload, correctsEventId: plan.correctsEventId, previousHash: h.length ? h[h.length - 1]!.hash : GENESIS };
    return { ...base, hash: hashEvent(base) };
  }
  async registerPatient(t: string, by: string, payload: unknown) {
    const patientId = randomUUID();
    const event = this.build([], patientId, by, { kind: 'patient.registered', payload });
    this.histories.set(`${t}|${patientId}`, [event]); this.relations.add(`${t}|${by}|${patientId}`);
    return { patientId, event };
  }
  async append(t: string, p: string, by: string, req: EventRequest) {
    const h = this.histories.get(`${t}|${p}`) ?? [];
    const e = this.build(h, p, by, req); this.histories.set(`${t}|${p}`, [...h, e]); return e;
  }
  async history(t: string, p: string) { return this.histories.get(`${t}|${p}`) ?? []; }
  async hasCareRelationship(t: string, u: string, p: string) { return this.relations.has(`${t}|${u}|${p}`); }
  async listPatientsFor(t: string, u: string) {
    return [...this.relations].filter((r) => r.startsWith(`${t}|${u}|`)).map((r) => { const patientId = r.split('|')[2]!; return { patientId, label: String(this.histories.get(`${t}|${patientId}`)![0]!.payload['label']) }; });
  }
}

const directory = new FakeDirectory();
directory.add(T1, ADMIN, ['administrator']); directory.add(T1, CLINICIAN, ['clinician']); directory.add(T1, NURSE, ['nurse']); directory.add(T2, CLINICIAN_B, ['clinician']);
const audit = new FakeAudit();
const sessions = new SessionService(new InMemorySessionStore());
const records = new FakeRecords();

async function start(env: Record<string, string>, withRecords = true) {
  const config = loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET, ...env });
  const services: ApiServices = { sessions, directory, audit, ...(withRecords ? { records } : {}), testLoginSecret: SECRET };
  const server = createApp(config, new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
  return { base: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, close: () => new Promise<void>((r) => server.close(() => r())) };
}
let withScope: Awaited<ReturnType<typeof start>>; let noScope: Awaited<ReturnType<typeof start>>; let noRecords: Awaited<ReturnType<typeof start>>;
beforeAll(async () => { withScope = await start({ TEST_CLINICAL_SCOPE: 'true' }); noScope = await start({}); noRecords = await start({ TEST_CLINICAL_SCOPE: 'true' }, false); });
afterAll(async () => { await Promise.all([withScope.close(), noScope.close(), noRecords.close()]); });

async function call(srv: { base: string }, method: string, path: string, opts: { token?: string; body?: unknown } = {}) {
  const headers: Record<string, string> = {};
  if (opts.token) headers['authorization'] = `Bearer ${opts.token}`;
  if (opts.body !== undefined) headers['content-type'] = 'application/json';
  const res = await fetch(`${srv.base}${path}`, { method, headers, body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined });
  return { status: res.status, json: (await res.json()) as Record<string, any> };
}
const loginAt = async (srv: { base: string }, t: string, u: string) => {
  const res = await fetch(`${srv.base}/v0/test/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-login-secret': SECRET }, body: JSON.stringify({ tenantId: t, userId: u }) });
  return ((await res.json()) as { accessToken: string }).accessToken;
};

describe('without the stand-in scope, clinical access is denied for everyone (decision D7 is open)', () => {
  it('refuses even a clinician', async () => {
    const token = await loginAt(noScope, T1, CLINICIAN);
    const r = await call(noScope, 'POST', '/v0/patients', { token, body: { label: 'Synthetic Patient 1' } });
    expect(r.status).toBe(403);
    expect(r.json['reasons'].join(' ')).toMatch(/scope-of-practice matrix is not approved/);
    expect((await call(noScope, 'GET', '/v0/patients', { token })).status).toBe(403);
  });
  it('answers 404 when there is no record store at all', async () => {
    const token = await loginAt(noRecords, T1, CLINICIAN);
    expect((await call(noRecords, 'GET', '/v0/patients', { token })).status).toBe(404);
  });
});

describe('who may create and read records (stand-in scope)', () => {
  it('needs a signed-in user', async () => {
    expect((await call(withScope, 'GET', '/v0/patients')).status).toBe(401);
    expect((await call(withScope, 'POST', '/v0/patients', { body: { label: 'Synthetic X' } })).status).toBe(401);
  });
  it('lets a clinician register a patient but not a nurse or an administrator', async () => {
    for (const u of [NURSE, ADMIN]) {
      const token = await loginAt(withScope, T1, u);
      expect((await call(withScope, 'POST', '/v0/patients', { token, body: { label: 'Synthetic Patient N' } })).status).toBe(403);
    }
  });
  it('refuses labels that are not synthetic, unknown fields and missing fields', async () => {
    const token = await loginAt(withScope, T1, CLINICIAN);
    expect((await call(withScope, 'POST', '/v0/patients', { token, body: { label: 'Real Person' } })).status).toBe(400);
    expect((await call(withScope, 'POST', '/v0/patients', { token, body: { label: 'Synthetic P', dob: '1980' } })).status).toBe(400);
    expect((await call(withScope, 'POST', '/v0/patients', { token, body: {} })).status).toBe(400);
  });
});

describe('a synthetic visit, end to end', () => {
  let token = ''; let nurse = ''; let patientId = ''; let encounterId = ''; let noteId = '';
  beforeAll(async () => { token = await loginAt(withScope, T1, CLINICIAN); nurse = await loginAt(withScope, T1, NURSE); });

  it('registers a patient and lists it for the registering clinician only', async () => {
    const r = await call(withScope, 'POST', '/v0/patients', { token, body: { label: 'Synthetic Patient 0001' } });
    expect(r.status).toBe(201);
    patientId = r.json['patientId'];
    expect((await call(withScope, 'GET', '/v0/patients', { token })).json['patients']).toEqual([{ patientId, label: 'Synthetic Patient 0001' }]);
    expect((await call(withScope, 'GET', '/v0/patients', { token: nurse })).json['patients']).toEqual([]);
  });
  it('opens an encounter, once at a time', async () => {
    const r = await call(withScope, 'POST', `/v0/patients/${patientId}/encounters`, { token, body: { reason: 'Synthetic visit' } });
    expect(r.status).toBe(201);
    encounterId = r.json['encounterId'];
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/encounters`, { token, body: { reason: 'second' } })).status).toBe(409);
  });
  it('adds a note to the open encounter and refuses a wrong encounter or an invalid note', async () => {
    const r = await call(withScope, 'POST', `/v0/patients/${patientId}/encounters/${encounterId}/notes`, { token, body: { text: 'first note' } });
    expect(r.status).toBe(201);
    noteId = r.json['eventId'];
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/encounters/${randomUUID()}/notes`, { token, body: { text: 'x' } })).status).toBe(409);
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/encounters/${encounterId}/notes`, { token, body: { text: 'x', extra: 1 } })).status).toBe(400);
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/encounters/${encounterId}/notes`, { token, body: {} })).status).toBe(400);
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/encounters/not-a-uuid/notes`, { token, body: { text: 'x' } })).status).toBe(400);
  });
  it('corrects the note by adding a correction, and closes the encounter', async () => {
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/corrections`, { token, body: { correctsEventId: noteId, text: 'corrected note' } })).status).toBe(201);
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/corrections`, { token, body: { correctsEventId: randomUUID(), text: 'x' } })).status).toBe(409);
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/corrections`, { token, body: { text: 'no target' } })).status).toBe(400);
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/encounters/${encounterId}/close`, { token, body: {} })).status).toBe(201);
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/encounters/${encounterId}/notes`, { token, body: { text: 'too late' } })).status).toBe(409);
  });
  it('shows the whole history with the original beside its correction, and an intact chain', async () => {
    const r = await call(withScope, 'GET', `/v0/patients/${patientId}/history`, { token });
    expect(r.status).toBe(200);
    expect(r.json['chainOk']).toBe(true);
    expect(r.json['label']).toBe('Synthetic Patient 0001');
    expect(r.json['events'].map((e: any) => e.kind)).toEqual(['patient.registered', 'encounter.opened', 'note.added', 'correction.added', 'encounter.closed']);
    expect(r.json['encounters'][0].notes[0].text).toBe('first note');
    expect(r.json['encounters'][0].notes[0].corrections[0].text).toBe('corrected note');
  });
  it('keeps the patient from a nurse with no care relationship, and from other tenants, with identical answers', async () => {
    const asNurse = await call(withScope, 'GET', `/v0/patients/${patientId}/history`, { token: nurse });
    const otherTenant = await call(withScope, 'GET', `/v0/patients/${patientId}/history`, { token: await loginAt(withScope, T2, CLINICIAN_B) });
    const doesNotExist = await call(withScope, 'GET', `/v0/patients/${randomUUID()}/history`, { token });
    for (const r of [asNurse, otherTenant, doesNotExist]) expect(r.status).toBe(403);
    expect(otherTenant.json).toEqual(asNurse.json);
    expect(doesNotExist.json).toEqual(asNurse.json); // no way to tell "exists" from "does not exist"
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/encounters`, { token: await loginAt(withScope, T2, CLINICIAN_B), body: { reason: 'x' } })).status).toBe(403);
  });
  it('records every decision and every change in the tenant\'s audit log, with identifiers only', async () => {
    const a = await call(withScope, 'GET', '/v0/audit?limit=200', { token: await loginAt(withScope, T1, ADMIN) });
    expect(a.status).toBe(200);
    const actions: string[] = a.json['events'].map((e: any) => e.action);
    for (const expected of ['record.patient_registered', 'record.encounter_opened', 'record.note_added', 'record.correction_added', 'record.encounter_closed', 'policy.denied']) expect(actions).toContain(expected);
    expect(JSON.stringify(a.json)).not.toContain('first note'); // clinical text never reaches the audit log
    expect(a.json['chainOk']).toBe(true);
  });
  it('rejects the wrong method and unknown sub-paths', async () => {
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/history`, { token, body: {} })).status).toBe(405);
    expect((await call(withScope, 'GET', `/v0/patients/${patientId}/encounters`, { token })).status).toBe(405);
    expect((await call(withScope, 'POST', `/v0/patients/${patientId}/nothing`, { token, body: {} })).status).toBe(404);
    expect((await call(withScope, 'GET', '/v0/patients/not-a-uuid/history', { token })).status).toBe(400);
  });
});
