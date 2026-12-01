import type { SessionRecord, SessionStore, TokenRecord } from './types.js';

export class InMemorySessionStore implements SessionStore {
  private sessions = new Map<string, SessionRecord>();
  private access = new Map<string, TokenRecord>();
  private refresh = new Map<string, TokenRecord>();

  private key(tenantId: string, id: string) { return `${tenantId}|${id}`; }

  async putSession(s: SessionRecord) { this.sessions.set(this.key(s.tenantId, s.id), s); }
  async getSession(tenantId: string, id: string) { return this.sessions.get(this.key(tenantId, id)) ?? null; }
  async updateSession(tenantId: string, id: string, patch: Partial<Omit<SessionRecord, 'id' | 'tenantId'>>) {
    const cur = this.sessions.get(this.key(tenantId, id));
    if (cur) this.sessions.set(this.key(tenantId, id), { ...cur, ...patch });
  }
  async putAccess(t: TokenRecord) { this.access.set(this.key(t.tenantId, t.hash), t); }
  async getAccess(tenantId: string, hash: string) { return this.access.get(this.key(tenantId, hash)) ?? null; }
  async putRefresh(t: TokenRecord) { this.refresh.set(this.key(t.tenantId, t.hash), t); }
  async getRefresh(tenantId: string, hash: string) { return this.refresh.get(this.key(tenantId, hash)) ?? null; }
  async markRefreshUsed(tenantId: string, hash: string, at: string) {
    const k = this.key(tenantId, hash);
    const t = this.refresh.get(k);
    if (!t || t.usedAt !== null) return false;
    this.refresh.set(k, { ...t, usedAt: at });
    return true;
  }
  async listSessionsForUser(tenantId: string, userId: string) {
    return [...this.sessions.values()].filter((s) => s.tenantId === tenantId && s.userId === userId);
  }
}
