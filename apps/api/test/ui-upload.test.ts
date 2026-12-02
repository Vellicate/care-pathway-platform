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
import { UI_TENANT, UI_USERS } from '../src/ui/users.js';
import { a11yProblems } from './fixtures/a11y.js';
import { refusedReport, scenario } from './fixtures/import-scenario.js';
import { multipartBody } from './fixtures/multipart.js';

const SECRET = 'M'.repeat(32);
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

const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const runs: string[] = []; let failNext = false; let hold: Promise<void> | null = null; let started: (() => void) | null = null;
const MAX = 5000;
const directory = new FakeDirectory();
directory.add(UI_TENANT, AUTHOR, ['author']); directory.add(UI_TENANT, OWNER, ['clinical_owner']); directory.add(UI_TENANT, REVIEWER, ['second_reviewer']);
const audit = new FakeAudit(); const store = new InMemoryImportStore(); const objects = new InMemoryObjectStore();
let base = ''; let close: () => Promise<void>;
beforeAll(async () => {
  const config = loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: SECRET });
  const services: ApiServices = {
    sessions: new SessionService(new InMemorySessionStore()), directory, audit, testLoginSecret: SECRET, imports: { store, objects },
    intake: {
      maxBytes: MAX, profile: 'test',
      async run(zip, name): Promise<IntakeOutcome> {
        runs.push(name ?? ''); started?.();
        if (hold) await hold;
        const s = sha(zip); const meta = { timedOut: false, networkIsolated: false, durationMs: 1 };
        if (failNext) { failNext = false; return { report: { ...refusedReport(s), refusals: [{ code: 'SANDBOX_FAILED', message: 'took too long' }] }, sandbox: { ...meta, timedOut: true } }; }
        return { report: zip.toString().startsWith('REFUSE') ? refusedReport(s) : scenario(s), sandbox: meta };
      },
    },
  };
  const s = createApp(config, new InMemoryAuditLog(), async () => null, {}, services);
  await new Promise<void>((r) => s.listen(0, '127.0.0.1', r)); base = `http://127.0.0.1:${(s.address() as AddressInfo).port}`; close = () => new Promise<void>((r) => s.close(() => r()));
});
afterAll(async () => { await close(); });

type Jar = Record<string, string>;
const grab = (res: Response, jar: Jar) => { for (const c of res.headers.getSetCookie()) { const [kv] = c.split(';'); const i = kv!.indexOf('='); const v = kv!.slice(i + 1); if (v === '') delete jar[kv!.slice(0, i)]; else jar[kv!.slice(0, i)] = v; } };
const ck = (jar: Jar) => Object.entries(jar).map(([k, v]) => `${k}=${v}`).join('; ');
const signIn = async (who: string): Promise<Jar> => { const jar: Jar = {}; const r = await fetch(`${base}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: base }, body: new URLSearchParams({ who, secret: SECRET }) }); grab(r, jar); return jar; };
const get = async (path: string, jar: Jar) => { const r = await fetch(`${base}${path}`, { redirect: 'manual', headers: { cookie: ck(jar) } }); grab(r, jar); return { status: r.status, text: await r.text(), headers: r.headers }; };
const csrfOf = (html: string) => /name="_csrf" value="([0-9a-f]+)"/.exec(html)![1]!;
const B = '----WebKitFormBoundaryTest42';
interface Opts { filename?: string | undefined; data?: Buffer | string; csrf?: string | null; type?: string; headers?: Record<string, string>; extra?: { name: string; data: string }[]; raw?: Buffer; omitFile?: boolean }
const upload = async (jar: Jar, o: Opts = {}) => {
  const csrf = o.csrf === undefined ? csrfOf((await get('/ui/imports', jar)).text) : o.csrf;
  const parts = [...(csrf === null ? [] : [{ name: '_csrf', data: csrf }]), ...(o.omitFile ? [] : [{ name: 'file', filename: 'filename' in o ? o.filename : 'Trauma.zip', type: 'application/zip', data: o.data ?? 'zip-bytes-1' }]), ...(o.extra ?? [])];
  const body = o.raw ?? multipartBody(B, parts as never);
  const r = await fetch(`${base}/ui/imports/upload`, { method: 'POST', redirect: 'manual', headers: { 'content-type': o.type ?? `multipart/form-data; boundary=${B}`, cookie: ck(jar), origin: base, ...o.headers }, body: body as unknown as BodyInit });
  grab(r, jar); return { status: r.status, text: await r.text(), headers: r.headers };
};
const jobs = async () => store.list(UI_TENANT, 100);

describe('the upload form', () => {
  it('is shown to an author and the clinical owner, and is not accessibility-problematic', async () => {
    for (const who of ['author', 'clinical_owner']) {
      const page = (await get('/ui/imports', await signIn(who))).text;
      expect(page).toContain('Add a ZIP');
      expect(page).toContain('type="file"');
      expect(page).toContain('enctype="multipart/form-data"');
      expect(page).toContain('up to 0 MB'); // the test limit is 5000 bytes, which rounds to 0 MB
      expect(a11yProblems(page), who).toEqual([]);
    }
  });
  it('is replaced by a plain note for a reviewer', async () => {
    const page = (await get('/ui/imports', await signIn('second_reviewer'))).text;
    expect(page).not.toContain('type="file"');
    expect(page).toContain('Only an author or the clinical owner can add a ZIP.');
  });
});

describe('uploading from the screen', () => {
  it('checks, stores and shows the new import, named from the file', async () => {
    const jar = await signIn('author');
    const r = await upload(jar, { filename: 'C:\\Users\\vs\\Trauma pathway.zip', data: 'zip-bytes-A' });
    expect(r.status).toBe(303);
    expect(r.headers.get('location')).toMatch(/^\/ui\/imports\/[0-9a-f-]{36}\?uploaded=new$/);
    const page = await get(r.headers.get('location')!, jar);
    expect(page.status).toBe(200);
    expect(page.text).toContain('Stored.');
    expect(page.text).toContain('0 of 7 decided');
    expect(page.text).toContain('Trauma pathway');
    expect((await objects.get(UI_TENANT, sha(Buffer.from('zip-bytes-A'))))!.toString()).toBe('zip-bytes-A');
    expect((await jobs()).some((j) => j.uploadName === 'Trauma pathway' && j.objectStored)).toBe(true);
  });
  it('returns the earlier import for identical bytes, without checking again', async () => {
    const jar = await signIn('author');
    await upload(jar, { data: 'zip-bytes-B' });
    const before = runs.length;
    const r = await upload(jar, { data: 'zip-bytes-B' });
    expect(r.headers.get('location')).toMatch(/\?uploaded=same$/);
    expect((await get(r.headers.get('location')!, jar)).text).toContain('Already stored.');
    expect(runs.length).toBe(before);
  });
  it('records a refused ZIP with its reasons, keeps no original, and says so', async () => {
    const jar = await signIn('author');
    const r = await upload(jar, { data: 'REFUSE-this-one' });
    expect(r.status).toBe(303);
    const page = await get(r.headers.get('location')!, jar);
    expect(page.text).toContain('Refused.');
    expect(page.text).toContain('an email file');
    expect(await objects.get(UI_TENANT, sha(Buffer.from('REFUSE-this-one')))).toBeNull();
  });
  it('stores nothing when the check itself fails, and the same file can be tried again', async () => {
    const jar = await signIn('author');
    const n = (await jobs()).length;
    failNext = true;
    const r = await upload(jar, { data: 'zip-bytes-C' });
    expect(r.status).toBe(503);
    expect(r.text).toContain('Not stored.');
    expect(r.text).toContain('Nothing was stored');
    expect((await jobs()).length).toBe(n);
    expect((await upload(jar, { data: 'zip-bytes-C' })).status).toBe(303);
  });
  it('treats a hostile file name as text and keeps only a clean display name', async () => {
    const jar = await signIn('author');
    const r = await upload(jar, { filename: '<img src=x onerror=alert(1)>.zip', data: 'zip-bytes-D' });
    expect(r.status).toBe(303);
    for (const path of ['/ui/imports', r.headers.get('location')!]) {
      const t = (await get(path, jar)).text;
      expect(t).not.toContain('<img src=x');
      expect(t).toContain('&lt;img src=x onerror=alert(1)&gt;');
    }
  });
  it('shows only the last part of a name that contains folder separators', async () => {
    const jar = await signIn('author');
    const r = await upload(jar, { filename: '../../secret/Trauma folder.zip', data: 'zip-bytes-E' });
    expect((await get(r.headers.get('location')!, jar)).text).toContain('Trauma folder');
    expect((await jobs()).some((j) => j.uploadName === 'Trauma folder')).toBe(true);
  });
  it('audits the upload with identifiers only', async () => {
    const events = audit.log.events();
    expect(events.map((e) => e.action)).toContain('import.stored');
    expect(events.map((e) => e.action)).toContain('import.reuploaded');
    const text = JSON.stringify(events);
    for (const leaked of ['Trauma pathway', 'zip-bytes', '<img']) expect(text).not.toContain(leaked);
  });
});

describe('refusing what is not a proper upload', () => {
  it('refuses a form without the form token, with a wrong one, or from another site, and runs no check', async () => {
    const jar = await signIn('author');
    const before = runs.length;
    expect((await upload(jar, { csrf: null })).status).toBe(403);
    expect((await upload(jar, { csrf: 'f'.repeat(40) })).status).toBe(403);
    expect((await upload(jar, { headers: { origin: 'https://evil.example' } })).status).toBe(403);
    expect(runs.length).toBe(before);
  });
  it('sends someone without a session to sign in, and refuses a reviewer', async () => {
    const anon = await fetch(`${base}/ui/imports/upload`, { method: 'POST', redirect: 'manual', headers: { 'content-type': `multipart/form-data; boundary=${B}`, origin: base }, body: multipartBody(B, [{ name: 'file', filename: 'a.zip', data: 'x' }]) as unknown as BodyInit });
    expect(anon.status).toBe(303);
    expect(anon.headers.get('location')).toBe('/ui/signin');
    const reviewer = await signIn('second_reviewer');
    const r = await upload(reviewer, { csrf: csrfOf((await get('/ui/imports', reviewer)).text) });
    expect(r.status).toBe(403);
    expect(r.text).toContain('Only an author or the clinical owner may upload a package.');
  });
  it('gives plain messages for a missing file, an unreadable upload and unexpected content, and checks nothing', async () => {
    const jar = await signIn('author');
    const before = runs.length;
    const say = async (o: Opts, status: number, text: string) => { const r = await upload(jar, o); expect(r.status, JSON.stringify(Object.keys(o))).toBe(status); expect(r.text).toContain(text); expect(r.text).toContain('Add a ZIP'); };
    await say({ filename: '', data: '' }, 400, 'Choose a ZIP file first.');
    await say({ data: '' }, 400, 'Choose a ZIP file first.');
    await say({ omitFile: true }, 400, 'could not be read');
    await say({ type: 'application/x-www-form-urlencoded' }, 400, 'could not be read');
    await say({ type: 'multipart/form-data' }, 400, 'could not be read');
    await say({ raw: Buffer.from('not a multipart body at all') }, 400, 'could not be read');
    await say({ extra: [{ name: 'extra', data: 'x' }] }, 400, 'could not be read');
    await say({ extra: [{ name: 'file', data: 'x' }] }, 400, 'could not be read');
    expect(runs.length).toBe(before);
  });
  it('refuses a file over the limit, before reading it all', async () => {
    const jar = await signIn('author');
    const r = await upload(jar, { data: Buffer.alloc(MAX + 100_000, 1) });
    expect(r.status).toBe(413);
    expect(r.text).toContain('larger than');
  });
  it('answers 405 for the wrong method', async () => {
    const jar = await signIn('author');
    expect((await get('/ui/imports/upload', jar)).status).toBe(405);
  });
});

describe('one upload at a time', () => {
  it('tells a second person to wait while the first is being checked, then works again', async () => {
    const a = await signIn('author'); const b = await signIn('clinical_owner');
    let release!: () => void; hold = new Promise<void>((r) => { release = r; });
    const begun = new Promise<void>((r) => { started = r; });
    const first = upload(a, { data: 'zip-bytes-slow-1' });
    await begun;
    const second = await upload(b, { data: 'zip-bytes-slow-2' });
    expect(second.status).toBe(429);
    expect(second.text).toContain('Another ZIP is being checked');
    release(); hold = null; started = null;
    expect((await first).status).toBe(303);
    expect((await upload(b, { data: 'zip-bytes-slow-2' })).status).toBe(303);
  });
});
