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
import { UI_TENANT, UI_USERS } from '../src/ui/users.js';
import { a11yProblems } from './fixtures/a11y.js';
import { scenario } from './fixtures/import-scenario.js';

const SECRET = 'U'.repeat(32);
const AUTHOR = UI_USERS[0]!.userId; const OWNER = UI_USERS[1]!.userId; const REVIEWER = UI_USERS[2]!.userId;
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
directory.add(UI_TENANT, AUTHOR, ['author']); directory.add(UI_TENANT, OWNER, ['clinical_owner']); directory.add(UI_TENANT, REVIEWER, ['second_reviewer']);
const imports = new InMemoryImportStore(); const rules = new InMemoryRuleStore();
let base = ''; let close: () => Promise<void>; let importId = ''; let blockImportId = '';

const pv = (n: number) => ({ file: 'x', fileSha256: 'h', paragraph: n, run: 0 });
const drop = (label: string, options: string[], n: number): CanonicalElement => ({ type: 'dropdown', label, options, defaultIndex: null, placeholderStripped: true, kind: 'form_field', prov: pv(n) });

beforeAll(async () => {
  const config = loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET });
  const services: ApiServices = { sessions: new SessionService(new InMemorySessionStore()), directory, audit: new FakeAudit(), testLoginSecret: SECRET, imports: { store: imports, objects: new InMemoryObjectStore() }, rules };
  const s = createApp(config, new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`; close = () => new Promise<void>((r) => s.close(() => r()));
  // Invented wording: three scored questions the owner reviewed as needing a rule.
  const cands = findCandidates([{ path: 'Wound/Score.docx', elements: [drop('Alpha response', ['2 Lots', '1 Some', '0 None'], 0), drop('Beta response', ['3 Always', '2 Often', '1 Rarely', '0 Never'], 1), drop('Gamma present?', ['Yes. Score 1', 'No. Score 0'], 2)] }]);
  const rep = scenario('6'.repeat(64));
  const job = await imports.create(UI_TENANT, { uploadedBy: AUTHOR, uploadName: 'Scores to build', sha256: '6'.repeat(64), sizeBytes: 1, status: 'accepted', importerVersion: 'v1', limitsProfile: 'test', objectStored: true, report: { ...rep, analysis: { ...rep.analysis!, candidates: cands } } });
  importId = job.id;
  for (const g of groupCandidates(cands).filter((x) => x.type === 'scoring')) await imports.addDecision(UI_TENANT, { importId, ...validateDecision(job.report, { kind: 'candidate', subject: g.id, choice: { outcome: 'rule', population: 'adult' } }), decidedBy: OWNER });
});
afterAll(async () => { await close(); });

// The shape found in the real documents: every question has the same label, and each list starts with a prompt that is not an answer.
const makeBlockImport = async () => {
  const cands = findCandidates([{ path: 'Wound/Blocks.docx', elements: [drop('Block:', ['PROMPTA', '4 Open freely', '3 Open to speech', '2 Open to pain', '1 None'], 0), drop('Block:', ['PROMPTB', '6 Does it', '5 Tries it', '4 Pulls away', '3 Bends', '2 Stretches', '1 None'], 1), drop('Block:', ['PROMPTC', '5 Right', '4 Mixed up', '3 Odd words', '2 Sounds', '1 None'], 2)] }]);
  const rep = scenario('5'.repeat(64));
  const job = await imports.create(UI_TENANT, { uploadedBy: AUTHOR, uploadName: 'Same labels', sha256: '5'.repeat(64), sizeBytes: 1, status: 'accepted', importerVersion: 'v1', limitsProfile: 'test', objectStored: true, report: { ...rep, analysis: { ...rep.analysis!, candidates: cands } } });
  for (const g of groupCandidates(cands).filter((x) => x.type === 'scoring')) await imports.addDecision(UI_TENANT, { importId: job.id, ...validateDecision(job.report, { kind: 'candidate', subject: g.id, choice: { outcome: 'rule', population: 'adult' } }), decidedBy: OWNER });
  return { id: job.id, ids: groupCandidates(cands).filter((x) => x.type === 'scoring').map((g) => g.id) };
};

type Jar = Record<string, string>;
const grab = (res: Response, jar: Jar) => { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv!.indexOf('='); const v = kv!.slice(i + 1); if (v === '') delete jar[kv!.slice(0, i)]; else jar[kv!.slice(0, i)] = v; } };
const ck = (jar: Jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
const signIn = async (who: string): Promise<Jar> => { const jar: Jar = {}; const r = await fetch(`${base}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: new URLSearchParams({ who, secret: SECRET }) }); grab(r, jar); return jar; };
const get = async (path: string, jar: Jar) => { const r = await fetch(`${base}${path}`, { redirect: 'manual', headers: { cookie: ck(jar) } }); grab(r, jar); return { status: r.status, text: await r.text(), headers: r.headers }; };
const csrf = async (jar: Jar) => /name="_csrf" value="([0-9a-f]+)"/.exec((await get('/ui/rules', jar)).text)![1]!;
const post = async (path: string, fields: Record<string, string | string[]>, jar: Jar, o: { token?: string | null; headers?: Record<string, string> } = {}) => {
  const body = new URLSearchParams(); const token = o.token === undefined ? await csrf(jar) : o.token;
  if (token !== null) body.append('_csrf', token);
  for (const [k, v] of Object.entries(fields)) for (const x of Array.isArray(v) ? v : [v]) body.append(k, x);
  const r = await fetch(`${base}${path}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: ck(jar), origin: base, ...o.headers }, body });
  grab(r, jar); return { status: r.status, text: await r.text(), headers: r.headers };
};
const ruleForms = (html: string) => (html.match(/action="\/ui\/rules\//g) ?? []).length;

let owner: Jar; let author: Jar; let reviewer: Jar; let ruleId = '';
const start = (over: Record<string, string | string[]> = {}, jar = owner) => post('/ui/rules/new', { import: importId, name: 'Test score', population: 'adult', candidate: candidateIds, ...over }, jar);
let candidateIds: string[] = [];
const ruleUrl = () => `/ui/rules/${ruleId}`;
const rec = async () => (await rules.get(UI_TENANT, ruleId))!;
const pointsOf: Record<string, string> = { p_0_0: '2', p_0_1: '1', p_0_2: '0', p_1_0: '3', p_1_1: '2', p_1_2: '1', p_1_3: '0', p_2_0: '1', p_2_1: '0' };
const bandFields = (n = 3) => ({ b1_label: 'Low', b1_from: '0', b1_to: '2', b2_label: 'Middle', b2_from: '3', b2_to: '4', b3_label: 'High', b3_from: '5', b3_to: '6' } as Record<string, string>);
const caseFields = (label: string, a: [string, string, string], total: string, band: string) => ({ label, a_0: a[0], a_1: a[1], a_2: a[2], expectedTotal: total, expectedBand: band });

describe('the rules list', () => {
  beforeAll(async () => {
    owner = await signIn('clinical_owner'); author = await signIn('author'); reviewer = await signIn('second_reviewer');
    const job = (await imports.get(UI_TENANT, importId))!;
    candidateIds = groupCandidates(job.report.analysis!.candidates).filter((g) => g.type === 'scoring').map((g) => g.id);
  });
  it('needs a sign-in, and shows a Rules link to those who may read rules', async () => {
    const anon = await get('/ui/rules', {});
    expect(anon.status).toBe(303); expect(anon.headers.get('location')).toBe('/ui/signin');
    for (const jar of [owner, author, reviewer]) expect((await get('/ui/imports', jar)).text).toContain('href="/ui/rules">Rules</a>');
  });
  it('is empty at first, offers the owner a way to start a rule and tells others they can only read', async () => {
    const o = (await get('/ui/rules', owner)).text;
    expect(o).toContain('There are no rules yet.'); expect(o).toContain('href="/ui/rules/new">Start a rule</a>');
    expect(a11yProblems(o)).toEqual([]);
    const a = (await get('/ui/rules', author)).text;
    expect(a).not.toContain('Start a rule</a>'); expect(a).toContain('Only the clinical owner starts or changes a rule.');
  });
});

describe('starting a rule', () => {
  it('is the owner\'s: an author is refused the page and the form', async () => {
    expect((await get('/ui/rules/new', author)).status).toBe(403);
    expect((await start({}, author)).status).toBe(403);
  });
  it('offers the imports that have scored questions reviewed as needing a rule, then those questions with their options', async () => {
    const list = (await get('/ui/rules/new', owner)).text;
    expect(list).toContain('Scores to build'); expect(list).toContain('3 scored questions reviewed as needing a rule');
    const page = (await get(`/ui/rules/new?import=${importId}`, owner)).text;
    expect((page.match(/name="candidate"/g) ?? []).length).toBe(3);
    expect(page).toContain('Alpha response'); expect(page).toContain('2 Lots'); expect(page).toContain('0 Never');
    expect(page).toMatch(/<option value="adult" selected>/); // the owner already said adult for all three
    expect(a11yProblems(page)).toEqual([]);
    expect((await get('/ui/rules/new?import=nonsense', owner)).text).toContain('Choose the import to start from.');
  });
  it('says plainly what is missing, and keeps what was typed', async () => {
    const say = async (over: Record<string, string | string[]>, status: number, text: string) => { const r = await start(over); expect(r.status, JSON.stringify(over)).toBe(status); expect(r.text).toContain(text); expect(r.text).toContain('Not started.'); return r; };
    await say({ name: '  ' }, 400, 'Give the rule a name.');
    await say({ population: '' }, 400, 'Choose a population.');
    const none = await say({ candidate: [], name: 'Keep this name' }, 400, 'Tick at least one question for the score.');
    expect(none.text).toContain('value="Keep this name"');
    await say({ population: 'elderly' }, 400, '&quot;population&quot; must be one of');
    await say({ import: '00000000-0000-4000-8000-000000000000' }, 404, 'no such import');
    await say({ candidate: ['f'.repeat(16)] }, 400, 'not in that import');
    expect((await rules.list(UI_TENANT, 10)).length).toBe(0);
  });
  it('refuses a form without the token or from another site', async () => {
    expect((await start({}, owner).then(() => post('/ui/rules/new', { import: importId, name: 'x', population: 'adult', candidate: candidateIds }, owner, { token: 'f'.repeat(40) }))).status).toBe(403);
    expect((await post('/ui/rules/new', { import: importId, name: 'x', population: 'adult', candidate: candidateIds }, owner, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await rules.list(UI_TENANT, 10)).length).toBe(1); // only the one the first call made
  });
  it('starts a draft from the ticked questions, with the points the document gave', async () => {
    const existing = (await rules.list(UI_TENANT, 10))[0]!;
    ruleId = existing.id;
    const r = await get(ruleUrl(), owner);
    expect(r.status).toBe(200);
    for (const t of ['Test score', 'Draft: not ready for review', 'What is left before this can be reviewed', 'At least 3 golden cases', 'Alpha response', 'Gamma present?', 'The lowest possible total is <strong>0</strong> and the highest is <strong>6</strong>']) expect(r.text, t).toContain(t);
    for (const [name, v] of Object.entries(pointsOf)) expect(r.text, name).toMatch(new RegExp(`name="${name}"[^>]*value="${v}"`));
    expect(a11yProblems(r.text)).toEqual([]);
  });
  it('redirects a fresh start to the new rule with a plain message', async () => {
    const r = await start({ name: 'Second rule' });
    expect(r.status).toBe(303);
    const loc = r.headers.get('location')!;
    expect(loc).toMatch(/^\/ui\/rules\/[0-9a-f-]{36}\?created=1$/);
    const page = await get(loc, owner);
    expect(page.text).toContain('Started.'); expect(page.text).toContain('The rule is a draft.');
  });
});

describe('points and bands', () => {
  it('saves the points, bands and population as a new version, and shows the totals the bands must cover', async () => {
    const r = await post(`${ruleUrl()}/save`, { ...pointsOf, ...bandFields(), population: 'child', note: 'bands added' }, owner);
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe(`${ruleUrl()}?saved=2#score`);
    const page = (await get(r.headers.get('location')!.split('#')[0]!, owner)).text;
    expect(page).toContain('Saved as version 2.');
    expect(page).toMatch(/name="b2_label"[^>]*value="Middle"/); expect(page).toMatch(/name="b3_to"[^>]*value="6"/);
    expect(page).toMatch(/<option value="child" selected>/);
    expect((await rec()).versions[1]!.note).toBe('bands added');
    expect((await rec()).versions[1]!.definition.population).toBe('child');
  });
  it('names a gap in the bands, and a missing point, as things still to do', async () => {
    await post(`${ruleUrl()}/save`, { ...pointsOf, ...bandFields(), b2_from: '4', population: 'adult' }, owner);
    let page = (await get(ruleUrl(), owner)).text;
    expect(page).toContain('No band covers the totals from 3 to 3');
    expect(page).toContain('Draft: not ready for review');
    await post(`${ruleUrl()}/save`, { ...pointsOf, p_1_3: '', ...bandFields(), population: 'adult' }, owner);
    page = (await get(ruleUrl(), owner)).text;
    expect(page).toContain('has no points yet: give it points, or tick &quot;Not an answer&quot; if it is only a prompt.');
    expect(page).not.toContain('No band covers'); // the bands cannot be checked until every answer has points
  });
  it('says plainly what is wrong, and keeps what was typed', async () => {
    const say = async (over: Record<string, string>, text: string) => { const r = await post(`${ruleUrl()}/save`, { ...pointsOf, ...bandFields(), population: 'adult', ...over }, owner); expect(r.status, JSON.stringify(over)).toBe(400); expect(r.text).toContain(text); expect(r.text).toContain('Not saved.'); return r; };
    const typed = await say({ p_0_0: 'lots' }, 'must be a whole number, or left empty');
    expect(typed.text).toMatch(/name="p_0_0"[^>]*value="lots"/);
    await say({ p_0_0: '99999' }, 'must be a whole number');
    await say({ b2_label: '' }, 'Band row 2 is only partly filled in');
    await say({ b3_from: '' }, 'Band row 3 is only partly filled in');
    await say({ b1_from: 'x' }, 'The &quot;from&quot; of band 1 must be a whole number');
    await say({ b1_from: '5', b1_to: '2' }, 'starts above where it ends');
    await say({ population: 'elderly' }, '&quot;population&quot; must be one of');
  });
  it('is the owner\'s alone, and needs the token', async () => {
    const before = (await rec()).versions.length;
    for (const jar of [author, reviewer]) expect((await post(`${ruleUrl()}/save`, { ...pointsOf, ...bandFields(), population: 'adult' }, jar)).status).toBe(403);
    expect((await post(`${ruleUrl()}/save`, { ...pointsOf, population: 'adult' }, owner, { token: null })).status).toBe(403);
    expect((await post(`${ruleUrl()}/save`, { ...pointsOf, population: 'adult' }, owner, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect((await rec()).versions.length).toBe(before);
  });
  it('never changes the questions or options, even if the form is forged to try', async () => {
    const before = (await rec()).versions.length;
    const r = await post(`${ruleUrl()}/save`, { ...pointsOf, p_0_9: '4', p_9_0: '4', label: 'Other', population: 'adult', ...bandFields() }, owner);
    expect(r.status).toBe(303); // extra fields are ignored: the structure comes from the stored version
    const latest = (await rec()).versions.at(-1)!;
    expect(latest.definition.components.map((c) => c.options.length)).toEqual([3, 4, 2]);
    expect((await rec()).versions.length).toBe(before + 1);
  });
});

describe('golden cases', () => {
  it('can be added one at a time, and the rule becomes ready when they pass and cover the edges', async () => {
    // make sure the points and bands are right first
    await post(`${ruleUrl()}/save`, { ...pointsOf, ...bandFields(), population: 'adult' }, owner);
    for (const [label, a, total, band] of [['Bottom', ['o3', 'o4', 'o2'], '0', 'b1'], ['Middle', ['o2', 'o3', 'o1'], '3', 'b2']] as const) {
      const r = await post(`${ruleUrl()}/golden`, caseFields(label, [...a] as [string, string, string], total, band), owner);
      expect(r.status).toBe(303); expect(r.headers.get('location')).toMatch(/\?saved=\d+#golden$/);
    }
    let page = (await get(ruleUrl(), owner)).text;
    expect(page).toContain('Draft: not ready for review'); expect(page).toContain('At least 3 golden cases are needed; there are 2');
    expect(page).toContain('No golden case expects the highest possible total, 6');
    await post(`${ruleUrl()}/golden`, caseFields('Top', ['o1', 'o1', 'o1'], '6', 'b3'), owner);
    page = (await get(ruleUrl(), owner)).text;
    expect(page).toContain('Ready for a second reviewer'); expect(page).toContain('Nothing is left');
    expect((page.match(/Passes/g) ?? []).length).toBe(3);
    expect(page).toContain('Alpha response: 0 None'); expect(page).toContain('Beta response: 3 Always');
    expect(a11yProblems(page)).toEqual([]);
  });
  it('shows a failing case with the reason, and the rule goes back to draft', async () => {
    await post(`${ruleUrl()}/golden`, caseFields('Wrong on purpose', ['o2', 'o3', 'o1'], '4', 'b2'), owner);
    const page = (await get(ruleUrl(), owner)).text;
    expect(page).toContain('Fails'); expect(page).toContain('the total is 3, not 4');
    expect(page).toContain('Draft: not ready for review'); expect(page).toContain('The golden case &quot;Wrong on purpose&quot; fails');
  });
  it('removes a case as a new version, and refuses one that is not there', async () => {
    const r = await rec(); const cid = r.versions.at(-1)!.golden.find((g) => g.label === 'Wrong on purpose')!.id;
    const before = r.versions.length;
    const out = await post(`${ruleUrl()}/remove`, { case: cid }, owner);
    expect(out.status).toBe(303);
    expect((await rec()).versions.length).toBe(before + 1);
    expect((await rec()).versions.at(-1)!.golden.some((g) => g.id === cid)).toBe(false);
    expect((await get(ruleUrl(), owner)).text).toContain('Ready for a second reviewer');
    const bad = await post(`${ruleUrl()}/remove`, { case: 'nope' }, owner);
    expect(bad.status).toBe(400); expect(bad.text).toContain('That case is not in this rule.');
  });
  it('says plainly what is missing from a case, and keeps what was typed', async () => {
    const say = async (fields: Record<string, string>, text: string) => { const r = await post(`${ruleUrl()}/golden`, fields, owner); expect(r.status, JSON.stringify(fields)).toBe(400); expect(r.text).toContain(text); expect(r.text).toContain('Not saved.'); return r; };
    const noName = await say(caseFields('', ['o1', 'o1', 'o1'], '6', 'b3'), 'Give the case a short name.');
    expect(noName.text).toContain('Choose...');
    const kept = await say(caseFields('Half done', ['o1', '', 'o1'], '6', 'b3'), 'Choose an answer for &quot;Beta response&quot;.');
    expect(kept.text).toMatch(/name="label"|id="glabel"[^>]*value="Half done"/);
    await say(caseFields('No total', ['o1', 'o1', 'o1'], '', 'b3'), 'The total you expect must be a whole number.');
    await say(caseFields('Odd total', ['o1', 'o1', 'o1'], '6.5', 'b3'), 'The total you expect must be a whole number.');
    await say(caseFields('Forged band', ['o1', 'o1', 'o1'], '6', 'zzz'), 'expects a band that does not exist');
    await say(caseFields('Forged answer', ['o1', 'o1', 'zzz'], '6', 'b3'), 'not an option of');
  });
});

describe('what everyone else sees', () => {
  it('lets an author and a second reviewer read the whole rule but not change it, accessibly', async () => {
    for (const [who, jar] of [['author', author], ['reviewer', reviewer]] as const) {
      const page = (await get(ruleUrl(), jar)).text;
      expect(ruleForms(page), who).toBe(0);
      expect(page).toContain('Only the clinical owner changes a rule.'); expect(page).toContain('Alpha response'); expect(page).toContain('Passes');
      expect(page).not.toContain('type="number"');
      expect(a11yProblems(page), who).toEqual([]);
    }
  });
  it('shows reviews, a request for changes and an approval, as they stand', async () => {
    const latest = (await rec()).versions.at(-1)!.version;
    await rules.addReview(UI_TENANT, { ruleId, version: latest, decision: 'changes_requested', note: 'Name the bands more clearly', reviewedBy: REVIEWER });
    let page = (await get(ruleUrl(), owner)).text;
    expect(page).toContain('Changes requested'); expect(page).toContain('A reviewer asked for changes'); expect(page).toContain('Name the bands more clearly');
    await rules.addReview(UI_TENANT, { ruleId, version: latest, decision: 'approve', note: 'Cases checked', reviewedBy: REVIEWER });
    page = (await get(ruleUrl(), owner)).text;
    expect(page).toContain('Approved'); expect(page).toContain(`Version ${latest} is the approved version in use.`); expect(page).toContain('Cases checked');
    const list = (await get('/ui/rules', owner)).text;
    expect(list).toContain('Test score'); expect(list).toContain(`Version ${latest}`);
    expect(a11yProblems(list)).toEqual([]);
    expect(a11yProblems(page)).toEqual([]);
  });
  it('says plainly that reviewing and the calculator are not on this screen yet', async () => {
    expect((await get(ruleUrl(), owner)).text).toContain('Reviewing a rule and the test calculator are not on this screen yet.');
  });
  it('is not found for an unknown or malformed rule, and refuses the wrong method', async () => {
    expect((await get('/ui/rules/00000000-0000-4000-8000-000000000000', owner)).status).toBe(404);
    expect((await get('/ui/rules/not-an-id', owner)).status).toBe(404);
    expect((await get(`${ruleUrl()}/save`, owner)).status).toBe(405);
  });
});

describe('a prompt in a list is not an answer, and questions with the same label can be told apart', () => {
  let blockRule = ''; let blockIds: string[] = [];
  const url = () => `/ui/rules/${blockRule}`;
  it('starts from three questions that all have the same label, and the page tells them apart and passes the accessibility checks', async () => {
    const b = await makeBlockImport(); blockImportId = b.id; blockIds = b.ids;
    const r = await post('/ui/rules/new', { import: blockImportId, name: 'Same labels score', population: 'adult', candidate: blockIds }, owner);
    expect(r.status).toBe(303);
    blockRule = r.headers.get('location')!.split('?')[0]!.split('/').pop()!;
    const page = (await get(url(), owner)).text;
    expect((page.match(/\(question \d\)/g) ?? []).length).toBe(3);
    expect(page).toContain('Name of question 1'); expect(page).toContain('Name of question 3');
    expect((page.match(/has no points yet: give it points, or tick/g) ?? []).length).toBe(3); // each list's prompt
    expect(page).toMatch(/id="x-0-0"/);
    expect(a11yProblems(page)).toEqual([]);
    expect(a11yProblems((await get(url(), author)).text)).toEqual([]);
  });
  it('lets the owner tick "Not an answer" and rename the questions, and the prompts stop being a problem', async () => {
    const pts = (c: number, vals: string[]) => Object.fromEntries(vals.map((v, j) => [`p_${c}_${j + 1}`, v]));
    const form = { ...pts(0, ['4', '3', '2', '1']), ...pts(1, ['6', '5', '4', '3', '2', '1']), ...pts(2, ['5', '4', '3', '2', '1']), x_0_0: 'on', x_1_0: 'on', x_2_0: 'on', p_0_0: '9', c_0_label: 'First question', c_1_label: 'Second question', c_2_label: 'Third question', population: 'adult' };
    const r = await post(`${url()}/save`, form, owner);
    expect(r.status).toBe(303);
    const rec2 = (await rules.get(UI_TENANT, blockRule))!; const d = rec2.versions.at(-1)!.definition;
    expect(d.components.map((c) => c.label)).toEqual(['First question', 'Second question', 'Third question']);
    expect(d.components[0]!.options[0]).toEqual({ id: 'o1', label: 'PROMPTA', points: null, excluded: true }); // the typed 9 is ignored: a prompt has no points
    const page = (await get(url(), owner)).text;
    expect(page).not.toContain('has no points yet'); expect(page).toContain('The lowest possible total is <strong>3</strong> and the highest is <strong>15</strong>'); // 1+1+1 and 4+6+5
    expect(page).toMatch(/id="x-1-0"[^>]*checked/);
    expect(page).toContain('First question');
    expect(a11yProblems(page)).toEqual([]);
  });
  it('never offers a prompt as an answer in a golden case, and refuses one that is forged', async () => {
    const page = (await get(url(), owner)).text;
    const select = page.slice(page.indexOf('id="ga0"'), page.indexOf('</select>', page.indexOf('id="ga0"')));
    expect(select).not.toContain('PROMPTA'); expect(select).toContain('4 Open freely'); expect(select).toContain('1 None');
    const r = await post(`${url()}/golden`, { label: 'Forged', a_0: 'o1', a_1: 'o2', a_2: 'o2', expectedTotal: '0', expectedBand: '' }, owner);
    expect(r.status).toBe(400); expect(r.text).toContain('not an option of');
  });
  it('shows a prompt as "not an answer" to someone who may only read', async () => {
    const page = (await get(url(), reviewer)).text;
    expect(page).toContain('Not an answer (a prompt in the list)'); expect(page).toContain('PROMPTA');
    expect(ruleForms(page)).toBe(0);
  });
  it('lets the owner name a question without changing its answers, but a forged option change is ignored', async () => {
    const before = (await rules.get(UI_TENANT, blockRule))!.versions.length;
    const r = await post(`${url()}/save`, { p_0_1: '4', p_0_2: '3', p_0_3: '2', p_0_4: '1', x_0_0: 'on', p_1_1: '6', p_1_2: '5', p_1_3: '4', p_1_4: '3', p_1_5: '2', p_1_6: '1', x_1_0: 'on', p_2_1: '5', p_2_2: '4', p_2_3: '3', p_2_4: '2', p_2_5: '1', x_2_0: 'on', c_0_label: 'Renamed again', population: 'adult', p_0_77: '5', opt_label: 'Other' }, owner);
    expect(r.status).toBe(303);
    const rec3 = (await rules.get(UI_TENANT, blockRule))!;
    expect(rec3.versions.length).toBe(before + 1);
    expect(rec3.versions.at(-1)!.definition.components[0]!.label).toBe('Renamed again');
    expect(rec3.versions.at(-1)!.definition.components[0]!.options.map((o) => o.label)).toEqual(['PROMPTA', '4 Open freely', '3 Open to speech', '2 Open to pain', '1 None']);
    const empty = await post(`${url()}/save`, { c_0_label: '  ', population: 'adult' }, owner);
    expect(empty.status).toBe(400); expect(empty.text).toContain('Give question 1 a name.');
  });
});
