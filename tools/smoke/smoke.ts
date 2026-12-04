import { spawn, spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { Pool } from 'pg';
import { makeDocx, makeZip } from '../../packages/zip-intake/test/zipmaker.js';
import { multipartBody } from '../../apps/api/test/fixtures/multipart.js';
import { dd as wordDd, docx as wordDoc, p as wordP, t as wordT } from '../../packages/zip-intake/test/docxmaker.js';
import { SYNTHETIC_TENANT_A, SYNTHETIC_USERS, createPool, migrate, provisionAppLogin, provisionAppRole, seedSynthetic } from '@care-pathway/adapters-postgres';

/**
 * Smoke test of the BUILT service (not the source): proves the bundle starts, serves the banner,
 * and refuses unsafe configurations for the right reason, not merely with a non-zero exit code.
 */
const BUNDLE = 'apps/api/dist/main.mjs';
if (!existsSync(BUNDLE)) {
  console.error(`smoke: ${BUNDLE} not found; run "npm run build" first.`);
  process.exit(1);
}

const failures: string[] = [];
const check = (name: string, ok: boolean, detail = '') => {
  console.log(`${ok ? 'PASS' : 'FAIL'} ${name}${ok ? '' : ' ' + detail}`);
  if (!ok) failures.push(name);
};

function refuses(name: string, env: Record<string, string>, expected: RegExp): void {
  const r = spawnSync(process.execPath, [BUNDLE], { env: { PATH: process.env['PATH'] ?? '', ...env }, encoding: 'utf8', timeout: 10_000 });
  const out = `${r.stdout}${r.stderr}`;
  check(`${name}: exits non-zero`, r.status === 1, `exit=${r.status}`);
  check(`${name}: says why`, /refusing to start/.test(out) && expected.test(out), out.slice(0, 300));
}

refuses('production without a gate reference', { APP_ENV: 'production', DATA_MODE: 'real' }, /REAL_DATA_GATE_REF/);
refuses('real data in staging', { APP_ENV: 'staging', DATA_MODE: 'real', REAL_DATA_GATE_REF: 'GATE-2027-001' }, /only in production/);
refuses('production in synthetic mode', { APP_ENV: 'production' }, /synthetic mode/);
refuses('missing APP_ENV', {}, /APP_ENV/);

async function startsAndServes(extraEnv: Record<string, string> = {}, label = 'built service'): Promise<void> {
  const port = 18_000 + Math.floor(Math.random() * 1_000);
  const child = spawn(process.execPath, [BUNDLE], { env: { PATH: process.env['PATH'] ?? '', APP_ENV: 'test', PORT: String(port), ...extraEnv }, stdio: 'ignore' });
  try {
    let res: Response | undefined;
    for (let i = 0; i < 40 && !res; i++) {
      try { res = await fetch(`http://127.0.0.1:${port}/readyz`); } catch { await new Promise((r) => setTimeout(r, 100)); }
    }
    check(`${label} starts and answers /readyz`, res?.status === 200);
    if (res) { const root = await fetch(`http://127.0.0.1:${port}/`); check(`${label}: root path answers 200`, root.status === 200); }
    if (res) {
      const body = (await res.json()) as { dataMode?: string; banner?: string; database?: { status?: string } };
      if (extraEnv['DATABASE_URL'] || extraEnv['APP_DATABASE_URL']) check(`${label}: database reports ok`, body.database?.status === 'ok', JSON.stringify(body.database));
      check('readyz reports synthetic data mode', body.dataMode === 'synthetic');
      check('readyz carries the test banner', typeof body.banner === 'string' && body.banner.startsWith('TEST:'));
      check('synthetic header present', res.headers.get('x-data-mode') === 'synthetic');
    }
  } finally {
    child.kill('SIGTERM');
  }
}

await startsAndServes();

/** The protected routes of the built service against a real database: login, identity, audit. */
async function protectedRoutes(appUrl: string): Promise<void> {
  const seedPool = createPool(appUrl, 2);
  try { await seedSynthetic(seedPool, 'care_app'); } finally { await seedPool.end(); }
  const secret = randomBytes(24).toString('hex');
  const port = 19_000 + Math.floor(Math.random() * 900);
  const child = spawn(process.execPath, [BUNDLE], { env: { PATH: process.env['PATH'] ?? '', APP_ENV: 'test', PORT: String(port), APP_DATABASE_URL: appUrl, TEST_LOGIN_SECRET: secret, TEST_CLINICAL_SCOPE: 'true', ALLOW_PATHWAY_CONTENT_STORAGE: 'true' }, stdio: 'ignore' });
  const admin = SYNTHETIC_USERS.find((u) => u.role === 'administrator' && u.tenantId === SYNTHETIC_TENANT_A)!;
  const j = async (method: string, path: string, headers: Record<string, string> = {}, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { ...(body ? { 'content-type': 'application/json' } : {}), ...headers }, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: (await r.json().catch(() => null)) as Record<string, any> | null };
  };
  try {
    for (let i = 0; i < 40; i++) { try { if ((await fetch(`http://127.0.0.1:${port}/healthz`)).status === 200) break; } catch { /* not up yet */ } await new Promise((r) => setTimeout(r, 100)); }
    check('protected routes: /v0/me needs a token', (await j('GET', '/v0/me')).status === 401);
    check('protected routes: wrong test secret is refused', (await j('POST', '/v0/test/login', { 'x-test-login-secret': 'w'.repeat(32) }, { tenantId: SYNTHETIC_TENANT_A, userId: admin.id })).status === 401);
    const login = await j('POST', '/v0/test/login', { 'x-test-login-secret': secret }, { tenantId: SYNTHETIC_TENANT_A, userId: admin.id });
    check('protected routes: synthetic administrator signs in', login.status === 200, JSON.stringify(login.body));
    const token = String(login.body?.['accessToken'] ?? '');
    const me = await j('GET', '/v0/me', { authorization: `Bearer ${token}` });
    check('protected routes: identity and role come from the database', me.status === 200 && JSON.stringify(me.body?.['roles']) === '["administrator"]', JSON.stringify(me.body));
    const audit = await j('GET', '/v0/audit', { authorization: `Bearer ${token}` });
    check('protected routes: audit log readable by the administrator, chain intact', audit.status === 200 && audit.body?.['chainOk'] === true, JSON.stringify(audit.body).slice(0, 200));

    // The synthetic clinical record shell, on the built service.
    const clin = SYNTHETIC_USERS.find((u) => u.role === 'clinician' && u.tenantId === SYNTHETIC_TENANT_A)!;
    const cl = await j('POST', '/v0/test/login', { 'x-test-login-secret': secret }, { tenantId: SYNTHETIC_TENANT_A, userId: clin.id });
    const auth = { authorization: `Bearer ${String(cl.body?.['accessToken'] ?? '')}` };
    const pat = await j('POST', '/v0/patients', auth, { label: 'Synthetic Patient (smoke)' });
    check('records: a clinician registers a synthetic patient', pat.status === 201, JSON.stringify(pat.body));
    const pid = String(pat.body?.['patientId'] ?? '');
    const real = await j('POST', '/v0/patients', auth, { label: 'Real Person' });
    check('records: a label that is not synthetic is refused', real.status === 400, String(real.status));
    const enc = await j('POST', `/v0/patients/${pid}/encounters`, auth, { reason: 'Synthetic smoke visit' });
    const note = await j('POST', `/v0/patients/${pid}/encounters/${String(enc.body?.['encounterId'] ?? '')}/notes`, auth, { text: 'smoke note' });
    check('records: an encounter and a note are recorded', enc.status === 201 && note.status === 201, `${enc.status} ${note.status}`);
    const hist = await j('GET', `/v0/patients/${pid}/history`, auth);
    check('records: the history reads back with an intact chain', hist.status === 200 && hist.body?.['chainOk'] === true && Array.isArray(hist.body?.['events']) && hist.body['events'].length === 3, JSON.stringify(hist.body).slice(0, 200));
    const nurse = SYNTHETIC_USERS.find((u) => u.role === 'nurse')!;
    const nl = await j('POST', '/v0/test/login', { 'x-test-login-secret': secret }, { tenantId: SYNTHETIC_TENANT_A, userId: nurse.id });
    const denied = await j('GET', `/v0/patients/${pid}/history`, { authorization: `Bearer ${String(nl.body?.['accessToken'] ?? '')}` });
    check('records: a nurse with no care relationship is refused', denied.status === 403, String(denied.status));

    // The importer's safe intake, with its real sandbox, on the built service.
    const author = SYNTHETIC_USERS.find((u) => u.role === 'author' && u.tenantId === SYNTHETIC_TENANT_A)!;
    const al = await j('POST', '/v0/test/login', { 'x-test-login-secret': secret }, { tenantId: SYNTHETIC_TENANT_A, userId: author.id });
    const up = async (token: string, body: Buffer) => {
      const r = await fetch(`http://127.0.0.1:${port}/v0/imports/check`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/zip' }, body: body as BodyInit });
      return { status: r.status, body: (await r.json().catch(() => null)) as Record<string, any> | null };
    };
    const at = String(al.body?.['accessToken'] ?? '');
    const good = await up(at, makeZip([{ name: 'Trauma/TRAUMA.docx', data: makeDocx() }, { name: '~$TRAUMA.docx', data: Buffer.from('lock') }]));
    check('importer: a good package is accepted by the sandboxed check', good.status === 200 && good.body?.['accepted'] === true && good.body?.['sandbox']?.timedOut === false, JSON.stringify(good.body).slice(0, 200));
    check('importer: the lock file is ignored and reported', Array.isArray(good.body?.['ignored']) && good.body['ignored'].length === 1);
    const evil = await up(at, makeZip([{ name: '../escape.docx', data: makeDocx() }, { name: 'mail.eml', data: Buffer.from('x') }]));
    const evilCodes = Array.isArray(evil.body?.['refusals']) ? evil.body['refusals'].map((r: { code: string }) => r.code).sort().join(',') : '';
    check('importer: a hostile package is refused with plain reasons', evil.status === 200 && evil.body?.['accepted'] === false && evilCodes === 'EMAIL_FILE,PATH_ESCAPE', evilCodes);
    check('importer: a clinician may not use it', (await up(String(cl.body?.['accessToken'] ?? ''), makeZip([{ name: 'a.docx', data: makeDocx() }]))).status === 403);

    // Stored imports on the built service, with the real sandbox and the real database stores.
    const store = async (token: string, body: Buffer, name: string) => {
      const r = await fetch(`http://127.0.0.1:${port}/v0/imports`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/zip', 'x-upload-name': name }, body: body as BodyInit });
      return { status: r.status, body: (await r.json().catch(() => null)) as Record<string, any> | null };
    };
    const zipA = makeZip([{ name: 'Trauma/TRAUMA.docx', data: makeDocx() }, { name: 'Trauma/Treatment.docx', data: makeDocx([{ name: 'word/media/extra.xml' }]) }]);
    const s1 = await store(at, zipA, 'Trauma.zip');
    check('imports: an accepted upload is stored with its original', s1.status === 201 && s1.body?.['import']?.status === 'accepted' && s1.body['import'].objectStored === true, JSON.stringify(s1.body).slice(0, 200));
    const s2 = await store(at, zipA, 'Trauma.zip');
    check('imports: identical bytes return the same record', s2.status === 200 && s2.body?.['existing'] === true && s2.body['import'].id === s1.body?.['import']?.id, String(s2.status));
    const s3 = await store(at, makeZip([{ name: '../escape.docx', data: makeDocx() }]), 'bad.zip');
    check('imports: a refused upload is recorded as a report only', s3.status === 201 && s3.body?.['import']?.status === 'refused' && s3.body['import'].objectStored === false, JSON.stringify(s3.body).slice(0, 200));
    const listed = await fetch(`http://127.0.0.1:${port}/v0/imports`, { headers: { authorization: `Bearer ${at}` } });
    const listBody = (await listed.json()) as { imports?: { id: string }[] };
    check('imports: the author can list and read them', listed.status === 200 && (listBody.imports?.length ?? 0) === 2);
    const detail = await fetch(`http://127.0.0.1:${port}/v0/imports/${String(s1.body?.['import']?.id)}`, { headers: { authorization: `Bearer ${at}` } });
    const detailBody = (await detail.json()) as { progress?: { ready?: boolean }; report?: { analysis?: unknown } };
    check('imports: the stored report and its progress read back', detail.status === 200 && detailBody.report?.analysis !== undefined && typeof detailBody.progress?.ready === 'boolean');
    const dec = await fetch(`http://127.0.0.1:${port}/v0/imports/${String(s3.body?.['import']?.id)}/decisions`, { method: 'POST', headers: { authorization: `Bearer ${at}`, 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'library', subject: 'x', choice: { kind: 'library' } }) });
    check('imports: no decision can be recorded on a refused import', dec.status === 409, String(dec.status));
    check('imports: a clinician may not store or read imports', (await store(String(cl.body?.['accessToken'] ?? ''), zipA, 'x.zip')).status === 403);

    // The screens, on the built service: strict headers, a form sign-in, the stored import on the list and its review page.
    const ui = async (path: string, init: RequestInit = {}) => { const r = await fetch(`http://127.0.0.1:${port}${path}`, { redirect: 'manual', ...init }); return { status: r.status, text: await r.text(), headers: r.headers }; };
    const signinPage = await ui('/ui/signin');
    check('screens: the sign-in page has no script and a strict content security policy', signinPage.status === 200 && !/<script/i.test(signinPage.text) && (signinPage.headers.get('content-security-policy') ?? '').includes("default-src 'none'"), String(signinPage.status));
    const css = await ui('/ui/app.css');
    check('screens: the stylesheet is served', css.status === 200 && (css.headers.get('content-type') ?? '').includes('text/css'));
    const siRes = await fetch(`http://127.0.0.1:${port}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: `http://127.0.0.1:${port}` }, body: new URLSearchParams({ who: 'author', secret }) });
    const cookieJar = siRes.headers.getSetCookie().map((c) => c.split(';')[0]!).join('; ');
    check('screens: the form sign-in sets cookies and sends the person to the list', siRes.status === 303 && siRes.headers.getSetCookie().length === 2 && siRes.headers.getSetCookie().every((c) => /HttpOnly/.test(c) && /SameSite=Strict/.test(c)), String(siRes.status));
    const uiList = await ui('/ui/imports', { headers: { cookie: cookieJar } });
    check('screens: the stored import is listed', uiList.status === 200 && uiList.text.includes('Trauma.zip'), String(uiList.status));
    const uiDetail = await ui(`/ui/imports/${String(s1.body?.['import']?.id)}`, { headers: { cookie: cookieJar } });
    check('screens: the review page opens', uiDetail.status === 200 && uiDetail.text.includes('Trauma.zip'), String(uiDetail.status));
    check('screens: a form post without the form token is refused', (await ui(`/ui/imports/${String(s1.body?.['import']?.id)}/decide`, { method: 'POST', headers: { cookie: cookieJar, 'content-type': 'application/x-www-form-urlencoded', origin: `http://127.0.0.1:${port}` }, body: new URLSearchParams({ kind: 'library', subject: 'x', choice: 'library' }) })).status === 403);
    check('screens: without a session the list sends the person to sign in', (await ui('/ui/imports')).status === 303);

    // Uploading from the screen on the built service, with the real sandbox.
    const csrfMatch = /name="_csrf" value="([0-9a-f]+)"/.exec((await ui('/ui/imports', { headers: { cookie: cookieJar } })).text);
    const screenUpload = async (data: Buffer, filename: string) => ui('/ui/imports/upload', { method: 'POST', headers: { cookie: cookieJar, origin: `http://127.0.0.1:${port}`, 'content-type': 'multipart/form-data; boundary=SmokeBoundary7' }, body: multipartBody('SmokeBoundary7', [{ name: '_csrf', data: csrfMatch?.[1] ?? '' }, { name: 'file', filename, type: 'application/zip', data }]) as unknown as BodyInit });
    const goodZip = makeZip([{ name: 'Screen/SCREEN.docx', data: makeDocx() }, { name: 'Screen/Other.docx', data: makeDocx([{ name: 'word/media/extra.xml' }]) }]);
    const up1 = await screenUpload(goodZip, 'From the screen.zip');
    check('screens: an upload is checked in the sandbox and stored', up1.status === 303 && (up1.headers.get('location') ?? '').endsWith('?uploaded=new'), `${up1.status} ${up1.headers.get('location')}`);
    const shown = await ui(up1.headers.get('location') ?? '/ui/imports', { headers: { cookie: cookieJar } });
    check('screens: the stored upload opens, named from the file', shown.status === 200 && shown.text.includes('From the screen') && shown.text.includes('Stored.'));
    const up2 = await screenUpload(goodZip, 'From the screen.zip');
    check('screens: the same bytes again return the earlier import', up2.status === 303 && (up2.headers.get('location') ?? '').endsWith('?uploaded=same'), String(up2.headers.get('location')));
    const up3 = await screenUpload(makeZip([{ name: '../escape-from-the-screen.docx', data: makeDocx() }]), 'hostile.zip'); // its own bytes, so it is not mistaken for the earlier stored one
    const refusedPage = await ui(up3.headers.get('location') ?? '/ui/imports', { headers: { cookie: cookieJar } });
    check('screens: a hostile ZIP is refused with plain reasons and recorded', up3.status === 303 && refusedPage.text.includes('Refused.') && refusedPage.text.includes('outside the upload folder'), `${up3.status} ${up3.headers.get('location')} page ${refusedPage.status}: ${refusedPage.text.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').slice(200, 700)}`);
    check('screens: an upload with a wrong form token is refused', (await ui('/ui/imports/upload', { method: 'POST', headers: { cookie: cookieJar, origin: `http://127.0.0.1:${port}`, 'content-type': 'multipart/form-data; boundary=SmokeBoundary7' }, body: multipartBody('SmokeBoundary7', [{ name: '_csrf', data: 'wrong' }, { name: 'file', filename: 'x.zip', data: goodZip }]) as unknown as BodyInit })).status === 403);

    // Candidate rules on the built service: a dose in ml/kg whose worked example divides by a percentage is a blocker.
    const conflictZip = makeZip([{ name: 'Wound/Dose calc.docx', data: wordDoc(wordP(wordT('Dose: 3 ml/kg')) + wordP(wordT('e.g. 3 x 70 \u00f7 1% = 210 \u00f7 10 = 21 ml')) + wordP(wordT('Give fluids if systolic pressure is below 90'))) }]);
    const up5 = await screenUpload(conflictZip, 'unit-conflict.zip');
    const blockedPage = await ui(up5.headers.get('location') ?? '/ui/imports', { headers: { cookie: cookieJar } });
    check('candidates: a unit conflict is a blocker on the built service', up5.status === 303 && blockedPage.text.includes('Cannot be released: 1 blocker') && blockedPage.text.includes('Issues to fix before release'), `${up5.status} ${blockedPage.status}`);
    check('candidates: the rules found are listed, as listed only', blockedPage.text.includes('Listed only.') && blockedPage.text.includes('>Conditional instructions</a>'));

    // The clinical owner's review of a candidate rule on the built service, with the real sandbox.
    const originHdr = `http://127.0.0.1:${port}`;
    const ownerLogin = await fetch(`${originHdr}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: originHdr }, body: new URLSearchParams({ who: 'clinical_owner', secret }) });
    const ownerJar = ownerLogin.headers.getSetCookie().map((c) => c.split(';')[0]!).join('; ');
    const importPath = (up5.headers.get('location') ?? '').split('?')[0] ?? '';
    const reviewPageOwner = await ui(`${importPath}/candidates?type=conditional`, { headers: { cookie: ownerJar } });
    const subjectMatch = /name="subject" value="([0-9a-f]{16})"/.exec(reviewPageOwner.text);
    const reviewForm = (jar: string, pageText: string, fields: Record<string, string>) => ui(`${importPath}/decide`, { method: 'POST', headers: { cookie: jar, origin: originHdr, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ _csrf: /name="_csrf" value="([0-9a-f]+)"/.exec(pageText)?.[1] ?? '', kind: 'candidate', subject: subjectMatch?.[1] ?? '', return: 'conditional|1|all', ...fields }) });
    check('review: the owner sees the candidate with a form', reviewPageOwner.status === 200 && Boolean(subjectMatch) && reviewPageOwner.text.includes('Give fluids if systolic pressure is below 90'));
    const authorTry = await reviewForm(cookieJar, (await ui(`${importPath}/candidates?type=conditional`, { headers: { cookie: cookieJar } })).text, { outcome: 'information' });
    check('review: an author may not review a candidate', authorTry.status === 403, String(authorTry.status));
    const noPop = await reviewForm(ownerJar, reviewPageOwner.text, { outcome: 'rule', population: '' });
    check('review: a rule without a population is refused in plain words', noPop.status === 400 && noPop.text.includes('Choose a population for the rule before saving.'), String(noPop.status));
    const saved = await reviewForm(ownerJar, reviewPageOwner.text, { outcome: 'rule', population: 'adult', note: 'needs building' });
    const after = await ui(`${importPath}/candidates?type=conditional`, { headers: { cookie: ownerJar } });
    check('review: the owner saves a review and it shows as reviewed', saved.status === 303 && after.text.includes('Needs a rule (Adult)') && after.text.includes('1 of 1 different items reviewed'), `${saved.status}`);
    const importAfter = await ui(importPath, { headers: { cookie: ownerJar } });
    check('review: the review does not change the blocker', importAfter.text.includes('Cannot be released: 1 blocker') && importAfter.text.includes('Reviewed by the clinical owner: <strong>1 of'));

    // Score rules on the built service, with the real sandbox and a real database: upload, the owner's review, a rule, a second reviewer, the calculator.
    const userOf = (role: string) => SYNTHETIC_USERS.find((u) => u.role === role && u.tenantId === SYNTHETIC_TENANT_A)!;
    const tokenFor = async (role: string) => String((await j('POST', '/v0/test/login', { 'x-test-login-secret': secret }, { tenantId: SYNTHETIC_TENANT_A, userId: userOf(role).id })).body?.['accessToken'] ?? '');
    const [ownerTok, reviewerTok, authorTok] = [await tokenFor('clinical_owner'), await tokenFor('second_reviewer'), await tokenFor('author')];
    const bearer = (t: string) => ({ authorization: `Bearer ${t}` });
    const scoreDoc = wordDoc(wordP(wordT('Alpha response ') + wordDd(['Select:', '2 Lots', '1 Some', '0 None'])) + wordP(wordT('Beta response ') + wordDd(['Select:', '3 Always', '2 Often', '1 Rarely', '0 Never'])) + wordP(wordT('Gamma present? ') + wordDd(['Select:', 'Yes. Score 1', 'No. Score 0'])));
    const scoreUp = await fetch(`http://127.0.0.1:${port}/v0/imports`, { method: 'POST', headers: { ...bearer(authorTok), 'content-type': 'application/zip', 'x-upload-name': 'Scores.zip' }, body: makeZip([{ name: 'Wound/Score.docx', data: scoreDoc }]) as unknown as BodyInit });
    const scoreImp = (await scoreUp.json()) as Record<string, any>;
    const scoreId = String(scoreImp['import']?.id ?? '');
    const scoreDetail = await j('GET', `/v0/imports/${scoreId}`, bearer(authorTok));
    const scoring = ((scoreDetail.body?.['candidateGroups'] ?? []) as { id: string; type: string; source: string }[]).filter((g) => g.type === 'scoring');
    check('rules: the built service finds three scored questions in a real upload', scoreUp.status === 201 && scoring.length === 3, `${scoreUp.status} ${scoring.length}`);
    let reviewedOk = 0;
    for (const g of scoring) if ((await j('POST', `/v0/imports/${scoreId}/decisions`, bearer(ownerTok), { kind: 'candidate', subject: g.id, choice: { outcome: 'rule', population: 'adult' } })).status === 201) reviewedOk++;
    check('rules: the owner reviews them as needing a rule', reviewedOk === 3);
    const ids = scoring.map((g) => g.id);
    check('rules: an author may not start a rule', (await j('POST', '/v0/rules', bearer(authorTok), { name: 'Test score', population: 'adult', importId: scoreId, candidateIds: ids })).status === 403);
    const made = await j('POST', '/v0/rules', bearer(ownerTok), { name: 'Test score', population: 'adult', importId: scoreId, candidateIds: ids });
    const ruleId = String(made.body?.['rule']?.id ?? '');
    check('rules: the owner starts a draft from them, with the points the document gave', made.status === 201 && made.body?.['status']?.state === 'draft' && made.body?.['latest']?.definition?.components?.[0]?.options?.[0]?.points === 2, `${made.status}`);
    const def = made.body?.['latest']?.definition;
    const bands = [{ id: 'low', from: 0, to: 2, label: 'Low' }, { id: 'mid', from: 3, to: 4, label: 'Middle' }, { id: 'high', from: 5, to: 6, label: 'High' }];
    const golden = [
      { id: 'lowest', label: 'Bottom', answers: { c1: 'o3', c2: 'o4', c3: 'o2' }, expectedTotal: 0, expectedBand: 'low' },
      { id: 'middle', label: 'Middle', answers: { c1: 'o2', c2: 'o3', c3: 'o1' }, expectedTotal: 3, expectedBand: 'mid' },
      { id: 'highest', label: 'Top', answers: { c1: 'o1', c2: 'o1', c3: 'o1' }, expectedTotal: 6, expectedBand: 'high' },
    ];
    const ruleSaved = await j('POST', `/v0/rules/${ruleId}/versions`, bearer(ownerTok), { definition: { ...def, bands }, golden, note: 'bands and golden cases' });
    check('rules: with bands and golden cases that pass, the rule is ready', ruleSaved.status === 201 && ruleSaved.body?.['rule']?.state === 'ready', `${ruleSaved.status} ${JSON.stringify(ruleSaved.body?.['status']?.problems ?? '')}`);
    check('rules: the calculator refuses a rule nobody has approved', (await j('POST', `/v0/rules/${ruleId}/evaluate`, bearer(authorTok), { answers: { c1: 'o1', c2: 'o1', c3: 'o1' } })).status === 409);
    check('rules: a review needs a step-up first', (await j('POST', `/v0/rules/${ruleId}/review`, bearer(reviewerTok), { version: 2, decision: 'approve' })).status === 403);
    await j('POST', '/v0/test/step-up', bearer(reviewerTok)); await j('POST', '/v0/test/step-up', bearer(ownerTok));
    check('rules: the owner cannot review their own rule, even after a step-up', (await j('POST', `/v0/rules/${ruleId}/review`, bearer(ownerTok), { version: 2, decision: 'approve' })).status === 403);
    const approved = await j('POST', `/v0/rules/${ruleId}/review`, bearer(reviewerTok), { version: 2, decision: 'approve', note: 'cases checked' });
    check('rules: a second reviewer approves that version', approved.status === 201 && approved.body?.['rule']?.state === 'approved' && approved.body?.['rule']?.approvedVersion === 2, `${approved.status}`);
    const calc = await j('POST', `/v0/rules/${ruleId}/evaluate`, bearer(authorTok), { answers: { c1: 'o2', c2: 'o2', c3: 'o1' } });
    check('rules: the calculator answers from the approved version', calc.status === 200 && calc.body?.['total'] === 4 && calc.body?.['band']?.id === 'mid', `${calc.status} ${JSON.stringify(calc.body)}`);
    check('rules: the calculator refuses an incomplete answer', (await j('POST', `/v0/rules/${ruleId}/evaluate`, bearer(authorTok), { answers: { c1: 'o1' } })).status === 400);

    // The owner's screens for rules on the built service: start from reviewed questions, set points and bands, add golden cases, see it ready.
    const originH = `http://127.0.0.1:${port}`;
    const uiGet = (path: string, jar: string) => ui(path, { headers: { cookie: jar } });
    const tokenOf = (html: string) => /name="_csrf" value="([0-9a-f]+)"/.exec(html)?.[1] ?? '';
    const uiPost = async (path: string, jar: string, fields: [string, string][]) => ui(path, { method: 'POST', headers: { cookie: jar, origin: originH, 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams([['_csrf', tokenOf((await uiGet('/ui/rules', jar)).text)], ...fields]) });
    const authorLoginUi = await fetch(`${originH}/ui/signin`, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', origin: originH }, body: new URLSearchParams({ who: 'author', secret }) });
    const authorJar = authorLoginUi.headers.getSetCookie().map((c) => c.split(';')[0]!).join('; ');
    const newPage = await uiGet(`/ui/rules/new?import=${scoreId}`, ownerJar);
    check('rule screens: the owner sees the reviewed scored questions to start from', newPage.status === 200 && newPage.text.includes('Alpha response') && newPage.text.includes('Beta response'), String(newPage.status));
    check('rule screens: an author may not start a rule', (await uiGet(`/ui/rules/new?import=${scoreId}`, authorJar)).status === 403);
    const started = await uiPost('/ui/rules/new', ownerJar, [['import', scoreId], ['name', 'Screen score'], ['population', 'adult'], ...ids.map((id): [string, string] => ['candidate', id])]);
    const screenRuleUrl = (started.headers.get('location') ?? '').split('?')[0] ?? '';
    check('rule screens: the owner starts a rule from them', started.status === 303 && /^\/ui\/rules\/[0-9a-f-]{36}$/.test(screenRuleUrl), `${started.status} ${started.headers.get('location')}`);
    const pointFields: [string, string][] = [['p_0_0', '2'], ['p_0_1', '1'], ['p_0_2', '0'], ['p_1_0', '3'], ['p_1_1', '2'], ['p_1_2', '1'], ['p_1_3', '0'], ['p_2_0', '1'], ['p_2_1', '0'], ['population', 'adult']];
    const bandFields: [string, string][] = [['b1_label', 'Low'], ['b1_from', '0'], ['b1_to', '2'], ['b2_label', 'Middle'], ['b2_from', '3'], ['b2_to', '4'], ['b3_label', 'High'], ['b3_from', '5'], ['b3_to', '6']];
    const savedBands = await uiPost(`${screenRuleUrl}/save`, ownerJar, [...pointFields, ...bandFields]);
    check('rule screens: points and bands are saved as a new version', savedBands.status === 303 && (savedBands.headers.get('location') ?? '').includes('saved=2'), `${savedBands.status}`);
    for (const [label, a, total, band] of [['Bottom', ['o3', 'o4', 'o2'], '0', 'b1'], ['Middle', ['o2', 'o3', 'o1'], '3', 'b2'], ['Top', ['o1', 'o1', 'o1'], '6', 'b3']] as const) {
      await uiPost(`${screenRuleUrl}/golden`, ownerJar, [['label', label], ['a_0', a[0]], ['a_1', a[1]], ['a_2', a[2]], ['expectedTotal', total], ['expectedBand', band]]);
    }
    const readyPage = await uiGet(screenRuleUrl, ownerJar);
    check('rule screens: with bands and three passing golden cases the rule shows as ready', readyPage.text.includes('Ready for a second reviewer') && (readyPage.text.match(/Passes/g) ?? []).length === 3, `${readyPage.status}`);
    const authorPage = await uiGet(screenRuleUrl, authorJar);
    check('rule screens: an author reads the rule but cannot change it', authorPage.status === 200 && !authorPage.text.includes('action="/ui/rules/') && (await uiPost(`${screenRuleUrl}/save`, authorJar, [...pointFields, ...bandFields])).status === 403);
    check('rule screens: an unknown rule is not found, and quickly', (await uiGet('/ui/rules/00000000-0000-4000-8000-000000000000', ownerJar)).status === 404);

    // A declared meaning of Yes (decision D77), through the real sandbox: "CRT<2 secs" is normal, so a Yes that gives advice is a blocker.
    const polarityZip = makeZip([
      { name: 'Trauma/Primary survey.docx', data: wordDoc(wordP(wordT('CRT<2 secs ') + wordDd(['Select:', 'Yes. Needs IV fluids', 'No']))) },
      { name: 'Trauma/manifest.json', data: Buffer.from(JSON.stringify({ polarity: [{ question: 'CRT<2 secs', yes: 'normal' }] })) },
    ]);
    const up6 = await screenUpload(polarityZip, 'polarity.zip');
    const polarityPage = await ui(up6.headers.get('location') ?? '/ui/imports', { headers: { cookie: cookieJar } });
    check('polarity: a Yes declared normal that gives advice is a blocker on the built service', up6.status === 303 && polarityPage.text.includes('Cannot be released: 1 blocker') && polarityPage.text.includes('declared as meaning that Yes is NORMAL') && polarityPage.text.includes('Yes/No meaning problems'), `${up6.status} ${polarityPage.status}`);

    // The author's polarity line in the Word document itself (decision D78): no manifest at all.
    const lineZip = makeZip([{ name: 'Trauma/Survey with a line.docx', data: wordDoc(wordP(wordT('CRT<2 secs ') + wordDd(['Select:', 'Yes. Needs IV fluids', 'No'])) + wordP(wordT('Yes means normal: capillary refill time under 2 seconds')) + wordP(wordT('Seizure ') + wordDd(['Select:', 'Yes. Needs a scan', 'No'])) + wordP(wordT('Yes means abnormal: a seizure'))) }]);
    const up7 = await screenUpload(lineZip, 'polarity-line.zip');
    const linePage = await ui(up7.headers.get('location') ?? '/ui/imports', { headers: { cookie: cookieJar } });
    check('polarity: a polarity line in the Word document makes the conflict a blocker, and only that one', up7.status === 303 && linePage.text.includes('Cannot be released: 1 blocker') && linePage.text.includes('in its polarity line') && linePage.text.includes('2 Yes/No questions. 2 have a polarity line beside them (1 normal, 1 abnormal)'), `${up7.status} ${linePage.status}`);
  } finally { child.kill('SIGTERM'); }
}

/** Database checks of the built service, against a throwaway database. Skipped loudly when none is configured. */
async function databaseChecks(): Promise<void> {
  const adminUrl = process.env['TEST_DATABASE_URL'];
  if (!adminUrl) { console.log('SKIP database smoke checks: TEST_DATABASE_URL is not set (CI sets it)'); return; }
  const name = `cp_smoke_${randomBytes(5).toString('hex')}`;
  const login = 'care_app_login_smoke';
  const adminRoot = new Pool({ connectionString: adminUrl, max: 1 });
  await adminRoot.query(`CREATE DATABASE ${name}`);
  const withDb = (user?: string, password?: string) => { const u = new URL(adminUrl); u.pathname = `/${name}`; if (user) { u.username = user; u.password = password ?? ''; } return u.toString(); };
  const admin = createPool(withDb(), 2);
  try {
    const pw = randomBytes(24).toString('hex');
    await provisionAppRole(admin); await migrate(admin); await provisionAppLogin(admin, { login, password: pw });
    refuses('a superuser database login', { APP_ENV: 'test', DATABASE_URL: withDb() }, /superuser/);
    await startsAndServes({ DATABASE_URL: withDb(login, pw) }, 'service with the application login');
    // A platform-supplied administrator DATABASE_URL must not matter when APP_DATABASE_URL holds the limited login.
    await startsAndServes({ DATABASE_URL: withDb(), APP_DATABASE_URL: withDb(login, pw) }, 'service preferring APP_DATABASE_URL over an administrator DATABASE_URL');
    await protectedRoutes(withDb(login, pw));
  } finally {
    await admin.end().catch(() => undefined);
    await adminRoot.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => undefined);
    await adminRoot.query(`DROP ROLE IF EXISTS ${login}`).catch(() => undefined);
    await adminRoot.end().catch(() => undefined);
  }
}
await databaseChecks();

if (failures.length > 0) {
  console.error(`smoke: ${failures.length} failure(s)`);
  process.exit(1);
}
console.log('smoke: OK');
