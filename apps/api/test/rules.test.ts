import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain, type AuditEvent, type AuditEventInput } from '@care-pathway/audit';
import { loadConfig } from '@care-pathway/config';
import { InMemoryImportStore, InMemoryObjectStore, validateDecision } from '@care-pathway/imports';
import type { Role } from '@care-pathway/policy';
import { InMemoryRuleStore } from '@care-pathway/rules';
import { InMemorySessionStore, SessionService } from '@care-pathway/sessions';
import { findCandidates, groupCandidates, type CanonicalElement } from '@care-pathway/zip-intake';
import { createApp } from '../src/server.js';
import type { ApiServices, Directory, TenantAudit } from '../src/services.js';
import { scenario } from './fixtures/import-scenario.js';

const T1 = 'a0000000-0000-4000-8000-000000000001';
const AUTHOR = 'a0000000-0000-4000-8000-0000000000a2'; const OWNER = 'a0000000-0000-4000-8000-0000000000a3'; const REVIEWER = 'a0000000-0000-4000-8000-0000000000a4'; const CLINICIAN = 'a0000000-0000-4000-8000-0000000000a6';
const SECRET = 'R'.repeat(32);
class FakeDirectory implements Directory {
  private users = new Map<string, Set<Role>>();
  add(t: string, id: string, roles: Role[]) { this.users.set(`${t}|${id}`, new Set(roles)); }
  async getUser(t: string, id: string) { return this.users.has(`${t}|${id}`) ? { id, displayName: 'Synthetic', synthetic: true } : null; }
  async rolesFor(t: string, id: string) { return [...(this.users.get(`${t}|${id}`) ?? [])]; }
  async grantRole() { /* unused */ }
}
class FakeAudit implements TenantAudit {
  log = new InMemoryAuditLog();
  async append(_t: string, i: AuditEventInput): Promise<AuditEvent> { return this.log.append(i); }
  async recent(_t: string, limit: number) { const all = this.log.events(); return { events: all.slice(-limit), chainOk: verifyChain(all).ok }; }
}
const directory = new FakeDirectory();
directory.add(T1, AUTHOR, ['author']); directory.add(T1, OWNER, ['clinical_owner']); directory.add(T1, REVIEWER, ['second_reviewer']); directory.add(T1, CLINICIAN, ['clinician']);
const audit = new FakeAudit(); const imports = new InMemoryImportStore(); const rules = new InMemoryRuleStore();
let base = ''; let close: () => Promise<void>; let withoutBase = ''; let closeWithout: () => Promise<void>;
let importId = ''; let scored: string[] = []; let informationOnly = ''; let unreviewed = ''; let dose = '';

// Invented wording: three scored questions, one reviewed as information, one not reviewed, and a dose.
const pv = (n: number) => ({ file: 'x', fileSha256: 'h', paragraph: n, run: 0 });
const drop = (label: string, options: string[], n: number): CanonicalElement => ({ type: 'dropdown', label, options, defaultIndex: null, placeholderStripped: true, kind: 'form_field', prov: pv(n) });
const par = (text: string, n: number): CanonicalElement => ({ type: 'paragraph', text, style: '', prov: pv(n) });

beforeAll(async () => {
  const config = loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET });
  const services: ApiServices = { sessions: new SessionService(new InMemorySessionStore()), directory, audit, testLoginSecret: SECRET, imports: { store: imports, objects: new InMemoryObjectStore() }, rules };
  const s1 = createApp(config, new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => s1.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(s1.address() as AddressInfo).port}`; close = () => new Promise<void>((r) => s1.close(() => r()));
  const s2 = createApp(config, new InMemoryAuditLog(), async () => null, {}, { ...services, rules: undefined });
  await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r)); withoutBase = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`; closeWithout = () => new Promise<void>((r) => s2.close(() => r()));

  const cands = findCandidates([{ path: 'Wound/Score.docx', elements: [
    drop('Alpha response', ['2 Lots', '1 Some', '0 None'], 0), drop('Beta response', ['3 Always', '2 Often', '1 Rarely', '0 Never'], 1), drop('Gamma present?', ['Yes. Score 1', 'No. Score 0'], 2),
    drop('Delta response', ['2 Big', '1 Medium', '0 Small'], 3), drop('Epsilon response', ['2 High', '1 Mid', '0 Low'], 4), par('Drug X 500 mg IV daily for 5 days', 5),
  ] }]);
  const rep = scenario('7'.repeat(64));
  const job = await imports.create(T1, { uploadedBy: AUTHOR, uploadName: 'Scores', sha256: '7'.repeat(64), sizeBytes: 1, status: 'accepted', importerVersion: 'v1', limitsProfile: 'test', objectStored: true, report: { ...rep, analysis: { ...rep.analysis!, candidates: cands } } });
  importId = job.id;
  const groups = groupCandidates(cands);
  const idOf = (q: string) => groups.find((g) => g.type === 'scoring' && String(g.proposed['question']).startsWith(q))!.id;
  scored = [idOf('Alpha'), idOf('Beta'), idOf('Gamma')]; informationOnly = idOf('Delta'); unreviewed = idOf('Epsilon'); dose = groups.find((g) => g.type === 'dose_regimen')!.id;
  const review = async (subject: string, choice: Record<string, unknown>) => imports.addDecision(T1, { importId, ...validateDecision(job.report, { kind: 'candidate', subject, choice }), decidedBy: OWNER });
  for (const s of [...scored, dose]) await review(s, { outcome: 'rule', population: 'adult' });
  await review(informationOnly, { outcome: 'information' });
});
afterAll(async () => { await close(); await closeWithout(); });

const login = async (u: string) => ((await (await fetch(`${base}/v0/test/login`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-test-login-secret': SECRET }, body: JSON.stringify({ tenantId: T1, userId: u }) })).json()) as { accessToken: string }).accessToken;
const stepUp = async (token: string) => fetch(`${base}/v0/test/step-up`, { method: 'POST', headers: { authorization: `Bearer ${token}` } });
const api = async (token: string | null, method: string, path: string, body?: unknown, b = base) => {
  const r = await fetch(`${b}${path}`, { method, headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { 'content-type': 'application/json' } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}) });
  return { status: r.status, json: (await r.json()) as Record<string, any> };
};
let owner = ''; let author = ''; let reviewer = ''; let clinician = '';
let ruleId = '';
const start = (over: Record<string, unknown> = {}) => api(owner, 'POST', '/v0/rules', { name: 'Test score', population: 'adult', importId, candidateIds: scored, ...over });
const bands = [{ id: 'low', from: 0, to: 2, label: 'Low' }, { id: 'mid', from: 3, to: 4, label: 'Middle' }, { id: 'high', from: 5, to: 6, label: 'High' }];
const golden = () => [
  { id: 'lowest', label: 'Bottom', answers: { c1: 'o3', c2: 'o4', c3: 'o2' }, expectedTotal: 0, expectedBand: 'low' },
  { id: 'middle', label: 'Middle', answers: { c1: 'o2', c2: 'o3', c3: 'o1' }, expectedTotal: 3, expectedBand: 'mid' },
  { id: 'highest', label: 'Top', answers: { c1: 'o1', c2: 'o1', c3: 'o1' }, expectedTotal: 6, expectedBand: 'high' },
];
const complete = async (extra: Record<string, unknown> = {}) => { const d = (await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['latest'].definition; d.components[0].label = 'Alpha response'; return api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: { ...d, bands }, golden: golden(), note: 'bands and cases', ...extra }); };

describe('who may use the rule routes', () => {
  beforeAll(async () => { owner = await login(OWNER); author = await login(AUTHOR); reviewer = await login(REVIEWER); clinician = await login(CLINICIAN); });
  it('needs a signed-in person with a role that may read rules, and answers 404 when rules are not enabled', async () => {
    expect((await api(null, 'GET', '/v0/rules')).status).toBe(401);
    expect((await api(clinician, 'GET', '/v0/rules')).status).toBe(403);
    for (const t of [author, reviewer, owner]) expect((await api(t, 'GET', '/v0/rules')).json['rules']).toBeInstanceOf(Array);
    expect((await api(owner, 'GET', '/v0/rules', undefined, withoutBase)).status).toBe(404);
  });
  it('rejects a bad rule id and the wrong method', async () => {
    expect((await api(owner, 'GET', '/v0/rules/not-an-id')).status).toBe(400);
    expect((await api(owner, 'GET', '/v0/rules/00000000-0000-4000-8000-000000000000')).status).toBe(404);
    expect((await api(owner, 'DELETE', '/v0/rules')).status).toBe(405);
    expect((await api(owner, 'GET', '/v0/rules/00000000-0000-4000-8000-000000000000/review')).status).toBe(405);
  });
});

describe('starting a rule', () => {
  it('is the clinical owner\'s, and not an author\'s or a reviewer\'s', async () => {
    for (const t of [author, reviewer, clinician]) expect((await api(t, 'POST', '/v0/rules', { name: 'x', population: 'adult', importId, candidateIds: scored })).status).toBe(403);
    expect((await api(author, 'POST', '/v0/rules', { name: 'x', population: 'adult', importId, candidateIds: scored })).json['reasons'].join(' ')).toMatch(/Only the clinical owner/);
  });
  it('makes a draft from candidates the owner reviewed as needing a rule: their own questions and options, points read where they could be', async () => {
    const r = await start();
    expect(r.status).toBe(201);
    ruleId = r.json['rule'].id;
    const d = r.json['latest'].definition;
    expect(d.components.map((c: any) => c.label)).toEqual(['Alpha response', 'Beta response', 'Gamma present?']);
    expect(d.components[0].options).toEqual([{ id: 'o1', label: '2 Lots', points: 2 }, { id: 'o2', label: '1 Some', points: 1 }, { id: 'o3', label: '0 None', points: 0 }]);
    expect(d.components[2].options.map((o: any) => o.points)).toEqual([1, 0]);
    expect(d.source).toEqual({ importId, candidateIds: scored });
    expect(r.json['status'].state).toBe('draft');
    expect(r.json['status'].problems.join(' ')).toMatch(/At least 3 golden cases/);
    expect(r.json['rule']).toMatchObject({ createdBy: OWNER, latestVersion: 1, approvedVersion: null });
  });
  it('refuses anything that is not a reviewed, scored question, and says why', async () => {
    const say = async (over: Record<string, unknown>, status: number, text: RegExp) => { const r = await start(over); expect(r.status, JSON.stringify(over)).toBe(status); expect(r.json['message']).toMatch(text); };
    await say({ candidateIds: [unreviewed] }, 400, /reviewed as needing a rule/);
    await say({ candidateIds: [informationOnly] }, 400, /reviewed as needing a rule/);
    await say({ candidateIds: [dose] }, 400, /scored question/);
    await say({ candidateIds: ['f'.repeat(16)] }, 400, /not in that import/);
    await say({ candidateIds: [] }, 400, /1 to 12 candidates/);
    await say({ candidateIds: 'abc' }, 400, /1 to 12 candidates/);
    await say({ population: 'elderly' }, 400, /"population" must be one of/);
    await say({ name: '' }, 400, /"name"/);
    await say({ importId: 'nope' }, 400, /"importId"/);
    await say({ importId: '00000000-0000-4000-8000-000000000000' }, 404, /no such import/);
  });
});

describe('saving versions', () => {
  it('lets the owner add bands and golden cases, and the rule is then ready', async () => {
    const r = await complete();
    expect(r.status).toBe(201);
    expect(r.json['rule']).toMatchObject({ latestVersion: 2, state: 'ready' });
    expect(r.json['status'].problems).toEqual([]);
    expect(r.json['latest'].results.every((x: any) => x.pass)).toBe(true);
    expect(r.json['versions'].map((v: any) => v.version)).toEqual([1, 2]);
  });
  it('shows a draft again, naming the failing case, when the owner\'s expectation and the points disagree', async () => {
    const d = (await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['latest'].definition;
    const wrong = golden(); wrong[1]!.expectedTotal = 4;
    const r = await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: { ...d, bands }, golden: wrong });
    expect(r.json['rule'].state).toBe('draft');
    expect(r.json['status'].problems.join(' ')).toMatch(/golden case "Middle" fails: the total is 3, not 4/);
    await complete(); // back to a good version
    expect((await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['rule'].state).toBe('ready');
  });
  it('lets points, bands, population and golden cases change, but never the questions or options, which come from the document', async () => {
    const d = (await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['latest'].definition;
    const reworded = JSON.parse(JSON.stringify(d)); reworded.components[0].options[0].label = 'Something else';
    const a = await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: reworded, golden: [] });
    expect(a.status).toBe(400); expect(a.json['message']).toMatch(/come from the document/);
    const renamed = JSON.parse(JSON.stringify(d)); renamed.components[0].label = 'A clearer name';
    expect((await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: { ...renamed, bands }, golden: golden() })).status).toBe(201); // a question may be renamed
    const removed = JSON.parse(JSON.stringify(d)); removed.components.pop();
    expect((await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: removed, golden: [] })).status).toBe(400);
    const moved = JSON.parse(JSON.stringify(d)); moved.source = { importId: 'other', candidateIds: [] };
    expect((await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: moved, golden: [] })).status).toBe(400);
    const pop = JSON.parse(JSON.stringify(d)); pop.population = 'child';
    expect((await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: pop, golden: [] })).status).toBe(201);
    const back = JSON.parse(JSON.stringify(pop)); back.population = 'adult'; // put it back, so later checks are about the adult rule
    expect((await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: { ...back, bands }, golden: golden() })).status).toBe(201);
  });
  it('is the owner\'s alone, and refuses malformed input', async () => {
    const d = (await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['latest'].definition;
    for (const t of [author, reviewer]) expect((await api(t, 'POST', `/v0/rules/${ruleId}/versions`, { definition: d, golden: [] })).status).toBe(403);
    expect((await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: 'x', golden: [] })).status).toBe(400);
    expect((await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: d, golden: [{ id: 'g', label: 'x', answers: { zzz: 'o1' }, expectedTotal: 0, expectedBand: null }] })).status).toBe(400);
    expect((await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: d, golden: [], note: 5 })).status).toBe(400);
    expect((await api(owner, 'POST', '/v0/rules/00000000-0000-4000-8000-000000000000/versions', { definition: d, golden: [] })).status).toBe(404);
  });
});

describe('the calculator before any approval', () => {
  it('refuses a rule nobody has approved', async () => {
    const r = await api(owner, 'POST', `/v0/rules/${ruleId}/evaluate`, { answers: { c1: 'o1', c2: 'o1', c3: 'o1' } });
    expect(r.status).toBe(409);
    expect(r.json['error']).toBe('not_approved');
  });
});

describe('the second reviewer', () => {
  it('needs a fresh step-up, and is refused before it', async () => {
    const r = await api(reviewer, 'POST', `/v0/rules/${ruleId}/review`, { version: 3, decision: 'approve' });
    expect(r.status).toBe(403);
    expect(r.json['reasons'].join(' ')).toMatch(/strong authentication/);
    expect((await stepUp(reviewer)).status).toBe(200);
  });
  it('is never the owner, an author or a clinician', async () => {
    await stepUp(owner); await stepUp(author); await stepUp(clinician);
    for (const [who, t] of [['owner', owner], ['author', author], ['clinician', clinician]] as const) {
      const r = await api(t, 'POST', `/v0/rules/${ruleId}/review`, { version: 3, decision: 'approve' });
      expect(r.status, who).toBe(403);
    }
    expect((await api(owner, 'POST', `/v0/rules/${ruleId}/review`, { version: 3, decision: 'approve' })).json['reasons'].join(' ')).toMatch(/Only a second reviewer/);
  });
  it('refuses an unknown version, a version that is not the newest, a missing note on a request for changes, and a bad decision', async () => {
    const say = async (body: Record<string, unknown>, status: number, text: RegExp) => { const r = await api(reviewer, 'POST', `/v0/rules/${ruleId}/review`, body); expect(r.status, JSON.stringify(body)).toBe(status); expect(r.json['message']).toMatch(text); };
    await say({ version: 99, decision: 'approve' }, 404, /no such version/);
    await say({ version: 1, decision: 'approve' }, 409, /Only the newest version can be reviewed/);
    await say({ version: 'x', decision: 'approve' }, 400, /whole number/);
    await say({ version: 3, decision: 'maybe' }, 400, /"decision" must be/);
    await say({ version: 3, decision: 'changes_requested' }, 400, /Say what needs to change/);
  });
  it('cannot review a version that is not ready', async () => {
    const d = (await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['latest'].definition;
    const draft = await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: d, golden: [], note: 'cases removed' });
    expect(draft.json['rule'].state).toBe('draft');
    const r = await api(reviewer, 'POST', `/v0/rules/${ruleId}/review`, { version: draft.json['rule'].latestVersion, decision: 'approve' });
    expect(r.status).toBe(409);
    expect(r.json['message']).toMatch(/not ready for review/);
    await complete();
  });
  it('can ask for changes, which the owner sees, and can then approve a corrected version', async () => {
    const latest = (await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['rule'].latestVersion;
    const c = await api(reviewer, 'POST', `/v0/rules/${ruleId}/review`, { version: latest, decision: 'changes_requested', note: 'Band names are unclear' });
    expect(c.status).toBe(201);
    expect(c.json['rule'].state).toBe('changes_requested');
    expect(c.json['status'].review).toMatchObject({ decision: 'changes_requested', note: 'Band names are unclear', reviewedBy: REVIEWER });
    const d = (await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['latest'].definition;
    const fixed = await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: { ...d, bands: bands.map((b) => ({ ...b, label: `${b.label} total` })) }, golden: golden(), note: 'clearer band names' });
    expect(fixed.json['rule'].state).toBe('ready');
    const ok = await api(reviewer, 'POST', `/v0/rules/${ruleId}/review`, { version: fixed.json['rule'].latestVersion, decision: 'approve', note: 'cases checked against the document' });
    expect(ok.status).toBe(201);
    expect(ok.json['rule']).toMatchObject({ state: 'approved', approvedVersion: fixed.json['rule'].latestVersion });
  });
});

describe('the calculator once approved', () => {
  it('works out the total and the band of the approved version, and says it is not a clinical decision', async () => {
    const r = await api(author, 'POST', `/v0/rules/${ruleId}/evaluate`, { answers: { c1: 'o2', c2: 'o2', c3: 'o1' } });
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ total: 4, band: { id: 'mid', label: 'Middle total' }, population: 'adult' });
    expect(r.json['note']).toMatch(/not a clinical decision/);
    expect(r.json['hash']).toMatch(/^[0-9a-f]{64}$/);
  });
  it('refuses incomplete or invalid answers, a clinician, and an unknown rule', async () => {
    expect((await api(author, 'POST', `/v0/rules/${ruleId}/evaluate`, { answers: { c1: 'o1' } })).status).toBe(400);
    expect((await api(author, 'POST', `/v0/rules/${ruleId}/evaluate`, { answers: { c1: 'zzz', c2: 'o1', c3: 'o1' } })).status).toBe(400);
    expect((await api(author, 'POST', `/v0/rules/${ruleId}/evaluate`, {})).status).toBe(400);
    expect((await api(clinician, 'POST', `/v0/rules/${ruleId}/evaluate`, { answers: {} })).status).toBe(403);
    expect((await api(author, 'POST', '/v0/rules/00000000-0000-4000-8000-000000000000/evaluate', { answers: {} })).status).toBe(404);
  });
  it('keeps using the approved version while a newer one waits for review', async () => {
    const before = (await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['rule'];
    const d = (await api(owner, 'GET', `/v0/rules/${ruleId}`)).json['latest'].definition;
    const edited = JSON.parse(JSON.stringify(d)); edited.components[0].options[0].points = 3; // would change the answer
    const v = await api(owner, 'POST', `/v0/rules/${ruleId}/versions`, { definition: { ...edited, bands }, golden: golden(), note: 'try a change' });
    expect(v.json['rule'].state).toBe('draft'); // the golden cases now fail
    expect(v.json['rule'].approvedVersion).toBe(before.approvedVersion);
    const r = await api(author, 'POST', `/v0/rules/${ruleId}/evaluate`, { answers: { c1: 'o1', c2: 'o1', c3: 'o1' } });
    expect(r.json).toMatchObject({ total: 6, version: before.approvedVersion }); // still the approved points, not the draft's
  });
  it('lists the rule with its state and the version in use', async () => {
    const list = (await api(author, 'GET', '/v0/rules')).json['rules'];
    expect(list.find((x: any) => x.id === ruleId)).toMatchObject({ name: 'Test score', state: 'draft', approvedVersion: expect.any(Number) });
  });
});

describe('the audit trail', () => {
  it('records who did what to which rule, with ids and no content', () => {
    const events = audit.log.events().filter((e) => e.resourceType === 'rule');
    const actions = new Set(events.map((e) => e.action));
    for (const a of ['rule.created', 'rule.version_saved', 'rule.reviewed', 'rule.evaluated']) expect(actions.has(a), a).toBe(true);
    const text = JSON.stringify(events);
    for (const leaked of ['Alpha response', 'Band names', '2 Lots', 'cases checked']) expect(text).not.toContain(leaked);
    expect(events.find((e) => e.action === 'rule.reviewed')!.actorId).toBe(REVIEWER);
  });
});
