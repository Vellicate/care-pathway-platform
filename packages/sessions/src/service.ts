import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Assurance, Role, Subject } from '@care-pathway/policy';
import { DEFAULT_TIMEOUTS, SessionError, type IssuedTokens, type SessionClaims, type SessionClass, type SessionRecord, type SessionStore, type SessionTimeouts } from './types.js';

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const newToken = () => randomBytes(32).toString('base64url');
const PROOF_MAX_AGE_MS = 60_000;

export interface CreateSessionInput {
  readonly userId: string;
  readonly tenantId: string;
  readonly deviceId: string;
  readonly sessionClass: SessionClass;
  readonly authAssurance: Assurance;
}

/** Evidence from the identity adapter that the user just completed a strong authentication. */
export interface StepUpProof {
  readonly method: 'passkey' | 'totp';
  readonly verifiedAt: string;
}

export class SessionService {
  constructor(
    private readonly store: SessionStore,
    private readonly now: () => Date = () => new Date(),
    private readonly timeouts: Readonly<Record<SessionClass, SessionTimeouts>> = DEFAULT_TIMEOUTS,
  ) {}

  private iso(offsetSec = 0): string {
    return new Date(this.now().getTime() + offsetSec * 1000).toISOString();
  }

  private async issue(session: SessionRecord): Promise<IssuedTokens> {
    const t = this.timeouts[session.sessionClass];
    const access = newToken();
    const refresh = newToken();
    const accessExpiresAt = this.iso(t.accessTtlSec);
    // A refresh token is valid until the session's idle limit after issue, never beyond the absolute limit.
    const refreshExpiry = new Date(Math.min(this.now().getTime() + t.idleTtlSec * 1000, Date.parse(session.absoluteExpiresAt))).toISOString();
    await this.store.putAccess({ hash: sha256(access), sessionId: session.id, expiresAt: accessExpiresAt, usedAt: null });
    await this.store.putRefresh({ hash: sha256(refresh), sessionId: session.id, expiresAt: refreshExpiry, usedAt: null });
    return { sessionId: session.id, accessToken: access, refreshToken: refresh, accessExpiresAt };
  }

  async create(input: CreateSessionInput): Promise<IssuedTokens> {
    const t = this.timeouts[input.sessionClass];
    const session: SessionRecord = {
      id: randomUUID(), userId: input.userId, tenantId: input.tenantId, deviceId: input.deviceId,
      sessionClass: input.sessionClass, authAssurance: input.authAssurance, stepUpAt: null,
      createdAt: this.iso(), lastActivityAt: this.iso(), absoluteExpiresAt: this.iso(t.absoluteTtlSec),
      revokedAt: null, revokedReason: null,
    };
    await this.store.putSession(session);
    return this.issue(session);
  }

  private async liveSession(id: string): Promise<SessionRecord> {
    const s = await this.store.getSession(id);
    if (!s) throw new SessionError('INVALID_TOKEN', 'Unknown session.');
    if (s.revokedAt !== null) throw new SessionError('REVOKED', 'Session was revoked.');
    const now = this.now().getTime();
    if (now >= Date.parse(s.absoluteExpiresAt)) throw new SessionError('EXPIRED', 'Session reached its absolute time limit.');
    const idleMs = this.timeouts[s.sessionClass].idleTtlSec * 1000;
    if (now - Date.parse(s.lastActivityAt) > idleMs) throw new SessionError('EXPIRED', 'Session was idle too long.');
    return s;
  }

  /** Validate an access token and record activity. Throws SessionError when it cannot be used. */
  async authenticate(accessToken: string): Promise<SessionClaims> {
    const rec = await this.store.getAccess(sha256(accessToken));
    if (!rec) throw new SessionError('INVALID_TOKEN', 'Unknown token.');
    if (this.now().getTime() >= Date.parse(rec.expiresAt)) throw new SessionError('EXPIRED', 'Access token expired.');
    const s = await this.liveSession(rec.sessionId);
    await this.store.updateSession(s.id, { lastActivityAt: this.iso() });
    return { sessionId: s.id, userId: s.userId, tenantId: s.tenantId, deviceId: s.deviceId, sessionClass: s.sessionClass, authAssurance: s.authAssurance, stepUpAt: s.stepUpAt ?? undefined };
  }

  /** Exchange a refresh token for a new pair. Reuse of a spent token revokes the whole session. */
  async refresh(refreshToken: string, deviceId: string): Promise<IssuedTokens> {
    const hash = sha256(refreshToken);
    const rec = await this.store.getRefresh(hash);
    if (!rec) throw new SessionError('INVALID_TOKEN', 'Unknown token.');
    if (rec.usedAt !== null) {
      await this.revoke(rec.sessionId, 'refresh_token_reuse');
      throw new SessionError('REUSE_DETECTED', 'A spent refresh token was presented; the session was revoked.');
    }
    if (this.now().getTime() >= Date.parse(rec.expiresAt)) throw new SessionError('EXPIRED', 'Refresh token expired.');
    const s = await this.liveSession(rec.sessionId);
    if (s.deviceId !== deviceId) {
      await this.revoke(s.id, 'device_mismatch');
      throw new SessionError('DEVICE_MISMATCH', 'Token presented from a different device; the session was revoked.');
    }
    const won = await this.store.markRefreshUsed(hash, this.iso());
    if (!won) {
      await this.revoke(s.id, 'refresh_token_reuse');
      throw new SessionError('REUSE_DETECTED', 'Concurrent use of a refresh token; the session was revoked.');
    }
    await this.store.updateSession(s.id, { lastActivityAt: this.iso() });
    return this.issue({ ...s, lastActivityAt: this.iso() });
  }

  /** Record a fresh strong authentication. The caller (identity adapter) must have verified the proof. */
  async stepUp(sessionId: string, proof: StepUpProof): Promise<void> {
    const s = await this.liveSession(sessionId);
    const age = this.now().getTime() - Date.parse(proof.verifiedAt);
    if (!Number.isFinite(age) || age < 0 || age > PROOF_MAX_AGE_MS) throw new SessionError('BAD_PROOF', 'Step-up proof is not fresh.');
    await this.store.updateSession(s.id, { stepUpAt: proof.verifiedAt, authAssurance: 'strong' });
  }

  async revoke(sessionId: string, reason = 'logout'): Promise<void> {
    await this.store.updateSession(sessionId, { revokedAt: this.iso(), revokedReason: reason });
  }

  async revokeAllForUser(userId: string, reason = 'admin_revoke'): Promise<number> {
    const list = (await this.store.listSessionsForUser(userId)).filter((s) => s.revokedAt === null);
    for (const s of list) await this.revoke(s.id, reason);
    return list.length;
  }
}

/** Build the policy subject from a validated session and the user's directory data. */
export function subjectFromSession(claims: SessionClaims, directory: { roles: readonly Role[]; deviceTrusted: boolean; synthetic: boolean }): Subject {
  return {
    userId: claims.userId, tenantId: claims.tenantId, roles: directory.roles, authAssurance: claims.authAssurance,
    stepUpAt: claims.stepUpAt, deviceTrusted: directory.deviceTrusted, synthetic: directory.synthetic,
  };
}
