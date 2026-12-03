import { createHmac, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '@care-pathway/config';
import { DecisionError, progress, type ImportDecision, type ImportJob, type Progress } from '@care-pathway/imports';
import { decide, type Action } from '@care-pathway/policy';
import { SessionError } from '@care-pathway/sessions';
import { HttpError } from '../http.js';
import { authenticateToken, authorize, makeCtx, performTestLogin, recordImportDecision, storeUpload, withImportLock, type Authed, type Ctx } from '../routes.js';
import type { ApiServices } from '../services.js';
import { APP_CSS } from './css.js';
import { esc, type Flash } from './html.js';
import { UI_TENANT, UI_USERS, userLabel } from './users.js';
import { CANDIDATE_TYPES, POPULATIONS, TRIAGE_TYPES, type CandidateType } from '@care-pathway/zip-intake';
import { MultipartError, boundaryOf, parseMultipart, uploadNameFrom } from './multipart.js';
import { candidatesPage, historyPage, importPage, importsPage, messagePage, signInPage, type CandidatesView, type PageUser } from './views.js';

/**
 * The screens: server-rendered pages with no JavaScript. Sign-in is the TEST sign-in (it exists only when a test-login secret is
 * set). The session lives in two cookies the page cannot read (HttpOnly, SameSite=Strict, Secure over HTTPS): the access token and
 * the refresh token, which is rotated as the session already requires. Forms carry a token derived from the session and the
 * server's secret, requests from another site are refused, and the content security policy allows no script at all.
 */
const AT = 'cp_at', RT = 'cp_rt';
const TOKEN = /^[A-Za-z0-9._~-]{16,400}$/;
const DEVICE = 'ui-browser';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

interface R { req: IncomingMessage; res: ServerResponse; config: AppConfig; services: ApiServices; correlationId: string; out: string[]; secure: boolean }

const csrfFor = (secret: string, sessionId: string): string => createHmac('sha256', secret).update(`csrf-v1:${sessionId}`).digest('hex').slice(0, 40);
const same = (a: string, b: string): boolean => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

function cookies(req: IncomingMessage): Record<string, string> {
  const out: Record<string, string> = {};
  for (const part of String(req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = part.slice(i + 1).trim();
  }
  return out;
}
const cookie = (r: R, name: string, value: string, maxAge: number) => `${name}=${value}; Path=/ui; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${r.secure ? '; Secure' : ''}`;
const clearCookies = (r: R) => [cookie(r, AT, '', 0), cookie(r, RT, '', 0)];

const HEADERS = {
  'cache-control': 'no-store',
  'content-security-policy': "default-src 'none'; style-src 'self'; form-action 'self'; base-uri 'none'; frame-ancestors 'none'",
  'x-content-type-options': 'nosniff',
  'x-frame-options': 'DENY',
  // "same-origin", not "no-referrer": with no-referrer browsers send "Origin: null" on form posts, which cannot be told from a forged one.
  'referrer-policy': 'same-origin',
  'permissions-policy': 'camera=(), microphone=(), geolocation=()',
};
function send(r: R, status: number, html: string): void {
  r.res.writeHead(status, { ...HEADERS, 'content-type': 'text/html; charset=utf-8', 'x-correlation-id': r.correlationId, ...(r.out.length ? { 'set-cookie': r.out } : {}) });
  r.res.end(html);
}
function redirect(r: R, location: string): void {
  r.res.writeHead(303, { ...HEADERS, location, 'x-correlation-id': r.correlationId, ...(r.out.length ? { 'set-cookie': r.out } : {}) });
  r.res.end();
}

async function readForm(req: IncomingMessage): Promise<URLSearchParams> {
  const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (type !== 'application/x-www-form-urlencoded') throw new HttpError(415, 'unsupported_media_type');
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += (c as Buffer).length; if (size > 64 * 1024) throw new HttpError(413, 'payload_too_large'); chunks.push(c as Buffer); }
  return new URLSearchParams(Buffer.concat(chunks).toString('utf8'));
}

/**
 * Refuse a form post from another site. Normally the Origin header's host must be this host. Some browsers send "Origin: null"
 * for same-site posts; then the browser's own Sec-Fetch-Site signal decides (a page script cannot forge it). The secret form
 * token is checked as well, so this is one of several layers.
 */
export function sameSite(req: IncomingMessage): boolean {
  const origin = req.headers.origin;
  const site = req.headers['sec-fetch-site'];
  if (typeof origin === 'string' && origin !== 'null') {
    try { return new URL(origin).host === String(req.headers['x-forwarded-host'] ?? req.headers.host ?? ''); } catch { return false; }
  }
  if (typeof site === 'string') return site === 'same-origin' || site === 'none';
  return true; // no information from an older browser; the form token still protects the request
}

interface Session { a: Authed; ctx: Ctx; user: PageUser; csrf: string }
async function session(r: R): Promise<Session | null> {
  const c = cookies(r.req);
  const ctx = makeCtx(r.req, r.res, r.config, r.services, r.correlationId);
  let a: Authed | null = null;
  if (c[AT] && TOKEN.test(c[AT])) {
    try { a = await authenticateToken(ctx, c[AT]); } catch (e) { if (!(e instanceof HttpError)) throw e; }
  }
  if (!a && c[RT] && TOKEN.test(c[RT])) {
    try {
      // The access token has expired: renew the session. The refresh token is rotated (reuse is detected and ends the session).
      const t = await r.services.sessions.refresh(c[RT], DEVICE);
      a = await authenticateToken(ctx, t.accessToken);
      r.out.push(cookie(r, AT, t.accessToken, 4 * 3600), cookie(r, RT, t.refreshToken, 4 * 3600));
    } catch (e) { if (!(e instanceof SessionError) && !(e instanceof HttpError)) throw e; }
  }
  if (!a) return null;
  const can = (action: Action) => decide(a!.subject, action, { type: 'import', tenantId: a!.claims.tenantId }, { now: new Date().toISOString(), dataMode: r.config.dataMode }, ctx.policy).effect === 'allow';
  const csrf = csrfFor(r.services.testLoginSecret ?? '', a.claims.sessionId);
  return { a, ctx, csrf, user: { label: userLabel(a.claims.userId), csrf, canDecide: can('import.decide'), canOwner: can('import.decide.owner'), canUpload: can('package.upload') } };
}

const deny = (r: R, s: Session | null, status: number, title: string, text: string) => send(r, status, messagePage(r.config.banner, s?.user, title, text));

async function listPage(r: R, s: Session, flash?: Flash, status = 200): Promise<void> {
  const store = r.services.imports!.store;
  const jobs = await store.list(s.a.claims.tenantId, 50);
  const rows: { job: ImportJob; progress: Progress }[] = [];
  for (const job of jobs) rows.push({ job, progress: progress(job.report, await store.decisions(s.a.claims.tenantId, job.id)) });
  const maxMb = r.services.intake ? Math.round(r.services.intake.maxBytes / 1048576) : null;
  send(r, status, importsPage(r.config.banner, s.user, rows, flash, maxMb));
}

/** Read an upload with a hard cap: the declared length is checked first, then the bytes actually received. */
async function readLimited(req: IncomingMessage, max: number): Promise<Buffer> {
  const declared = Number(req.headers['content-length'] ?? '0');
  if (Number.isFinite(declared) && declared > max) throw new HttpError(413, 'payload_too_large');
  const chunks: Buffer[] = []; let size = 0;
  for await (const c of req) { size += (c as Buffer).length; if (size > max) throw new HttpError(413, 'payload_too_large'); chunks.push(c as Buffer); }
  return Buffer.concat(chunks);
}

async function page(r: R, s: Session, job: ImportJob, flash?: Flash, status = 200): Promise<void> {
  const store = r.services.imports!.store;
  const decisions = await store.decisions(s.a.claims.tenantId, job.id);
  send(r, status, importPage(r.config.banner, s.user, job, progress(job.report, decisions), decisions, flash));
}

const DEFAULT_VIEW = (t: CandidateType = TRIAGE_TYPES[0]!): CandidatesView => ({ type: t, page: 1, show: 'all' });
/** "type|page|show" from a form, or from the address: anything else is ignored, so no one can send the browser elsewhere. */
function viewFrom(type: string | null, page: string | null, show: string | null): CandidatesView | null {
  if (!type || !(CANDIDATE_TYPES as readonly string[]).includes(type)) return null;
  const n = Number(page ?? '1');
  return { type: type as CandidateType, page: Number.isInteger(n) && n >= 1 && n <= 5000 ? n : 1, show: show === 'open' ? 'open' : 'all' };
}
function returnFrom(value: string | null): CandidatesView | null { const [t, p, sh] = (value ?? '').split('|'); return value ? viewFrom(t ?? null, p ?? null, sh ?? null) : null; }
async function reviewPage(r: R, s: Session, job: ImportJob, v: CandidatesView, flash?: Flash, status = 200): Promise<void> {
  const decisions = await r.services.imports!.store.decisions(s.a.claims.tenantId, job.id);
  send(r, status, candidatesPage(r.config.banner, s.user, job, decisions as ImportDecision[], v, flash));
}

/** Turn a submitted form into the same decision the JSON route takes. The server looks up what it needs; it trusts only the choices. */
function bodyFromForm(form: URLSearchParams, job: ImportJob): Record<string, unknown> {
  const kind = form.get('kind') ?? ''; const subject = form.get('subject') ?? ''; const choice = form.get('choice') ?? '';
  const note = (form.get('note') ?? '').trim();
  const bad = (m: string) => new DecisionError('INVALID', m);
  if (kind === 'candidate') {
    // The owner's review of a candidate rule: what it is, and (for a rule) its population. A population is ignored for information only.
    const outcome = form.get('outcome') ?? '';
    if (outcome === '') throw bad('Choose what this is before saving.');
    if (outcome === 'rule' && !(POPULATIONS as readonly string[]).includes(form.get('population') ?? '')) throw bad('Choose a population for the rule before saving.');
    return { kind, subject, ...(note ? { note } : {}), choice: outcome === 'rule' ? { outcome, population: form.get('population') ?? '' } : { outcome } };
  }
  if (choice === '') throw bad('Choose one of the options before saving.');
  const a = job.report.analysis;
  const out: Record<string, unknown> = { kind, subject, ...(note ? { note } : {}) };
  const other = () => { const d = form.get('other_doc') ?? ''; if (d === '') throw bad('Choose a document from the list.'); return d; };
  const names = (): Record<string, string> => {
    const m: Record<string, string> = {};
    for (const [k, v] of form.entries()) if (k.startsWith('extname:') && v.trim() !== '' && Object.keys(m).length < 40) m[k.slice(8)] = v.trim();
    return m;
  };
  switch (kind) {
    case 'hub': {
      if (choice === 'library') out['choice'] = { library: true };
      else if (choice === 'proposed') { const hub = a?.packages.find((p) => p.name === subject)?.hub.hub; if (!hub) throw bad('There is no proposed document to confirm.'); out['choice'] = { hub }; }
      else if (choice === 'other') out['choice'] = { hub: other() };
      else throw bad('Choose one of the options before saving.');
      return out;
    }
    case 'link': {
      const f = a ? [...a.links.toConfirm, ...a.links.ambiguous, ...a.links.unresolved, ...a.links.placeholders].find((x) => `${x.from}|${x.target}` === subject) : undefined;
      if (choice === 'confirm') { if (!f?.to) throw bad('There is no proposed document to confirm.'); out['choice'] = { to: f.to }; }
      else if (choice.startsWith('candidate:')) { const to = f?.candidates?.[Number(choice.slice(10))]; if (!to) throw bad('That candidate is not on the list.'); out['choice'] = { to }; }
      else if (choice === 'other') out['choice'] = { to: other() };
      else if (choice === 'placeholder') out['choice'] = { placeholder: true, reason: (form.get('reason') ?? '').trim() };
      else throw bad('Choose one of the options before saving.');
      return out;
    }
    case 'conflict': {
      const extensionNames = names();
      const withNames = Object.keys(extensionNames).length ? { extensionNames } : {};
      if (choice === 'adopt') out['choice'] = { action: 'adopt_proposal', ...withNames };
      else if (choice === 'base') out['choice'] = { action: 'choose_base', baseHash: form.get('base_hash') ?? '', ...withNames };
      else if (choice === 'separate') out['choice'] = { action: 'keep_separate' };
      else throw bad('Choose one of the options before saving.');
      return out;
    }
    case 'duplicate': {
      if (choice === 'same') out['choice'] = { same: true, ...(form.get('keep_name') ? { keepName: form.get('keep_name') } : {}) };
      else if (choice === 'different') out['choice'] = { same: false };
      else throw bad('Choose one of the options before saving.');
      return out;
    }
    default: throw bad('That kind of decision cannot be made on this screen.');
  }
}

export async function handleUi(req: IncomingMessage, res: ServerResponse, config: AppConfig, services: ApiServices, correlationId: string): Promise<void> {
  const r: R = { req, res, config, services, correlationId, out: [], secure: String(req.headers['x-forwarded-proto'] ?? '').split(',')[0]!.trim() === 'https' || Boolean((req.socket as { encrypted?: boolean }).encrypted) };
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname.replace(/\/+$/, '') || '/';
  const method = req.method ?? 'GET';
  try {
    if (!services.testLoginSecret || !services.imports) throw new HttpError(404, 'not_found');

    if (path === '/ui/app.css' && method === 'GET') {
      res.writeHead(200, { 'content-type': 'text/css; charset=utf-8', 'cache-control': 'public, max-age=3600', 'x-content-type-options': 'nosniff' });
      return void res.end(APP_CSS);
    }

    if (path === '/ui/signin') {
      if (method === 'GET') {
        if (await session(r)) return redirect(r, '/ui/imports');
        return send(r, 200, signInPage(config.banner, UI_USERS));
      }
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      if (!sameSite(req)) return deny(r, null, 403, 'Request refused', 'This form was sent from another site, so it was refused.');
      const form = await readForm(req);
      const who = UI_USERS.find((u) => u.key === form.get('who'));
      try {
        if (!who) throw new HttpError(401, 'unauthenticated');
        const t = await performTestLogin(services, form.get('secret') ?? '', UI_TENANT, who.userId, DEVICE, correlationId);
        r.out.push(cookie(r, AT, t.accessToken, 4 * 3600), cookie(r, RT, t.refreshToken, 4 * 3600));
        return redirect(r, '/ui/imports');
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        const text = e.status === 429 ? 'Too many attempts. Wait a minute and try again.' : 'That secret or person was not accepted.';
        return send(r, e.status === 429 ? 429 : 401, signInPage(config.banner, UI_USERS, text));
      }
    }

    // everything else needs a session
    const s = await session(r);
    if (!s) { r.out.push(...clearCookies(r)); return redirect(r, '/ui/signin'); }

    if (path === '/ui') return redirect(r, '/ui/imports');

    if (path === '/ui/signout') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      const form = await readForm(req);
      if (!sameSite(req) || !same(form.get('_csrf') ?? '', s.csrf)) return deny(r, s, 403, 'Request refused', 'This request could not be checked, so it was refused. Go back and try again.');
      await services.sessions.revoke(s.a.claims.tenantId, s.a.claims.sessionId, 'logout');
      r.out.push(...clearCookies(r));
      return redirect(r, '/ui/signin');
    }

    const resource = { type: 'import', tenantId: s.a.claims.tenantId };
    if (path === '/ui/imports') {
      if (method !== 'GET') throw new HttpError(405, 'method_not_allowed');
      const d = await authorize(s.ctx, s.a, 'import.read', resource);
      if (!d.allowed) return deny(r, s, 403, 'Not allowed', d.reasons.join(' '));
      return listPage(r, s);
    }

    if (path === '/ui/imports/upload') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      if (!services.intake) throw new HttpError(404, 'not_found');
      if (!sameSite(req)) return deny(r, s, 403, 'Request refused', 'This form was sent from another site, so it was refused.');
      const d = await authorize(s.ctx, s.a, 'package.upload', resource);
      if (!d.allowed) return deny(r, s, 403, 'Not allowed', d.reasons.join(' '));
      const mb = Math.round(services.intake.maxBytes / 1048576);
      try {
        return await withImportLock(async () => {
          const boundary = boundaryOf(String(req.headers['content-type'] ?? ''));
          const parts = parseMultipart(await readLimited(req, services.intake!.maxBytes + 64 * 1024), boundary);
          const token = parts.find((x) => x.name === '_csrf' && x.filename === undefined);
          if (!token || !same(token.data.toString('utf8'), s.csrf)) return deny(r, s, 403, 'Request refused', 'This request could not be checked, so it was refused. Go back, reload the page and try again.');
          const files = parts.filter((x) => x.name === 'file');
          if (files.length !== 1 || files[0]!.filename === undefined || parts.some((x) => x.name !== '_csrf' && x.name !== 'file')) throw new MultipartError('MALFORMED', 'unexpected form fields');
          const file = files[0]!;
          if (file.filename === '' || file.data.length === 0) return listPage(r, s, { kind: 'error', label: 'Not stored.', text: 'Choose a ZIP file first.' }, 400);
          const out = await storeUpload(s.ctx, s.a, file.data, uploadNameFrom(file.filename));
          return redirect(r, `/ui/imports/${out.job.id}?uploaded=${out.existing ? 'same' : 'new'}`);
        });
      } catch (e) {
        if (e instanceof MultipartError) return listPage(r, s, { kind: 'error', label: 'Not stored.', text: 'The upload could not be read. Use the "Add a ZIP" form and choose a .zip file.' }, 400);
        if (e instanceof HttpError && e.status === 429) return listPage(r, s, { kind: 'error', label: 'Not stored.', text: 'Another ZIP is being checked at the moment. Wait a minute and try again.' }, 429);
        if (e instanceof HttpError && e.status === 503) return listPage(r, s, { kind: 'error', label: 'Not stored.', text: 'The check could not be completed safely (it took too long or stopped). Nothing was stored. Try again.' }, 503);
        if (e instanceof HttpError && e.status === 413) return listPage(r, s, { kind: 'error', label: 'Not stored.', text: `That file is larger than the ${mb} MB this environment accepts.` }, 413);
        throw e;
      }
    }

    const m = /^\/ui\/imports\/([^/]+)(?:\/(history|decide|candidates))?$/.exec(path);
    if (!m) throw new HttpError(404, 'not_found');
    const importId = m[1]!;
    if (!UUID.test(importId)) return deny(r, s, 404, 'Not found', 'There is no such import.');
    const store = services.imports.store;
    const tenantId = s.a.claims.tenantId;

    if (m[2] === 'decide') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      const form = await readForm(req);
      if (!sameSite(req) || !same(form.get('_csrf') ?? '', s.csrf)) return deny(r, s, 403, 'Request refused', 'This request could not be checked, so it was refused. Go back, reload the page and try again.');
      const job = await store.get(tenantId, importId);
      if (!job) return deny(r, s, 404, 'Not found', 'There is no such import.');
      const back = returnFrom(form.get('return'));
      const fail = (text: string, status: number) => (back
        ? reviewPage(r, s, job, { ...back, prefill: { subject: form.get('subject') ?? '', outcome: form.get('outcome') ?? '', population: form.get('population') ?? '', note: (form.get('note') ?? '').slice(0, 500), error: text } }, { kind: 'error', text: 'The review was not saved. The reason is shown at the item.' }, status)
        : page(r, s, job, { kind: 'error', text }, status));
      try {
        const out = await recordImportDecision(s.ctx, s.a, importId, bodyFromForm(form, job));
        if ('denied' in out) return void (await fail(out.denied.reasons.join(' ') || 'You are not allowed to decide this.', 403));
        if (back) return redirect(r, `/ui/imports/${importId}/candidates?type=${back.type}&page=${back.page}&show=${back.show}&saved=1#${back.show === 'open' ? 'group-list' : `g-${form.get('subject') ?? ''}`.replace(/[^A-Za-z0-9_-]/g, '')}`);
        return redirect(r, `/ui/imports/${importId}?saved=1#open-items`);
      } catch (e) {
        if (e instanceof DecisionError) return void (await fail(e.message, e.code === 'UNKNOWN_SUBJECT' ? 422 : e.code === 'NOT_ACCEPTED' ? 409 : 400));
        throw e;
      }
    }

    if (method !== 'GET') throw new HttpError(405, 'method_not_allowed');
    const d = await authorize(s.ctx, s.a, 'import.read', { ...resource, id: importId });
    if (!d.allowed) return deny(r, s, 403, 'Not allowed', d.reasons.join(' '));
    const job = await store.get(tenantId, importId);
    if (!job) return deny(r, s, 404, 'Not found', 'There is no such import.');
    if (m[2] === 'candidates') {
      const v = viewFrom(url.searchParams.get('type') ?? TRIAGE_TYPES[0]!, url.searchParams.get('page'), url.searchParams.get('show')) ?? DEFAULT_VIEW();
      return void (await reviewPage(r, s, job, v, url.searchParams.get('saved') === '1' ? { kind: 'ok', text: 'Your review was recorded.' } : undefined));
    }
    if (m[2] === 'history') return send(r, 200, historyPage(config.banner, s.user, job, await store.decisions(tenantId, importId) as ImportDecision[]));
    const up = url.searchParams.get('uploaded');
    const flash: Flash | undefined = url.searchParams.get('saved') === '1' ? { kind: 'ok', text: 'Your decision was recorded.' }
      : up === 'same' ? { kind: 'ok', label: 'Already stored.', text: 'These exact files were stored before, so this is the earlier import. Nothing was checked again.' }
        : up === 'new' ? (job.status === 'accepted' ? ((job.report.analysis?.candidates?.blockers ?? 0) > 0 ? { kind: 'error', label: 'Stored, with a blocker.', text: 'The ZIP was checked and stored, but it has an issue that must be fixed before it can be released. The issue is shown first.' } : { kind: 'ok', label: 'Stored.', text: 'The ZIP was checked and stored. What is left to decide is listed below.' }) : { kind: 'error', label: 'Refused.', text: 'The ZIP was refused, so only its report is kept. The reasons are below.' })
          : undefined;
    return void (await page(r, s, job, flash));
  } catch (e) {
    if (e instanceof HttpError) {
      const status = e.status;
      return send(r, status, messagePage(config.banner, undefined, status === 404 ? 'Not found' : 'Something went wrong', status === 404 ? 'There is nothing at this address.' : `The request could not be completed (${esc(e.code)}).`));
    }
    throw e;
  }
}
