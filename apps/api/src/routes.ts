import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '@care-pathway/config';
import { DECISION_KINDS, DecisionError, progress, requiredAction, validateDecision, type ImportDecision, type ImportJob, type Progress } from '@care-pathway/imports';
import { IMPORTER_VERSION, groupCandidates } from '@care-pathway/zip-intake';
import { RuleError, assertReviewable, describeRule, evaluateApproved, parseDefinition, parseGolden, type GoldenCase, type RuleRecord, type ScoreDefinition } from '@care-pathway/rules';
import { RecordError, assertSyntheticLabel, deriveView, validatePayload, verifyHistory, type EventRequest } from '@care-pathway/clinical-record';
import { DEFAULT_POLICY_CONFIG, ROLES, decide, type Action, type PolicyConfig, type Resource, type Role, type Subject } from '@care-pathway/policy';
import { SessionError, subjectFromSession, type SessionClaims } from '@care-pathway/sessions';
import { HttpError, bearerToken, readBinary, readJsonObject, sendJson } from './http.js';
import type { ApiServices } from './services.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEVICE = /^[A-Za-z0-9._-]{1,64}$/;
const PRIVILEGED_ROLES: readonly Role[] = ['administrator', 'clinical_owner', 'second_reviewer', 'independent_safety_reviewer', 'specialty_reviewer'];

const digest = (s: string) => createHash('sha256').update(s).digest();
const safeEqual = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

// Test tier: one import check at a time (DP-04: concurrent imports 1).
let importBusy = false;
/** Run `fn` while holding the one-at-a-time lock; a second caller is told to wait (429). Hold it from before the upload is read. */
export async function withImportLock<T>(fn: () => Promise<T>): Promise<T> {
  if (importBusy) throw new HttpError(429, 'busy');
  importBusy = true;
  try { return await fn(); } finally { importBusy = false; }
}

// Crude brake on guessing the test-login secret: at most 10 failures a minute for the whole service.
const failures: number[] = [];
function tooManyFailures(now: number): boolean {
  while (failures.length > 0 && now - failures[0]! > 60_000) failures.shift();
  return failures.length >= 10;
}

// TEST SCAFFOLD, not the scope-of-practice matrix (decision D7, which the clinical owner has not supplied).
// It exists only when TEST_CLINICAL_SCOPE is on, which the configuration refuses in production or with real data.
const TEST_POLICY: PolicyConfig = { stepUpWindowMinutes: 5, clinicalScope: { 'record.read': ['clinician', 'nurse'], 'record.write': ['clinician'] } };

export interface Ctx { req: IncomingMessage; res: ServerResponse; config: AppConfig; services: ApiServices; correlationId: string; policy: PolicyConfig }
export interface Authed { claims: SessionClaims; subject: Subject; roles: Role[] }

async function authenticate(ctx: Ctx): Promise<Authed> {
  const token = bearerToken(ctx.req);
  if (!token) throw new HttpError(401, 'unauthenticated');
  return authenticateToken(ctx, token);
}

/** Check an opaque session token (from a bearer header, or from the screens' cookie) and load who it belongs to. */
export async function authenticateToken(ctx: Ctx, token: string): Promise<Authed> {
  let claims: SessionClaims;
  try {
    claims = await ctx.services.sessions.authenticate(token);
  } catch (e) {
    if (e instanceof SessionError) throw new HttpError(401, 'unauthenticated');
    throw e;
  }
  const user = await ctx.services.directory.getUser(claims.tenantId, claims.userId);
  if (!user) throw new HttpError(401, 'unauthenticated');
  const roles = await ctx.services.directory.rolesFor(claims.tenantId, claims.userId);
  return { claims, roles, subject: subjectFromSession(claims, { roles, synthetic: user.synthetic }) };
}

/** Decide, then perform the audit obligations the policy attaches (every decision is audited, allow or deny). */
export async function authorize(ctx: Ctx, a: Authed, action: Action, resource: Resource): Promise<{ allowed: boolean; reasons: readonly string[] }> {
  const d = decide(a.subject, action, resource, { now: new Date().toISOString(), dataMode: ctx.config.dataMode }, ctx.policy);
  for (const o of d.obligations) {
    if (o.kind !== 'audit') continue;
    await ctx.services.audit.append(a.claims.tenantId, {
      actorId: a.claims.userId, action: o.event, resourceType: resource.type, resourceId: resource.id ?? 'none',
      outcome: d.effect === 'allow' ? 'success' : 'denied', correlationId: ctx.correlationId,
    });
  }
  return { allowed: d.effect === 'allow', reasons: d.reasons };
}

const reply = (ctx: Ctx, status: number, body: unknown) => sendJson(ctx.res, status, body, ctx.config, ctx.correlationId);

export function makeCtx(req: IncomingMessage, res: ServerResponse, config: AppConfig, services: ApiServices, correlationId: string): Ctx {
  return { req, res, config, services, correlationId, policy: config.testClinicalScope ? TEST_POLICY : DEFAULT_POLICY_CONFIG };
}

/**
 * The test sign-in, shared by the /v0 route and the screens so the rate limit, the audit entry and the synthetic-only rule are
 * identical. Throws HttpError (400, 401 or 429). Returns the new session's tokens.
 */
export async function performTestLogin(services: ApiServices, supplied: unknown, tenantId: unknown, userId: unknown, deviceId: unknown, correlationId: string) {
  if (!services.testLoginSecret) throw new HttpError(404, 'not_found');
  const now = Date.now();
  if (tooManyFailures(now)) throw new HttpError(429, 'too_many_attempts');
  if (typeof supplied !== 'string' || !safeEqual(supplied, services.testLoginSecret)) { failures.push(now); throw new HttpError(401, 'unauthenticated'); }
  if (typeof tenantId !== 'string' || !UUID.test(tenantId) || typeof userId !== 'string' || !UUID.test(userId) || typeof deviceId !== 'string' || !DEVICE.test(deviceId)) throw new HttpError(400, 'bad_request');
  const user = await services.directory.getUser(tenantId, userId);
  if (!user || !user.synthetic) { failures.push(now); throw new HttpError(401, 'unauthenticated'); }
  const roles = await services.directory.rolesFor(tenantId, userId);
  const sessionClass = roles.some((r) => PRIVILEGED_ROLES.includes(r)) ? 'privileged' : 'standard';
  const t = await services.sessions.create({ userId, tenantId, deviceId, sessionClass, authAssurance: 'basic', deviceTrusted: true });
  await services.audit.append(tenantId, { actorId: userId, action: 'auth.test_login', resourceType: 'session', resourceId: t.sessionId, outcome: 'success', correlationId });
  return t;
}

/** Routes under /v0. The test-only routes exist only when a test-login secret is configured (synthetic environments). */
export async function handleV0(req: IncomingMessage, res: ServerResponse, config: AppConfig, services: ApiServices, correlationId: string): Promise<void> {
  const ctx = makeCtx(req, res, config, services, correlationId);
  const url = new URL(req.url ?? '/', 'http://localhost');
  const path = url.pathname;
  const method = req.method ?? 'GET';
  try {
    // ---- test-only login scaffold (replaced by passkey or OIDC sign-in later)
    if (path === '/v0/test/login' || path === '/v0/test/step-up') {
      if (!services.testLoginSecret) throw new HttpError(404, 'not_found');
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
    }
    if (path === '/v0/test/login') {
      const body = await readJsonObject(req);
      const t = await performTestLogin(services, req.headers['x-test-login-secret'], body['tenantId'], body['userId'], body['deviceId'] ?? 'test-device', correlationId);
      return reply(ctx, 200, { tenantId: body['tenantId'], sessionId: t.sessionId, accessToken: t.accessToken, refreshToken: t.refreshToken, accessExpiresAt: t.accessExpiresAt, note: 'TEST LOGIN: no real authentication happened. Synthetic users only.' });
    }
    if (path === '/v0/test/step-up') {
      const a = await authenticate(ctx);
      await services.sessions.stepUp(a.claims.tenantId, a.claims.sessionId, { method: 'passkey', verifiedAt: new Date().toISOString() });
      await services.audit.append(a.claims.tenantId, { actorId: a.claims.userId, action: 'auth.test_step_up', resourceType: 'session', resourceId: a.claims.sessionId, outcome: 'success', correlationId });
      return reply(ctx, 200, { steppedUp: true, note: 'TEST STEP-UP: no real passkey was checked.' });
    }

    // ---- ordinary routes
    if (path === '/v0/me') {
      if (method !== 'GET') throw new HttpError(405, 'method_not_allowed');
      const a = await authenticate(ctx);
      const user = await services.directory.getUser(a.claims.tenantId, a.claims.userId);
      return reply(ctx, 200, { userId: a.claims.userId, tenantId: a.claims.tenantId, displayName: user?.displayName ?? null, roles: a.roles, authAssurance: a.claims.authAssurance, deviceTrusted: a.claims.deviceTrusted, stepUpAt: a.claims.stepUpAt ?? null, synthetic: a.subject.synthetic });
    }

    if (path === '/v0/audit') {
      if (method !== 'GET') throw new HttpError(405, 'method_not_allowed');
      const a = await authenticate(ctx);
      const d = await authorize(ctx, a, 'audit.read', { type: 'audit_log', tenantId: a.claims.tenantId });
      if (!d.allowed) return reply(ctx, 403, { error: 'forbidden', reasons: d.reasons });
      const raw = Number(url.searchParams.get('limit') ?? '50');
      const limit = Number.isInteger(raw) && raw >= 1 && raw <= 200 ? raw : 50;
      const r = await services.audit.recent(a.claims.tenantId, limit);
      return reply(ctx, 200, { chainOk: r.chainOk, events: r.events.map((e) => ({ sequence: e.sequence, at: e.at, actorId: e.actorId, action: e.action, resourceType: e.resourceType, resourceId: e.resourceId, outcome: e.outcome })) });
    }

    if (path === '/v0/admin/roles') {
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      const a = await authenticate(ctx);
      const body = await readJsonObject(req);
      const target = body['userId']; const role = body['role'];
      if (typeof target !== 'string' || !UUID.test(target) || typeof role !== 'string' || !(ROLES as readonly string[]).includes(role)) throw new HttpError(400, 'bad_request');
      const d = await authorize(ctx, a, 'admin.role.grant', { type: 'user', tenantId: a.claims.tenantId, id: target, targetUserId: target });
      if (!d.allowed) return reply(ctx, 403, { error: 'forbidden', reasons: d.reasons });
      const targetUser = await services.directory.getUser(a.claims.tenantId, target);
      if (!targetUser) throw new HttpError(404, 'not_found');
      await services.directory.grantRole(a.claims.tenantId, { userId: target, role: role as Role, grantedBy: a.claims.userId });
      await services.audit.append(a.claims.tenantId, { actorId: a.claims.userId, action: 'role.granted', resourceType: 'user', resourceId: target, outcome: 'success', correlationId, refs: { role } });
      return reply(ctx, 200, { granted: true, userId: target, role });
    }

    // ---- importer: safe intake check of an uploaded ZIP (a dry run: nothing is stored)
    if (path === '/v0/imports/check') {
      if (!services.intake) throw new HttpError(404, 'not_found');
      if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
      const a = await authenticate(ctx);
      const d = await authorize(ctx, a, 'package.upload', { type: 'import', tenantId: a.claims.tenantId });
      if (!d.allowed) return reply(ctx, 403, { error: 'forbidden', reasons: d.reasons });
      return await withImportLock(async () => {
        const zip = await readBinary(req, services.intake!.maxBytes);
        const uploadName = String(req.headers['x-upload-name'] ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
        const out = await services.intake!.run(zip, uploadName);
        await services.audit.append(a.claims.tenantId, { actorId: a.claims.userId, action: 'import.checked', resourceType: 'import', resourceId: out.report.sha256.slice(0, 32), outcome: 'success', correlationId, refs: { accepted: String(out.report.accepted) } });
        return reply(ctx, 200, { ...out.report, sandbox: out.sandbox, note: 'Dry run: nothing was stored or changed.' });
      });
    }

    // ---- stored imports and the decisions recorded against them (opt-in)
    if (path === '/v0/imports' || (path.startsWith('/v0/imports/') && path !== '/v0/imports/check')) {
      if (!services.imports || !services.intake) throw new HttpError(404, 'not_found');
      return await handleImports(ctx, path, method);
    }

    // ---- structured rules: score rules, golden cases, second-reviewer approval (opt-in with the stored imports)
    if (path === '/v0/rules' || path.startsWith('/v0/rules/')) {
      if (!services.rules || !services.imports) throw new HttpError(404, 'not_found');
      return await handleRules(ctx, path, method);
    }

    // ---- clinical record shell (synthetic data only until real sign-in and the scope matrix exist)
    if (path === '/v0/patients' || path.startsWith('/v0/patients/')) {
      if (!services.records) throw new HttpError(404, 'not_found');
      return await handlePatients(ctx, path, method);
    }

    throw new HttpError(404, 'not_found');
  } catch (e) {
    if (e instanceof DecisionError) return reply(ctx, e.code === 'UNKNOWN_SUBJECT' ? 422 : e.code === 'NOT_ACCEPTED' ? 409 : 400, { error: e.code === 'UNKNOWN_SUBJECT' ? 'unknown_subject' : e.code === 'NOT_ACCEPTED' ? 'conflict' : 'invalid_input', message: e.message });
    if (e instanceof RuleError) return reply(ctx, ruleStatus(e), { error: e.code.toLowerCase(), message: e.message });
    if (e instanceof RecordError) return reply(ctx, e.code === 'RULE_VIOLATION' ? 409 : 400, { error: e.code === 'RULE_VIOLATION' ? 'conflict' : 'invalid_input', message: e.message });
    if (e instanceof HttpError) return reply(ctx, e.status, { error: e.code });
    process.stdout.write(JSON.stringify({ level: 'error', message: 'unexpected error in /v0 route', correlationId: correlationId ?? randomUUID(), error: e instanceof Error ? e.name : 'unknown' }) + '\n');
    return reply(ctx, 500, { error: 'internal_error' });
  }
}


const PATIENT_PATH = /^\/v0\/patients\/([^/]+)(?:\/(history|encounters|corrections)(?:\/([^/]+)\/(notes|close))?)?$/;

async function handlePatients(ctx: Ctx, path: string, method: string): Promise<void> {
  const records = ctx.services.records!;
  const a = await authenticate(ctx);
  const tenantId = a.claims.tenantId;
  const deny = (d: { reasons: readonly string[] }) => reply(ctx, 403, { error: 'forbidden', reasons: d.reasons });
  const done = (action: string, patientId: string, eventId: string) =>
    ctx.services.audit.append(tenantId, { actorId: a.claims.userId, action, resourceType: 'patient', resourceId: patientId, outcome: 'success', correlationId: ctx.correlationId, refs: { eventId } });

  if (path === '/v0/patients') {
    if (method === 'GET') {
      // Listing is already limited to patients the caller has a care relationship with.
      const d = await authorize(ctx, a, 'record.read', { type: 'patient_list', tenantId, careRelationship: true });
      if (!d.allowed) return deny(d);
      return reply(ctx, 200, { patients: await records.listPatientsFor(tenantId, a.claims.userId) });
    }
    if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
    const body = await readJsonObject(ctx.req);
    const d = await authorize(ctx, a, 'record.create', { type: 'patient', tenantId });
    if (!d.allowed) return deny(d);
    const payload = validatePayload('patient.registered', body);
    if (ctx.config.dataMode === 'synthetic') assertSyntheticLabel(payload['label']!);
    const r = await records.registerPatient(tenantId, a.claims.userId, payload);
    await done('record.patient_registered', r.patientId, r.event.id);
    return reply(ctx, 201, { patientId: r.patientId });
  }

  const m = PATIENT_PATH.exec(path);
  if (!m) throw new HttpError(404, 'not_found');
  const patientId = m[1]!;
  if (!UUID.test(patientId)) throw new HttpError(400, 'bad_request');
  const part = m[2]; const encounterId = m[3]; const sub = m[4];

  // A patient that does not exist and a patient the caller has no relationship with answer identically (no existence oracle).
  const related = await records.hasCareRelationship(tenantId, a.claims.userId, patientId);
  const resource: Resource = { type: 'patient', tenantId, id: patientId, careRelationship: related };

  if (part === 'history') {
    if (method !== 'GET') throw new HttpError(405, 'method_not_allowed');
    const d = await authorize(ctx, a, 'record.read', resource);
    if (!d.allowed) return deny(d);
    const events = await records.history(tenantId, patientId);
    const view = deriveView(events);
    return reply(ctx, 200, {
      patientId, chainOk: verifyHistory(events).ok, label: view.label, encounters: view.encounters,
      events: events.map((e) => ({ sequence: e.sequence, id: e.id, kind: e.kind, encounterId: e.encounterId, recordedBy: e.recordedBy, recordedAt: e.recordedAt })),
    });
  }

  if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
  const body = await readJsonObject(ctx.req);
  const d = await authorize(ctx, a, 'record.write', resource);
  if (!d.allowed) return deny(d);
  let request: EventRequest; let action: string;
  if (part === 'encounters' && !encounterId) { request = { kind: 'encounter.opened', payload: body }; action = 'record.encounter_opened'; }
  else if (part === 'encounters' && sub === 'notes') { request = { kind: 'note.added', encounterId: encounterId!, payload: body }; action = 'record.note_added'; }
  else if (part === 'encounters' && sub === 'close') { request = { kind: 'encounter.closed', encounterId: encounterId!, payload: body }; action = 'record.encounter_closed'; }
  else if (part === 'corrections') {
    const target = body['correctsEventId'];
    if (typeof target !== 'string' || !UUID.test(target)) throw new HttpError(400, 'bad_request');
    const { correctsEventId: _omit, ...rest } = body;
    request = { kind: 'correction.added', correctsEventId: target, payload: rest }; action = 'record.correction_added';
  } else throw new HttpError(404, 'not_found');
  if ('encounterId' in request && !UUID.test(request.encounterId)) throw new HttpError(400, 'bad_request');
  const event = await records.append(tenantId, patientId, a.claims.userId, request);
  await done(action, patientId, event.id);
  return reply(ctx, 201, { eventId: event.id, ...(event.kind === 'encounter.opened' ? { encounterId: event.id } : {}) });
}


const IMPORT_PATH = /^\/v0\/imports\/([^/]+)(?:\/(decisions))?$/;

async function handleImports(ctx: Ctx, path: string, method: string): Promise<void> {
  const { store, objects } = ctx.services.imports!;
  const intake = ctx.services.intake!;
  const a = await authenticate(ctx);
  const tenantId = a.claims.tenantId;
  const deny = (d: { reasons: readonly string[] }) => reply(ctx, 403, { error: 'forbidden', reasons: d.reasons });
  const resource: Resource = { type: 'import', tenantId };
  const brief = (p: Progress) => ({ total: p.total, decided: p.decided, open: p.open.length, blockers: p.blockers, rules: { total: p.rules.total, decided: p.rules.decided }, ready: p.ready, incomplete: p.incomplete });
  const summary = async (job: ImportJob, p?: Progress) => {
    const pr = p ?? progress(job.report, await store.decisions(tenantId, job.id));
    return {
      id: job.id, uploadName: job.uploadName, status: job.status, sha256: job.sha256, sizeBytes: job.sizeBytes, importerVersion: job.importerVersion, limitsProfile: job.limitsProfile,
      objectStored: job.objectStored, uploadedBy: job.uploadedBy, createdAt: job.createdAt, counts: job.report.counts, documents: job.report.documents?.length ?? 0,
      packages: job.report.analysis?.packages.length ?? 0, hubsNeedingConfirmation: job.report.analysis?.hubsNeedingConfirmation ?? 0, progress: brief(pr),
    };
  };
  const audit = (action: string, resourceId: string, refs: Record<string, string>) =>
    ctx.services.audit.append(tenantId, { actorId: a.claims.userId, action, resourceType: 'import', resourceId, outcome: 'success', correlationId: ctx.correlationId, refs });

  if (path === '/v0/imports') {
    if (method === 'GET') {
      const d = await authorize(ctx, a, 'import.read', resource);
      if (!d.allowed) return deny(d);
      const jobs = await store.list(tenantId, 50);
      return reply(ctx, 200, { imports: await Promise.all(jobs.map((j) => summary(j))) });
    }
    if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
    const d = await authorize(ctx, a, 'package.upload', resource);
    if (!d.allowed) return deny(d);
    return await withImportLock(async () => {
      const zip = await readBinary(ctx.req, intake.maxBytes);
      const uploadName = String(ctx.req.headers['x-upload-name'] ?? '').replace(/[\u0000-\u001f\u007f]/g, '').slice(0, 120);
      const r = await storeUpload(ctx, a, zip, uploadName);
      return reply(ctx, r.existing ? 200 : 201, { existing: r.existing, import: await summary(r.job), ...(r.sandbox ? { sandbox: r.sandbox } : {}) });
    });
  }

  const m = IMPORT_PATH.exec(path);
  if (!m) throw new HttpError(404, 'not_found');
  const importId = m[1]!;
  if (!UUID.test(importId)) throw new HttpError(400, 'bad_request');

  if (m[2] === 'decisions' && method === 'POST') {
    const body = await readJsonObject(ctx.req);
    const out = await recordImportDecision(ctx, a, importId, body);
    if ('denied' in out) return deny(out.denied);
    return reply(ctx, 201, { decision: out.decision, progress: { ...brief(out.progress), openItems: out.progress.open.slice(0, 100) } });
  }

  if (method !== 'GET') throw new HttpError(405, 'method_not_allowed');
  const d = await authorize(ctx, a, 'import.read', { ...resource, id: importId });
  if (!d.allowed) return deny(d);
  const job = await store.get(tenantId, importId);
  if (!job) throw new HttpError(404, 'not_found');
  const decisions = await store.decisions(tenantId, importId);
  const p = progress(job.report, decisions);
  if (m[2] === 'decisions') return reply(ctx, 200, { decisions, progress: { ...brief(p), openItems: p.open.slice(0, 100) } });
  // The candidates the owner reviews, identical ones together: the ids are what a review decision names.
  const candidateGroups = groupCandidates(job.report.analysis?.candidates).map((g) => ({ id: g.id, type: g.type, source: g.source, numbers: g.numbers, occurrences: g.occurrences.length }));
  return reply(ctx, 200, { import: await summary(job, p), report: job.report, progress: { ...brief(p), openItems: p.open.slice(0, 100) }, candidateGroups, decisions: p.current });
}


/**
 * Record a decision on a stored import: authorize (conflicts and duplicates are the owner's), load the import, check the decision
 * against its report, store it, audit it. Used by the JSON route and by the screens. Throws HttpError or DecisionError.
 */
export type DecisionOutcome = { denied: { reasons: readonly string[] } } | { decision: ImportDecision; progress: Progress };
export async function recordImportDecision(ctx: Ctx, a: Authed, importId: string, body: Record<string, unknown>): Promise<DecisionOutcome> {
  const { store } = ctx.services.imports!;
  const tenantId = a.claims.tenantId;
  const kind = body['kind'];
  if (typeof kind !== 'string' || !(DECISION_KINDS as readonly string[]).includes(kind)) throw new DecisionError('INVALID', `"kind" must be one of ${DECISION_KINDS.join(', ')}.`);
  const d = await authorize(ctx, a, requiredAction(kind as (typeof DECISION_KINDS)[number]), { type: 'import', tenantId, id: importId });
  if (!d.allowed) return { denied: { reasons: d.reasons } };
  const job = await store.get(tenantId, importId);
  if (!job) throw new HttpError(404, 'not_found');
  const valid = validateDecision(job.report, body);
  const decision = await store.addDecision(tenantId, { importId, ...valid, decidedBy: a.claims.userId });
  await ctx.services.audit.append(tenantId, { actorId: a.claims.userId, action: 'import.decision_recorded', resourceType: 'import', resourceId: importId, outcome: 'success', correlationId: ctx.correlationId, refs: { kind: valid.kind } });
  return { decision, progress: progress(job.report, await store.decisions(tenantId, importId)) };
}


export interface StoredUpload { readonly existing: boolean; readonly job: ImportJob; readonly sandbox?: { timedOut: boolean; networkIsolated: boolean; durationMs: number } }
/**
 * Check an upload in the sandbox and record it. Identical bytes (same importer version and limits) return the stored import without
 * checking again. A failed or inconsistent check is never stored. Only an accepted upload's original is kept. Used by the JSON route
 * and by the screens. Throws HttpError 503 when the check could not be completed.
 */
export async function storeUpload(ctx: Ctx, a: Authed, zip: Buffer, uploadName: string): Promise<StoredUpload> {
  const { store, objects } = ctx.services.imports!;
  const intake = ctx.services.intake!;
  const tenantId = a.claims.tenantId;
  const audit = (action: string, resourceId: string, refs: Record<string, string>) =>
    ctx.services.audit.append(tenantId, { actorId: a.claims.userId, action, resourceType: 'import', resourceId, outcome: 'success', correlationId: ctx.correlationId, refs });
  const sha = createHash('sha256').update(zip).digest('hex');
  const existing = await store.findExisting(tenantId, sha, IMPORTER_VERSION, intake.profile);
  if (existing) {
    await audit('import.reuploaded', existing.id, { accepted: String(existing.status === 'accepted') });
    return { existing: true, job: existing };
  }
  const out = await intake.run(zip, uploadName);
  if (out.report.sha256 !== sha || out.report.refusals.some((r) => r.code === 'SANDBOX_FAILED')) throw new HttpError(503, 'check_failed');
  const accepted = out.report.accepted;
  if (accepted) await objects.put(tenantId, zip);
  const job = await store.create(tenantId, { uploadedBy: a.claims.userId, uploadName, sha256: sha, sizeBytes: zip.length, status: accepted ? 'accepted' : 'refused', importerVersion: IMPORTER_VERSION, limitsProfile: intake.profile, objectStored: accepted, report: out.report });
  await audit('import.stored', job.id, { accepted: String(accepted) });
  return { existing: false, job, sandbox: out.sandbox };
}


// ---------------------------------------------------------------- structured rules

export const ruleStatus = (e: RuleError): number => (e.code === 'INVALID' || e.code === 'BAD_ANSWERS' ? 400 : e.code === 'NOT_FOUND' ? 404 : e.code === 'NOT_ALLOWED' ? 403 : 409);
type Denied = { denied: { reasons: readonly string[] } };
const RULE_RES = (tenantId: string, extra: Partial<Resource> = {}): Resource => ({ type: 'rule', tenantId, ...extra });
const noteOf = (v: unknown, max = 500): string => {
  if (v === undefined) return '';
  if (typeof v !== 'string' || v.length > max || /[\u0000-\u001f\u007f]/.test(v.replace(/[\r\n\t]/g, ' '))) throw new RuleError('INVALID', `The note must be text of at most ${max} characters.`);
  return v.trim();
};

/** The scored questions of an import that the clinical owner reviewed as needing a rule: what a rule can be started from. */
export function eligibleScoreGroups(job: ImportJob, decisions: readonly ImportDecision[]): { id: string; question: string; options: string[]; population: string }[] {
  const reviewed = new Map(progress(job.report, decisions).current.filter((x) => x.kind === 'candidate').map((x) => [x.subject, x]));
  return groupCandidates(job.report.analysis?.candidates).flatMap((g) => {
    const pts = g.proposed['points']; const rv = reviewed.get(g.id);
    if (g.type !== 'scoring' || !Array.isArray(pts) || g.proposed['kind'] === 'total' || rv?.choice['outcome'] !== 'rule') return [];
    return [{ id: g.id, question: String(g.proposed['question'] ?? g.source), options: (pts as { option: unknown }[]).map((p) => String(p.option)), population: String(rv.choice['population'] ?? '') }];
  });
}

/** What a person sees of a rule in lists. */
export function ruleSummary(rec: RuleRecord) {
  const st = describeRule(rec);
  return { id: rec.id, name: rec.name, createdBy: rec.createdBy, state: st.state, latestVersion: st.latest.version, approvedVersion: st.approved?.version ?? null, updatedAt: st.latest.createdAt };
}

/** The questions and their answers come from the owner's document: only points, which entries are not answers, the names of the questions, bands, the population and the golden cases may change. */
const sameStructure = (a: ScoreDefinition, b: ScoreDefinition): boolean =>
  a.components.length === b.components.length && a.components.every((c, i) => { const d = b.components[i]!; return c.id === d.id && c.options.length === d.options.length && c.options.every((o, j) => o.id === d.options[j]!.id && o.label === d.options[j]!.label); })
  && JSON.stringify(a.source ?? null) === JSON.stringify(b.source ?? null);

const toPoints = (v: unknown): number | null => (typeof v === 'string' && /^-?\d{1,3}$/.test(v) ? Number(v) : typeof v === 'number' && Number.isInteger(v) ? v : null);

/**
 * Start a score rule from candidates the clinical owner has reviewed as "needs a rule". The components and options are the
 * candidates' own (from the document); points the importer could not read stay empty for the owner to set. No bands and no golden
 * cases yet: it is a draft.
 */
export async function createRule(ctx: Ctx, a: Authed, input: { name: unknown; population: unknown; importId: unknown; candidateIds: unknown }): Promise<Denied | { rule: RuleRecord }> {
  const tenantId = a.claims.tenantId;
  const d = await authorize(ctx, a, 'rule.edit', RULE_RES(tenantId));
  if (!d.allowed) return { denied: d };
  const { store: imports } = ctx.services.imports!;
  if (typeof input.importId !== 'string' || !UUID.test(input.importId)) throw new RuleError('INVALID', '"importId" must be the id of a stored import.');
  if (!Array.isArray(input.candidateIds) || input.candidateIds.length < 1 || input.candidateIds.length > 12 || input.candidateIds.some((x) => typeof x !== 'string')) throw new RuleError('INVALID', '"candidateIds" must list 1 to 12 candidates.');
  const job = await imports.get(tenantId, input.importId);
  if (!job) throw new RuleError('NOT_FOUND', 'There is no such import.');
  if (job.status !== 'accepted') throw new RuleError('INVALID', 'Rules can only be made from an accepted import.');
  const groups = groupCandidates(job.report.analysis?.candidates);
  const reviewed = new Map(progress(job.report, await imports.decisions(tenantId, job.id)).current.filter((x) => x.kind === 'candidate').map((x) => [x.subject, x]));
  const components = (input.candidateIds as string[]).map((cid, i) => {
    const g = groups.find((x) => x.id === cid);
    if (!g) throw new RuleError('INVALID', 'One of the candidates is not in that import.');
    if (reviewed.get(cid)?.choice['outcome'] !== 'rule') throw new RuleError('INVALID', 'A rule can only be started from a candidate the clinical owner has reviewed as needing a rule.');
    const points = g.proposed['points'];
    if (g.type !== 'scoring' || !Array.isArray(points) || g.proposed['kind'] === 'total') throw new RuleError('INVALID', 'Only a scored question with its options can become a component of a score.');
    return { id: `c${i + 1}`, label: String(g.proposed['question'] ?? g.source), options: (points as { option: string; points: unknown }[]).map((p, j) => ({ id: `o${j + 1}`, label: String(p.option), points: toPoints(p.points) })) };
  });
  const definition = parseDefinition({ kind: 'score', name: input.name, population: input.population, components, bands: [], source: { importId: job.id, candidateIds: input.candidateIds } });
  const rec = await ctx.services.rules!.create(tenantId, { name: definition.name, createdBy: a.claims.userId, definition, golden: [], note: 'Started from reviewed candidates' });
  await ctx.services.audit.append(tenantId, { actorId: a.claims.userId, action: 'rule.created', resourceType: 'rule', resourceId: rec.id, outcome: 'success', correlationId: ctx.correlationId, refs: { importId: job.id } });
  return { rule: rec };
}

/** Save a new version. The structure is fixed by the document; points, bands, population and golden cases may change. */
export async function saveRuleVersion(ctx: Ctx, a: Authed, ruleId: string, input: { definition: unknown; golden: unknown; note?: unknown }): Promise<Denied | { version: number; rule: RuleRecord }> {
  const tenantId = a.claims.tenantId;
  const d = await authorize(ctx, a, 'rule.edit', RULE_RES(tenantId, { id: ruleId }));
  if (!d.allowed) return { denied: d };
  const rec = await ctx.services.rules!.get(tenantId, ruleId);
  if (!rec) throw new RuleError('NOT_FOUND', 'There is no such rule.');
  const latest = describeRule(rec).latest;
  const definition = parseDefinition(input.definition);
  if (!sameStructure(latest.definition, definition)) throw new RuleError('INVALID', 'The components and options come from the document and cannot be changed here. Change only points, bands, population and golden cases; to change the options, correct the document and upload it again.');
  const golden: GoldenCase[] = parseGolden(input.golden, definition);
  const v = await ctx.services.rules!.addVersion(tenantId, { ruleId, definition, golden, note: noteOf(input.note), authoredBy: a.claims.userId });
  await ctx.services.audit.append(tenantId, { actorId: a.claims.userId, action: 'rule.version_saved', resourceType: 'rule', resourceId: ruleId, outcome: 'success', correlationId: ctx.correlationId, refs: { version: String(v.version) } });
  return { version: v.version, rule: (await ctx.services.rules!.get(tenantId, ruleId))! };
}

/** A second reviewer's decision on one version. Never by the version's author; needs a fresh step-up; only a ready, newest version. */
export async function reviewRule(ctx: Ctx, a: Authed, ruleId: string, input: { version: unknown; decision: unknown; note?: unknown }): Promise<Denied | { rule: RuleRecord }> {
  const tenantId = a.claims.tenantId;
  const rec = await ctx.services.rules!.get(tenantId, ruleId);
  if (!rec) throw new RuleError('NOT_FOUND', 'There is no such rule.');
  if (typeof input.version !== 'number' || !Number.isInteger(input.version)) throw new RuleError('INVALID', '"version" must be a whole number.');
  const v = rec.versions.find((x) => x.version === input.version);
  if (!v) throw new RuleError('NOT_FOUND', 'There is no such version of this rule.');
  const d = await authorize(ctx, a, 'rule.review', RULE_RES(tenantId, { id: ruleId, uploaderId: v.authoredBy, clinicalOwnerId: rec.createdBy }));
  if (!d.allowed) return { denied: d };
  if (input.decision !== 'approve' && input.decision !== 'changes_requested') throw new RuleError('INVALID', '"decision" must be "approve" or "changes_requested".');
  const note = noteOf(input.note);
  if (input.decision === 'changes_requested' && note === '') throw new RuleError('INVALID', 'Say what needs to change.');
  assertReviewable(rec, v.version, a.claims.userId);
  await ctx.services.rules!.addReview(tenantId, { ruleId, version: v.version, decision: input.decision, note, reviewedBy: a.claims.userId });
  await ctx.services.audit.append(tenantId, { actorId: a.claims.userId, action: 'rule.reviewed', resourceType: 'rule', resourceId: ruleId, outcome: 'success', correlationId: ctx.correlationId, refs: { version: String(v.version), decision: input.decision } });
  return { rule: (await ctx.services.rules!.get(tenantId, ruleId))! };
}

/** The test calculator: only an approved rule, and only after its golden cases pass again. */
export async function calculateRule(ctx: Ctx, a: Authed, ruleId: string, answers: unknown) {
  const tenantId = a.claims.tenantId;
  const d = await authorize(ctx, a, 'rule.evaluate', RULE_RES(tenantId, { id: ruleId }));
  if (!d.allowed) return { denied: d } as Denied;
  const rec = await ctx.services.rules!.get(tenantId, ruleId);
  if (!rec) throw new RuleError('NOT_FOUND', 'There is no such rule.');
  const result = evaluateApproved(rec, answers);
  await ctx.services.audit.append(tenantId, { actorId: a.claims.userId, action: 'rule.evaluated', resourceType: 'rule', resourceId: ruleId, outcome: 'success', correlationId: ctx.correlationId, refs: { version: String(result.version) } });
  return { result };
}

/** Everything a page or a client needs to show one rule. */
export function ruleDetail(rec: RuleRecord) {
  const st = describeRule(rec);
  return {
    rule: ruleSummary(rec),
    status: { state: st.state, problems: st.problems, review: st.review ? { decision: st.review.decision, note: st.review.note, reviewedBy: st.review.reviewedBy, createdAt: st.review.createdAt } : null },
    latest: { version: st.latest.version, hash: st.latest.hash, authoredBy: st.latest.authoredBy, createdAt: st.latest.createdAt, note: st.latest.note, definition: st.latest.definition, golden: st.latest.golden, results: st.golden.map((g) => ({ id: g.case.id, pass: g.pass, actualTotal: g.actualTotal, actualBand: g.actualBand, reason: g.reason })) },
    versions: rec.versions.map((v) => ({ version: v.version, hash: v.hash, authoredBy: v.authoredBy, createdAt: v.createdAt, note: v.note })),
    reviews: rec.reviews.map((r) => ({ version: r.version, decision: r.decision, note: r.note, reviewedBy: r.reviewedBy, createdAt: r.createdAt })),
  };
}

const RULE_PATH = /^\/v0\/rules\/([^/]+)(?:\/(versions|review|evaluate))?$/;
async function handleRules(ctx: Ctx, path: string, method: string): Promise<void> {
  const store = ctx.services.rules!;
  const a = await authenticate(ctx);
  const tenantId = a.claims.tenantId;
  const deny = (d: { reasons: readonly string[] }) => reply(ctx, 403, { error: 'forbidden', reasons: d.reasons });

  if (path === '/v0/rules') {
    if (method === 'POST') {
      const body = await readJsonObject(ctx.req);
      const out = await createRule(ctx, a, body as never);
      if ('denied' in out) return deny(out.denied);
      return reply(ctx, 201, ruleDetail(out.rule));
    }
    if (method !== 'GET') throw new HttpError(405, 'method_not_allowed');
    const d = await authorize(ctx, a, 'rule.read', RULE_RES(tenantId));
    if (!d.allowed) return deny(d);
    return reply(ctx, 200, { rules: (await store.list(tenantId, 100)).map(ruleSummary) });
  }
  const m = RULE_PATH.exec(path);
  if (!m) throw new HttpError(404, 'not_found');
  const ruleId = m[1]!;
  if (!UUID.test(ruleId)) throw new HttpError(400, 'bad_request');
  if (m[2] === 'versions' || m[2] === 'review' || m[2] === 'evaluate') {
    if (method !== 'POST') throw new HttpError(405, 'method_not_allowed');
    const body = await readJsonObject(ctx.req);
    if (m[2] === 'versions') {
      const out = await saveRuleVersion(ctx, a, ruleId, body as never);
      if ('denied' in out) return deny(out.denied);
      return reply(ctx, 201, ruleDetail(out.rule));
    }
    if (m[2] === 'review') {
      const out = await reviewRule(ctx, a, ruleId, body as never);
      if ('denied' in out) return deny(out.denied);
      return reply(ctx, 201, ruleDetail(out.rule));
    }
    const out = await calculateRule(ctx, a, ruleId, body['answers']);
    if ('denied' in out) return deny(out.denied);
    return reply(ctx, 200, { ...out.result, note: 'A test calculator for checking an approved rule. It is not a clinical decision.' });
  }
  if (method !== 'GET') throw new HttpError(405, 'method_not_allowed');
  const d = await authorize(ctx, a, 'rule.read', RULE_RES(tenantId, { id: ruleId }));
  if (!d.allowed) return deny(d);
  const rec = await store.get(tenantId, ruleId);
  if (!rec) throw new HttpError(404, 'not_found');
  return reply(ctx, 200, ruleDetail(rec));
}
