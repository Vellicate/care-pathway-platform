import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { InMemoryAuditLog, verifyChain, type AuditEvent, type AuditEventInput } from '@care-pathway/audit';
import { loadConfig } from '@care-pathway/config';
import { findCandidates, type CanonicalElement } from '@care-pathway/zip-intake';
import { InMemoryImportStore, InMemoryObjectStore, type ImportJob } from '@care-pathway/imports';
import type { Role } from '@care-pathway/policy';
import { InMemorySessionStore, SessionService } from '@care-pathway/sessions';
import { createApp } from '../src/server.js';
import type { ApiServices, Directory, TenantAudit } from '../src/services.js';
import { UI_TENANT, UI_USERS } from '../src/ui/users.js';
import { a11yProblems } from './fixtures/a11y.js';
import { refusedReport, scenario } from './fixtures/import-scenario.js';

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
const audit = new FakeAudit(); const store = new InMemoryImportStore(); const objects = new InMemoryObjectStore();
const sessions = new SessionService(new InMemorySessionStore());
let base = ''; let close: () => Promise<void>; let bare = ''; let closeBare: () => Promise<void>;
let accepted: ImportJob; let refused: ImportJob; let hostile: ImportJob;

beforeAll(async () => {
  const config = loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET });
  const services: ApiServices = { sessions, directory, audit, testLoginSecret: SECRET, imports: { store, objects } };
  const s1 = createApp(config, new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => s1.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(s1.address() as AddressInfo).port}`; close = () => new Promise<void>((r) => s1.close(() => r()));
  const s2 = createApp(config, new InMemoryAuditLog(), async () => null, {}, { ...services, imports: undefined });
  await new Promise<void>((r) => s2.listen(0, '127.0.0.1', r)); bare = `http://127.0.0.1:${(s2.address() as AddressInfo).port}`; closeBare = () => new Promise<void>((r) => s2.close(() => r()));
  const mk = (sha: string, name: string, report = scenario(sha), status: 'accepted' | 'refused' = 'accepted') => store.create(UI_TENANT, { uploadedBy: AUTHOR, uploadName: name, sha256: sha, sizeBytes: 1, status, importerVersion: 'v1', limitsProfile: 'test', objectStored: status === 'accepted', report });
  accepted = await mk('a'.repeat(64), 'Trauma pathway');
  refused = await mk('b'.repeat(64), 'Bad upload', refusedReport('b'.repeat(64)), 'refused');
  const evil = '<script>alert(1)</script>"onmouseover="x';
  const rep = scenario('c'.repeat(64));
  hostile = await mk('c'.repeat(64), evil, { ...rep, refusals: [{ code: 'EMAIL_FILE', message: evil }] });
});
afterAll(async () => { await close(); await closeBare(); });

type Jar = Record<string, string>;
const grab = (res: Response, jar: Jar) => { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv!.indexOf('='); const v = kv!.slice(i + 1); if (v === '') delete jar[kv!.slice(0, i)]; else jar[kv!.slice(0, i)] = v; } };
const cookieHeader = (jar: Jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
const get = async (path: string, jar: Jar = {}, b = base) => { const r = await fetch(`${b}${path}`, { redirect: 'manual', headers: { cookie: cookieHeader(jar) } }); grab(r, jar); return { status: r.status, text: await r.text(), headers: r.headers }; };
const post = async (path: string, form: Record<string, string | string[]>, jar: Jar = {}, headers: Record<string, string> = {}, b = base) => {
  const body = new URLSearchParams(); for (const [k, v] of Object.entries(form)) for (const x of ([] as string[]).concat(v)) body.append(k, x);
  const r = await fetch(`${b}${path}`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookieHeader(jar), origin: b, ...headers }, body });
  grab(r, jar); return { status: r.status, text: await r.text(), headers: r.headers };
};
const signIn = async (who: 'author' | 'clinical_owner' | 'second_reviewer'): Promise<Jar> => { const jar: Jar = {}; const r = await post('/ui/signin', { who, secret: SECRET }, jar); expect(r.status).toBe(303); return jar; };
const csrfOf = (html: string) => /name="_csrf" value="([0-9a-f]+)"/.exec(html)![1]!;
const detail = async (jar: Jar, id = accepted.id) => get(`/ui/imports/${id}`, jar);
const forms = (html: string) => (html.match(/action="\/ui\/imports\/[^"]+\/decide"/g) ?? []).length;
const decide = async (jar: Jar, form: Record<string, string | string[]>, id = accepted.id) => { const page = await detail(jar, id); return post(`/ui/imports/${id}/decide`, { _csrf: csrfOf(page.text), ...form }, jar); };
const A = scenario('x').analysis!;
const subj = (o: 'toConfirm' | 'ambiguous' | 'unresolved') => `${A.links[o][0]!.from}|${A.links[o][0]!.target}`;

describe('the screens exist only in a test environment that stores imports', () => {
  it('answer 404 when storing is not enabled', async () => {
    expect((await get('/ui/signin', {}, bare)).status).toBe(404);
    expect((await get('/ui/imports', {}, bare)).status).toBe(404);
  });
});

describe('every page is safe to open', () => {
  it('has no script anywhere, a strict content security policy, no caching and the environment banner', async () => {
    const r = await get('/ui/signin');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/text\/html/);
    expect(r.headers.get('content-security-policy')).toBe("default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'");
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(r.headers.get('x-frame-options')).toBe('DENY');
    expect(r.headers.get('x-content-type-options')).toBe('nosniff');
    expect(r.text).not.toMatch(/<script/i);
    expect(r.text).not.toMatch(/\son[a-z]+=/i);
    expect(r.text).not.toMatch(/style="/i);
    expect(r.text).toContain('TEST: synthetic data only');
    expect(r.text).toContain('<a class="skip" href="#main">');
    expect(r.text).toContain('lang="en-IN"');
  });
  it('serves its stylesheet from its own address', async () => {
    const r = await get('/ui/app.css');
    expect(r.status).toBe(200);
    expect(r.headers.get('content-type')).toMatch(/text\/css/);
    expect(r.text).toContain(':root');
  });
  it('sends anyone without a session to the sign-in page', async () => {
    for (const path of ['/ui', '/ui/', '/ui/imports', `/ui/imports/${accepted.id}`, `/ui/imports/${accepted.id}/history`]) {
      const r = await get(path);
      expect(r.status, path).toBe(303);
      expect(r.headers.get('location')).toBe('/ui/signin');
    }
  });
});

describe('signing in (the test sign-in)', () => {
  it('refuses a wrong secret or an unknown person, setting no cookie', async () => {
    const jar: Jar = {};
    const wrong = await post('/ui/signin', { who: 'author', secret: 'nope' }, jar);
    expect(wrong.status).toBe(401);
    expect(wrong.text).toContain('That secret or person was not accepted.');
    expect(Object.keys(jar)).toEqual([]);
    expect((await post('/ui/signin', { who: 'administrator', secret: SECRET }, jar)).status).toBe(401);
    expect((await post('/ui/signin', { who: 'a0000000-0000-4000-8000-0000000000a1', secret: SECRET }, jar)).status).toBe(401);
  });
  it('sets cookies that scripts cannot read and other sites cannot send', async () => {
    const r = await fetch(`${base}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: new URLSearchParams({ who: 'author', secret: SECRET }) });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe('/ui/imports');
    const cookies = r.headers.getSetCookie();
    expect(cookies).toHaveLength(2);
    for (const c of cookies) { expect(c).toMatch(/HttpOnly/); expect(c).toMatch(/SameSite=Strict/); expect(c).toMatch(/Path=\/ui/); expect(c).not.toMatch(/Secure/); }
  });
  it('marks the cookies Secure behind HTTPS', async () => {
    const r = await fetch(`${base}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base, 'x-forwarded-proto': 'https' }, body: new URLSearchParams({ who: 'author', secret: SECRET }) });
    for (const c of r.headers.getSetCookie()) expect(c).toMatch(/; Secure/);
  });
  it('accepts what real browsers send: "Origin: null" from the same site is judged by Sec-Fetch-Site, and a forged one is refused', async () => {
    const form = { who: 'author', secret: SECRET };
    expect((await post('/ui/signin', form, {}, { origin: 'null', 'sec-fetch-site': 'same-origin' })).status).toBe(303);
    expect((await post('/ui/signin', form, {}, { origin: 'null', 'sec-fetch-site': 'cross-site' })).status).toBe(403);
    expect((await post('/ui/signin', form, {}, { origin: 'null', 'sec-fetch-site': 'same-site' })).status).toBe(403);
    expect((await post('/ui/signin', form, {}, { origin: 'https://evil.example', 'sec-fetch-site': 'same-origin' })).status).toBe(403); // a mismatched Origin is never rescued
  });
  it('uses a referrer policy that lets browsers send a proper Origin', async () => {
    expect((await get('/ui/signin')).headers.get('referrer-policy')).toBe('same-origin');
  });
  it('refuses a sign-in form sent from another site', async () => {
    const r = await post('/ui/signin', { who: 'author', secret: SECRET }, {}, { origin: 'https://evil.example' });
    expect(r.status).toBe(403);
  });
  it('signs out for real: the session is ended on the server, not just forgotten by the browser', async () => {
    const jar = await signIn('author');
    const token = jar['cp_at']!;
    const page = await get('/ui/imports', jar);
    const out = await post('/ui/signout', { _csrf: csrfOf(page.text) }, jar);
    expect(out.status).toBe(303);
    expect(jar['cp_at']).toBeUndefined();
    expect((await get('/ui/imports', { cp_at: token })).status).toBe(303); // the old token no longer works
    expect((await post('/ui/signout', { _csrf: 'wrong' }, await signIn('author'))).status).toBe(403);
  });
});

describe('the session renews quietly and is not abused', () => {
  it('renews an expired access token from the refresh token and keeps the page working', async () => {
    const jar = await signIn('author');
    const oldRefresh = jar['cp_rt']!;
    jar['cp_at'] = 'expired-or-tampered-access-token';
    const r = await get('/ui/imports', jar);
    expect(r.status).toBe(200);
    expect(jar['cp_rt']).not.toBe(oldRefresh); // rotated
    expect(jar['cp_at']).not.toBe('expired-or-tampered-access-token');
  });
  it('ends the session when an old refresh token is used again', async () => {
    const jar = await signIn('author');
    const stolen = jar['cp_rt']!;
    jar['cp_at'] = 'expired-or-tampered-access-token';
    expect((await get('/ui/imports', jar)).status).toBe(200); // legitimate renewal rotates the token
    const r = await get('/ui/imports', { cp_at: 'expired-or-tampered-access-token', cp_rt: stolen });
    expect(r.status).toBe(303);
    expect((await get('/ui/imports', jar)).status).toBe(303); // reuse revoked the whole session
  });
  it('ignores malformed cookie values', async () => {
    expect((await get('/ui/imports', { cp_at: '<script>', cp_rt: '"; drop' })).status).toBe(303);
  });
});

describe('the list and the review page', () => {
  it('lists the stored imports with their status in words', async () => {
    const jar = await signIn('author');
    const r = await get('/ui/imports', jar);
    expect(r.status).toBe(200);
    expect(r.text).toContain('Trauma pathway');
    expect(r.text).toContain('7 left to decide');
    expect(r.text).toContain('Refused');
    expect(r.text).toContain(`/ui/imports/${accepted.id}`);
  });
  it('shows an author the items they can decide, and tells them which belong to the clinical owner', async () => {
    const r = await detail(await signIn('author'));
    expect(r.status).toBe(200);
    expect(r.text).toContain('What is left to decide');
    expect(r.text).toContain('0 of 7 decided');
    expect(r.text).toContain('Main pages to confirm (2)');
    expect(r.text).toContain('Links proposed by name (1)');
    expect(r.text).toContain('Links with several candidates (1)');
    expect(r.text).toContain('Links to documents that are not in the upload (1)');
    expect(r.text).toContain('Sections with several versions (1)');
    expect(forms(r.text)).toBe(5); // two hubs and three links
    expect(r.text).toContain('Only the clinical owner decides section conflicts.');
    expect(r.text).toContain('Only the clinical owner decides this.');
    expect((r.text.match(/name="_csrf"/g) ?? []).length).toBeGreaterThan(5);
  });
  it('shows the clinical owner every form', async () => {
    expect(forms((await detail(await signIn('clinical_owner'))).text)).toBe(7);
  });
  it('lets a reviewer read but not decide', async () => {
    const r = await detail(await signIn('second_reviewer'));
    expect(r.status).toBe(200);
    expect(forms(r.text)).toBe(0);
    expect(r.text).toContain('Needs an author or the clinical owner.');
  });
  it('explains a refused import and offers no decisions', async () => {
    const r = await detail(await signIn('author'), refused.id);
    expect(r.status).toBe(200);
    expect(r.text).toContain('Why it was refused');
    expect(r.text).toContain('an email file');
    expect(forms(r.text)).toBe(0);
  });
  it('answers 404 for a bad or unknown import', async () => {
    const jar = await signIn('author');
    expect((await get('/ui/imports/not-a-uuid', jar)).status).toBe(404);
    expect((await get('/ui/imports/aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', jar)).status).toBe(404);
    expect((await get('/ui/nothing-here', jar)).status).toBe(404);
  });
  it('rejects the wrong method', async () => {
    const jar = await signIn('author');
    expect((await fetch(`${base}/ui/imports`, { method: 'PUT', redirect: 'manual', headers: { cookie: cookieHeader(jar) } })).status).toBe(405);
    expect((await get(`/ui/imports/${accepted.id}/decide`, jar)).status).toBe(405);
  });
});

describe('hostile text from an uploaded file never becomes markup', () => {
  it('is escaped on the list, the review page and the history', async () => {
    const jar = await signIn('author');
    for (const path of ['/ui/imports', `/ui/imports/${hostile.id}`, `/ui/imports/${hostile.id}/history`]) {
      const r = await get(path, jar);
      expect(r.text, path).not.toContain('<script>alert(1)');
      expect(r.text, path).not.toMatch(/"onmouseover="x/);
    }
    expect((await get('/ui/imports', jar)).text).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });
});

describe('recording a decision', () => {
  it('refuses a form without the form token, with a wrong one, or sent from another site', async () => {
    const jar = await signIn('author');
    const form = { kind: 'hub', subject: 'Headache', choice: 'proposed' };
    expect((await post(`/ui/imports/${accepted.id}/decide`, form, jar)).status).toBe(403);
    expect((await post(`/ui/imports/${accepted.id}/decide`, { ...form, _csrf: 'f'.repeat(40) }, jar)).status).toBe(403);
    const good = csrfOf((await detail(jar)).text);
    expect((await post(`/ui/imports/${accepted.id}/decide`, { ...form, _csrf: good }, jar, { origin: 'https://evil.example' })).status).toBe(403);
    expect((await post(`/ui/imports/${accepted.id}/decide`, { ...form, _csrf: csrfOf((await detail(await signIn('clinical_owner'))).text) }, jar)).status).toBe(403); // another session's token
    expect((await store.decisions(UI_TENANT, accepted.id))).toEqual([]);
  });
  it('records a hub confirmation, shows it, and counts it', async () => {
    const jar = await signIn('author');
    const r = await decide(jar, { kind: 'hub', subject: 'Headache', choice: 'proposed', note: 'checked with the author' });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toBe(`/ui/imports/${accepted.id}?saved=1#open-items`);
    const page = await get(r.headers.get('location')!.split('#')[0]!, jar);
    expect(page.text).toContain('Your decision was recorded.');
    expect(page.text).toContain('1 of 7 decided');
    expect(page.text).toContain('Main page: MENINGITIS.docx');
    expect(page.text).toContain('checked with the author');
    expect((await get(`/ui/imports/${accepted.id}/history`, jar)).text).toContain('MENINGITIS.docx');
  });
  it('refuses an author deciding a section conflict, says why, and records nothing', async () => {
    const jar = await signIn('author');
    const before = (await store.decisions(UI_TENANT, accepted.id)).length;
    const c = A.library.conflicts[0]!;
    const r = await decide(jar, { kind: 'conflict', subject: `${c.name}|${c.kind}`, choice: 'adopt' });
    expect(r.status).toBe(403);
    expect(r.text).toContain('Only the clinical owner');
    expect((await store.decisions(UI_TENANT, accepted.id)).length).toBe(before);
  });
  it('shows a plain message for a choice that cannot be recorded, and keeps the page', async () => {
    const jar = await signIn('author');
    const say = async (form: Record<string, string>, status: number, text: string) => { const r = await decide(jar, form); expect(r.status, JSON.stringify(form)).toBe(status); expect(r.text).toContain(text); expect(r.text).toContain('What is left to decide'); };
    await say({ kind: 'hub', subject: 'Annotation' }, 400, 'Choose one of the options before saving.');
    await say({ kind: 'hub', subject: 'Annotation', choice: 'other' }, 400, 'Choose a document from the list.');
    await say({ kind: 'link', subject: subj('unresolved'), choice: 'placeholder' }, 400, 'reason');
    await say({ kind: 'hub', subject: 'No such package', choice: 'library' }, 422, 'There is no package');
    await say({ kind: 'link', subject: 'x|y', choice: 'confirm' }, 400, 'no proposed document');
    await say({ kind: 'nonsense', subject: 'x', choice: 'x' }, 400, 'cannot be made on this screen');
    await say({ kind: 'hub', subject: 'Annotation', choice: 'other', other_doc: 'Trauma/TRAUMA.docx' }, 422, 'not in this package');
  });
  it('takes every kind of decision through to "Ready", the owner deciding the conflict and the duplicate', async () => {
    const author = await signIn('author'); const owner = await signIn('clinical_owner');
    const items = [
      [author, { kind: 'hub', subject: 'Annotation', choice: 'library' }],
      [author, { kind: 'link', subject: subj('toConfirm'), choice: 'confirm' }],
      [author, { kind: 'link', subject: subj('ambiguous'), choice: 'candidate:1' }],
      [author, { kind: 'link', subject: subj('unresolved'), choice: 'placeholder', reason: 'to be written' }],
      [owner, { kind: 'conflict', subject: `${A.library.conflicts[0]!.name}|${A.library.conflicts[0]!.kind}`, choice: 'adopt' }],
      [owner, { kind: 'duplicate', subject: A.library.duplicates[0]!.contentHash, choice: 'same', keep_name: A.library.duplicates[0]!.names[0]! }],
    ] as const;
    for (const [jar, form] of items) { const r = await decide(jar, form as Record<string, string>); expect(r.status, JSON.stringify(form)).toBe(303); }
    const done = await detail(author);
    expect(done.text).toContain('Nothing left to decide');
    expect(done.text).toContain('7 of 7 decided');
    expect(done.text).toContain('Ready.');
    expect(forms(done.text)).toBe(0);
    expect((await get('/ui/imports', author)).text).toContain('Ready');
  });
  it('lets a changed mind stand as the latest decision while keeping the history', async () => {
    const jar = await signIn('author');
    await decide(jar, { kind: 'hub', subject: 'Annotation', choice: 'other', other_doc: 'Annotation/Elbow medial Lt.docx' });
    const page = (await detail(jar)).text;
    expect(page).toContain('Main page: Elbow medial Lt.docx');
    const history = (await get(`/ui/imports/${accepted.id}/history`, jar)).text;
    expect(history).toContain('Shared library, no main page');
    expect(history).toContain('Main page: Elbow medial Lt.docx');
  });
  it('audits decisions without file names or choices', async () => {
    const events = audit.log.events();
    expect(events.map((e) => e.action)).toContain('import.decision_recorded');
    const text = JSON.stringify(events);
    for (const leaked of ['MENINGITIS', 'to be written', 'checked with the author', 'Trauma pathway']) expect(text).not.toContain(leaked);
  });
});

describe('accessibility (automated checks)', () => {
  it('finds no problems on any page, for the clinical owner who sees every form', async () => {
    const owner = await signIn('clinical_owner');
    const pages: [string, string][] = [['sign-in', (await get('/ui/signin')).text], ['list', (await get('/ui/imports', owner)).text], ['review', (await detail(owner, hostile.id)).text], ['refused', (await detail(owner, refused.id)).text], ['history', (await get(`/ui/imports/${accepted.id}/history`, owner)).text], ['not found', (await get('/ui/imports/not-a-uuid', owner)).text]];
    // a fresh import with every kind of item still open, so the review page shows all its forms
    const fresh = await store.create(UI_TENANT, { uploadedBy: AUTHOR, uploadName: 'Fresh', sha256: 'd'.repeat(64), sizeBytes: 1, status: 'accepted', importerVersion: 'v1', limitsProfile: 'test', objectStored: true, report: scenario('d'.repeat(64)) });
    const review = (await detail(owner, fresh.id)).text;
    expect(forms(review)).toBe(7);
    pages.push(['review with all forms', review]);
    for (const [name, html] of pages) expect(a11yProblems(html), name).toEqual([]);
  });
  it('the checker itself catches the problems it looks for', () => {
    const bad = '<html><body><section aria-labelledby="x"></section><h1>a</h1><h1>b</h1><input id="x" type="text"><table><tr><td>x</td></tr></table><fieldset><p>no legend</p></fieldset><form><button></button></form></body></html>';
    const problems = a11yProblems(bad).join(' | ');
    for (const expected of ['makes a landmark', 'exactly one h1', 'no page language', 'no title', 'no main landmark', 'no skip link', 'has no label', 'no caption', 'no legend', 'does not post', 'no form token', 'button has no text']) expect(problems).toContain(expected);
  });
});

describe('candidate rules and blockers on the review screen', () => {
  const pv = (n: number) => ({ file: 'x', fileSha256: 'h', paragraph: n, run: 0 });
  const par = (text: string, n: number): CanonicalElement => ({ type: 'paragraph', text, style: '', prov: pv(n) });
  const drop = (label: string, options: string[], n: number): CanonicalElement => ({ type: 'dropdown', label, options, defaultIndex: null, placeholderStripped: true, kind: 'form_field', prov: pv(n) });
  let blocked: ImportJob;
  beforeAll(async () => {
    const rep = scenario('9'.repeat(64));
    const cands = findCandidates([
      { path: 'Wound/Dose calc.docx', elements: [par('Dose: 3 ml/kg', 0), par('e.g. 3×70÷1% = 210÷10 = 21 ml', 1), drop('Fracture seen?', ['Yes. Needs a scan', 'No'], 2), par('Drug X 500 mg IV twice daily for 7 days', 3)] },
    ]);
    blocked = await store.create(UI_TENANT, { uploadedBy: AUTHOR, uploadName: 'Has a blocker', sha256: '9'.repeat(64), sizeBytes: 1, status: 'accepted', importerVersion: 'v1', limitsProfile: 'test', objectStored: true, report: { ...rep, analysis: { ...rep.analysis!, candidates: cands } } });
  });
  it('shows the blocker first, in plain words, and says it cannot be decided on the screen', async () => {
    const page = (await detail(await signIn('author'), blocked.id)).text;
    expect(page).toContain('Issues to fix before release (1)');
    expect(page).toContain('Cannot be released.');
    expect(page).toContain('correct the document and upload the ZIP again');
    expect(page).toContain('stated per kilogram as a volume (3 ml/kg)');
    expect(page.indexOf('Issues to fix before release')).toBeLessThan(page.indexOf('What is left to decide'));
  });
  it('lists the candidates by type, and says nothing is approved or run', async () => {
    const page = (await detail(await signIn('author'), blocked.id)).text;
    expect(page).toContain('Rules and calculations found');
    expect(page).toContain('Listed only.');
    expect(page).toContain('nothing is ever run');
    expect(page).toContain('Doses and regimens (2)');
    expect(page).toContain('Advice carried inside an option label (1)');
    expect(page).toContain('Formulas and worked examples');
    expect(page).toContain('Drug X 500 mg IV twice daily for 7 days');
    expect(page).toContain('1 warning: 1 option label that carries advice.');
    expect(page).toContain('1 different option set; 1 of them uses');
  });
  it('says so on the list too', async () => {
    const page = (await get('/ui/imports', await signIn('author'))).text;
    expect(page).toContain('Cannot be released: 1 blocker');
  });
  it('is accessible, with the new sections', async () => {
    const owner = await signIn('clinical_owner');
    expect(a11yProblems((await detail(owner, blocked.id)).text)).toEqual([]);
    expect(a11yProblems((await get('/ui/imports', owner)).text)).toEqual([]);
  });
  it('says in plain words what the authors have said Yes means', async () => {
    const page = (await detail(await signIn('author'), blocked.id)).text;
    expect(page).toContain('What Yes means');
    expect(page).toContain('1 Yes/No question.');
    expect(page).toContain('None has a polarity line beside it yet.');
    expect(page).toContain('1 has no declaration at all.');
    expect(page).toContain('starting &ldquo;Yes means normal:&rdquo; or &ldquo;Yes means abnormal:&rdquo;');
  });
  it('shows an import with no candidates plainly, and an older import without the list at all', async () => {
    expect((await detail(await signIn('author'), accepted.id)).text).toContain('None were found in the text.');
    const rep = scenario('8'.repeat(64));
    const old = await store.create(UI_TENANT, { uploadedBy: AUTHOR, uploadName: 'Older import', sha256: '8'.repeat(64), sizeBytes: 1, status: 'accepted', importerVersion: 'v0', limitsProfile: 'test', objectStored: true, report: { ...rep, analysis: { ...rep.analysis!, candidates: undefined as never } } });
    const page = await detail(await signIn('author'), old.id);
    expect(page.status).toBe(200);
    expect(page.text).not.toContain('Rules and calculations found');
    expect(page.text).not.toContain('What Yes means');
  });
});
