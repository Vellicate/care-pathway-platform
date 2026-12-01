import type { SessionRecord, SessionStore, TokenRecord } from '@care-pathway/sessions';
import type { Pool } from 'pg';
import { withTenant, type DataMode } from './db.js';

interface SessionRow {
  id: string; tenant_id: string; user_id: string; device_id: string; session_class: SessionRecord['sessionClass'];
  auth_assurance: SessionRecord['authAssurance']; device_trusted: boolean; step_up_at: Date | null; created_at: Date;
  last_activity_at: Date; absolute_expires_at: Date; revoked_at: Date | null; revoked_reason: string | null;
}
interface TokenRow { tenant_id: string; hash: string; session_id: string; expires_at: Date; used_at: Date | null }

const iso = (d: Date | null): string | null => (d ? d.toISOString() : null);
const toSession = (r: SessionRow): SessionRecord => ({
  id: r.id, tenantId: r.tenant_id, userId: r.user_id, deviceId: r.device_id, sessionClass: r.session_class, authAssurance: r.auth_assurance,
  deviceTrusted: r.device_trusted, stepUpAt: iso(r.step_up_at), createdAt: r.created_at.toISOString(), lastActivityAt: r.last_activity_at.toISOString(),
  absoluteExpiresAt: r.absolute_expires_at.toISOString(), revokedAt: iso(r.revoked_at), revokedReason: r.revoked_reason,
});
const toToken = (r: TokenRow): TokenRecord => ({ tenantId: r.tenant_id, hash: r.hash, sessionId: r.session_id, expiresAt: r.expires_at.toISOString(), usedAt: iso(r.used_at) });

const UPDATABLE: Readonly<Record<string, string>> = {
  authAssurance: 'auth_assurance', deviceTrusted: 'device_trusted', stepUpAt: 'step_up_at',
  lastActivityAt: 'last_activity_at', revokedAt: 'revoked_at', revokedReason: 'revoked_reason',
};

/** Durable session store. Every call runs in the tenant's row-level-security context. Tokens are stored as hashes only. */
export class PostgresSessionStore implements SessionStore {
  constructor(private readonly pool: Pool, private readonly dataMode: DataMode, private readonly appRole?: string) {}
  private ctx(tenantId: string) { return { tenantId, dataMode: this.dataMode, appRole: this.appRole }; }

  async putSession(s: SessionRecord): Promise<void> {
    await withTenant(this.pool, this.ctx(s.tenantId), (c) => c.query(
      `INSERT INTO cp.session (id, tenant_id, user_id, device_id, session_class, auth_assurance, device_trusted, step_up_at, created_at, last_activity_at, absolute_expires_at, revoked_at, revoked_reason)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
      [s.id, s.tenantId, s.userId, s.deviceId, s.sessionClass, s.authAssurance, s.deviceTrusted, s.stepUpAt, s.createdAt, s.lastActivityAt, s.absoluteExpiresAt, s.revokedAt, s.revokedReason],
    ));
  }

  async getSession(tenantId: string, id: string): Promise<SessionRecord | null> {
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<SessionRow>('SELECT * FROM cp.session WHERE id = $1', [id]));
    return r.rows[0] ? toSession(r.rows[0]) : null;
  }

  async updateSession(tenantId: string, id: string, patch: Partial<Omit<SessionRecord, 'id' | 'tenantId'>>): Promise<void> {
    const sets: string[] = []; const values: unknown[] = [id];
    for (const [k, v] of Object.entries(patch)) {
      const col = UPDATABLE[k];
      if (!col) throw new Error(`session field "${k}" cannot be updated`);
      values.push(v); sets.push(`${col} = $${values.length}`);
    }
    if (sets.length === 0) return;
    await withTenant(this.pool, this.ctx(tenantId), (c) => c.query(`UPDATE cp.session SET ${sets.join(', ')} WHERE id = $1`, values));
  }

  private async putToken(t: TokenRecord, kind: 'access' | 'refresh'): Promise<void> {
    await withTenant(this.pool, this.ctx(t.tenantId), (c) => c.query(
      'INSERT INTO cp.session_token (tenant_id, hash, session_id, kind, expires_at, used_at) VALUES ($1,$2,$3,$4,$5,$6)',
      [t.tenantId, t.hash, t.sessionId, kind, t.expiresAt, t.usedAt],
    ));
  }
  private async getToken(tenantId: string, hash: string, kind: 'access' | 'refresh'): Promise<TokenRecord | null> {
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<TokenRow>('SELECT * FROM cp.session_token WHERE hash = $1 AND kind = $2', [hash, kind]));
    return r.rows[0] ? toToken(r.rows[0]) : null;
  }

  putAccess(t: TokenRecord) { return this.putToken(t, 'access'); }
  getAccess(tenantId: string, hash: string) { return this.getToken(tenantId, hash, 'access'); }
  putRefresh(t: TokenRecord) { return this.putToken(t, 'refresh'); }
  getRefresh(tenantId: string, hash: string) { return this.getToken(tenantId, hash, 'refresh'); }

  /** Atomic: the update succeeds for exactly one caller. */
  async markRefreshUsed(tenantId: string, hash: string, at: string): Promise<boolean> {
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query("UPDATE cp.session_token SET used_at = $2 WHERE hash = $1 AND kind = 'refresh' AND used_at IS NULL", [hash, at]));
    return r.rowCount === 1;
  }

  async listSessionsForUser(tenantId: string, userId: string): Promise<SessionRecord[]> {
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<SessionRow>('SELECT * FROM cp.session WHERE user_id = $1', [userId]));
    return r.rows.map(toSession);
  }
}
