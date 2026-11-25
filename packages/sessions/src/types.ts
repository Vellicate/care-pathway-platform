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
  readonly stepUpAt: string | null;
  readonly createdAt: string;
  readonly lastActivityAt: string;
  readonly absoluteExpiresAt: string;
  readonly revokedAt: string | null;
  readonly revokedReason: string | null;
}

export interface TokenRecord {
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
  readonly stepUpAt: string | undefined;
}

export interface IssuedTokens {
  readonly sessionId: string;
  readonly accessToken: string;
  readonly refreshToken: string;
  readonly accessExpiresAt: string;
}

/** Persistence port. The first implementation is in memory; a PostgreSQL store follows with the adapter. */
export interface SessionStore {
  putSession(s: SessionRecord): Promise<void>;
  getSession(id: string): Promise<SessionRecord | null>;
  updateSession(id: string, patch: Partial<Omit<SessionRecord, 'id'>>): Promise<void>;
  putAccess(t: TokenRecord): Promise<void>;
  getAccess(hash: string): Promise<TokenRecord | null>;
  putRefresh(t: TokenRecord): Promise<void>;
  getRefresh(hash: string): Promise<TokenRecord | null>;
  /** Atomic compare-and-set: marks the refresh token used only if it is not already used. Returns whether it won. */
  markRefreshUsed(hash: string, at: string): Promise<boolean>;
  listSessionsForUser(userId: string): Promise<SessionRecord[]>;
}

export class SessionError extends Error {
  constructor(readonly code: 'INVALID_TOKEN' | 'EXPIRED' | 'REVOKED' | 'REUSE_DETECTED' | 'DEVICE_MISMATCH' | 'BAD_PROOF', message: string) {
    super(message);
    this.name = 'SessionError';
  }
}
