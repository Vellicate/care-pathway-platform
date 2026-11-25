import type { SessionRecord, SessionStore, TokenRecord } from './types.js';

export class InMemorySessionStore implements SessionStore {
  private sessions = new Map<string, SessionRecord>();
  private access = new Map<string, TokenRecord>();
  private refresh = new Map<string, TokenRecord>();

  async putSession(s: SessionRecord) { this.sessions.set(s.id, s); }
  async getSession(id: string) { return this.sessions.get(id) ?? null; }
  async updateSession(id: string, patch: Partial<Omit<SessionRecord, 'id'>>) {
    const cur = this.sessions.get(id);
    if (cur) this.sessions.set(id, { ...cur, ...patch });
  }
  async putAccess(t: TokenRecord) { this.access.set(t.hash, t); }
  async getAccess(hash: string) { return this.access.get(hash) ?? null; }
  async putRefresh(t: TokenRecord) { this.refresh.set(t.hash, t); }
  async getRefresh(hash: string) { return this.refresh.get(hash) ?? null; }
  async markRefreshUsed(hash: string, at: string) {
    const t = this.refresh.get(hash);
    if (!t || t.usedAt !== null) return false;
    this.refresh.set(hash, { ...t, usedAt: at });
    return true;
  }
  async listSessionsForUser(userId: string) { return [...this.sessions.values()].filter((s) => s.userId === userId); }
}
