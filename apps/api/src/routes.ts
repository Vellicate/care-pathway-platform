import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '@care-pathway/config';
import { ROLES, decide, type Action, type Resource, type Role, type Subject } from '@care-pathway/policy';
import { SessionError, subjectFromSession, type SessionClaims } from '@care-pathway/sessions';
import { HttpError, bearerToken, readJsonObject, sendJson } from './http.js';
import type { ApiServices } from './services.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const DEVICE = /^[A-Za-z0-9._-]{1,64}$/;
const PRIVILEGED_ROLES: readonly Role[] = ['administrator', 'clinical_owner', 'second_reviewer', 'independent_safety_reviewer', 'specialty_reviewer'];

const digest = (s: string) => createHash('sha256').update(s).digest();
const safeEqual = (a: string, b: string) => timingSafeEqual(digest(a), digest(b));

// Crude brake on guessing the test-login secret: at most 10 failures a minute for the whole service.
const failures: number[] = [];
function tooManyFailures(now: number): boolean {
  while (failures.length > 0 && now - failures[0]! > 60_000) failures.shift();
  return failures.length >= 10;
}

interface Ctx { req: IncomingMessage; res: ServerResponse; config: AppConfig; services: ApiServices; correlationId: string }
interface Authed { claims: SessionClaims; subject: Subject; roles: Role[] }

async function authenticate(ctx: Ctx): Promise<Authed> {
  const token = bearerToken(ctx.req);
  if (!token) throw new HttpError(401, 'unauthenticated');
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
async function authorize(ctx: Ctx, a: Authed, action: Action, resource: Resource): Promise<{ allowed: boolean; reasons: readonly string[] }> {
  const d = decide(a.subject, action, resource, { now: new Date().toISOString(), dataMode: ctx.config.dataMode });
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

/** Routes under /v0. The test-only routes exist only when a test-login secret is configured (synthetic environments). */
export async function handleV0(req: IncomingMessage, res: ServerResponse, config: AppConfig, services: ApiServices, correlationId: string): Promise<void> {
  const ctx: Ctx = { req, res, config, services, correlationId };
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
      const now = Date.now();
      if (tooManyFailures(now)) throw new HttpError(429, 'too_many_attempts');
      const body = await readJsonObject(req);
      const supplied = req.headers['x-test-login-secret'];
      if (typeof supplied !== 'string' || !safeEqual(supplied, services.testLoginSecret!)) { failures.push(now); throw new HttpError(401, 'unauthenticated'); }
      const tenantId = body['tenantId']; const userId = body['userId']; const deviceId = body['deviceId'] ?? 'test-device';
      if (typeof tenantId !== 'string' || !UUID.test(tenantId) || typeof userId !== 'string' || !UUID.test(userId) || typeof deviceId !== 'string' || !DEVICE.test(deviceId)) throw new HttpError(400, 'bad_request');
      const user = await services.directory.getUser(tenantId, userId);
      if (!user || !user.synthetic) { failures.push(now); throw new HttpError(401, 'unauthenticated'); }
      const roles = await services.directory.rolesFor(tenantId, userId);
      const sessionClass = roles.some((r) => PRIVILEGED_ROLES.includes(r)) ? 'privileged' : 'standard';
      const t = await services.sessions.create({ userId, tenantId, deviceId, sessionClass, authAssurance: 'basic', deviceTrusted: true });
      await services.audit.append(tenantId, { actorId: userId, action: 'auth.test_login', resourceType: 'session', resourceId: t.sessionId, outcome: 'success', correlationId });
      return reply(ctx, 200, { tenantId, sessionId: t.sessionId, accessToken: t.accessToken, refreshToken: t.refreshToken, accessExpiresAt: t.accessExpiresAt, note: 'TEST LOGIN: no real authentication happened. Synthetic users only.' });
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

    throw new HttpError(404, 'not_found');
  } catch (e) {
    if (e instanceof HttpError) return reply(ctx, e.status, { error: e.code });
    process.stdout.write(JSON.stringify({ level: 'error', message: 'unexpected error in /v0 route', correlationId: correlationId ?? randomUUID(), error: e instanceof Error ? e.name : 'unknown' }) + '\n');
    return reply(ctx, 500, { error: 'internal_error' });
  }
}
