import type { Assurance } from '@care-pathway/policy';

/**
 * Sessions and tokens (design pack DP-03 section 3).
 * Opaque tokens, stored only as SHA-256 hashes. Refresh tokens rotate on every use; reuse of an old
 * refresh token is treated as theft and revokes the whole session. Lifetimes below are PROPOSALS for
 * the security lead (decision D35) and are configurable.
 */
export type SessionClass = 'standard' | 'privileged';

export interface SessionTimeouts {
  readonly accessTtlSec: number;
  /** Maximum gap between uses of the session before it must be re-established. */
  readonly idleTtlSec: number;
  /** Hard limit from sign-in, regardless of activity. */
  readonly absoluteTtlSec: number;
}

export const DEFAULT_TIMEOUTS: Readonly<Record<SessionClass, SessionTimeouts>> = {
  standard: { accessTtlSec: 10 * 60, idleTtlSec: 30 * 60, absoluteTtlSec: 12 * 3600 },
  privileged: { accessTtlSec: 5 * 60, idleTtlSec: 10 * 60, absoluteTtlSec: 4 * 3600 },
};

export interface SessionRecord {
  readonly id: string;
  readonly userId: string;
  readonly tenantId: string;
  readonly deviceId: string;
  readonly sessionClass: SessionClass;
  readonly authAssurance: Assurance;
  /** Whether the device is a registered, trusted device. Device registration is not built yet; the test login sets it. */
  readonly deviceTrusted: boolean;
  readonly stepUpAt: string | null;
  readonly createdAt: string;
  readonly lastActivityAt: string;
  readonly absoluteExpiresAt: string;
  readonly revokedAt: string | null;
  readonly revokedReason: string | null;
}

export interface TokenRecord {
  readonly tenantId: string;
  readonly hash: string;
  readonly sessionId: string;
  readonly expiresAt: string;
  /** Refresh tokens only: set when the token has been exchanged. */
  readonly usedAt: string | null;
}

export interface SessionClaims {
  readonly sessionId: string;
  readonly userId: string;
  readonly tenantId: string;
  readonly deviceId: string;
  readonly sessionClass: SessionClass;
  readonly authAssurance: Assurance;
  readonly deviceTrusted: boolean;
  readonly stepUpAt: string | undefined;
}

export interface IssuedTokens {
  readonly tenantId: string;
  readonly sessionId: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessExpiresAt: string;
}

/**
 * Persistence port. Every lookup names the tenant, because the database isolates tenants by row-level security
 * and cannot find a row without its tenant. The first implementation is in memory; PostgreSQL has its own.
 */
export interface SessionStore {
  putSession(s: SessionRecord): Promise<void>;
  getSession(tenantId: string, id: string): Promise<SessionRecord | null>;
  updateSession(tenantId: string, id: string, patch: Partial<Omit<SessionRecord, 'id' | 'tenantId'>>): Promise<void>;
  putAccess(t: TokenRecord): Promise<void>;
  getAccess(tenantId: string, hash: string): Promise<TokenRecord | null>;
  putRefresh(t: TokenRecord): Promise<void>;
  getRefresh(tenantId: string, hash: string): Promise<TokenRecord | null>;
  /** Atomic compare-and-set: marks the refresh token used only if it is not already used. Returns whether it won. */
  markRefreshUsed(tenantId: string, hash: string, at: string): Promise<boolean>;
  listSessionsForUser(tenantId: string, userId: string): Promise<SessionRecord[]>;
}

export class SessionError extends Error {
  constructor(readonly code: 'INVALID_TOKEN' | 'EXPIRED' | 'REVOKED' | 'REUSE_DETECTED' | 'DEVICE_MISMATCH' | 'BAD_PROOF', message: string) {
    super(message);
    this.name = 'SessionError';
  }
}

const TENANT_PREFIX = /^[A-Za-z0-9-]{1,64}$/;

/** A token is "<tenantId>.<random>". The tenant id is not secret; it only says where to look. */
export function tenantOfToken(token: string): string | null {
  const i = token.indexOf('.');
  if (i <= 0) return null;
  const t = token.slice(0, i);
  return TENANT_PREFIX.test(t) ? t : null;
}
