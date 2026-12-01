import { ROLES, type Role } from '@care-pathway/policy';
import type { Pool } from 'pg';
import { withTenant, type DataMode } from './db.js';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export interface DirectoryUser { readonly id: string; readonly displayName: string; readonly synthetic: boolean }

/** Users and their roles, per tenant, under row-level security. */
export class PostgresDirectory {
  constructor(private readonly pool: Pool, private readonly dataMode: DataMode, private readonly appRole?: string) {}
  private ctx(tenantId: string) { return { tenantId, dataMode: this.dataMode, appRole: this.appRole }; }

  async getUser(tenantId: string, userId: string): Promise<DirectoryUser | null> {
    if (!UUID.test(userId)) return null;
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<{ id: string; display_name: string; synthetic: boolean }>('SELECT id, display_name, synthetic FROM cp.app_user WHERE id = $1', [userId]));
    const u = r.rows[0];
    return u ? { id: u.id, displayName: u.display_name, synthetic: u.synthetic } : null;
  }

  async rolesFor(tenantId: string, userId: string): Promise<Role[]> {
    if (!UUID.test(userId)) return [];
    const r = await withTenant(this.pool, this.ctx(tenantId), (c) => c.query<{ role: Role }>('SELECT role FROM cp.role_assignment WHERE user_id = $1 AND revoked_at IS NULL ORDER BY role', [userId]));
    return r.rows.map((x) => x.role);
  }

  /** Grant (or re-grant) a role. The policy decision happens before this is called; this only records it. */
  async grantRole(tenantId: string, input: { userId: string; role: Role; grantedBy: string }): Promise<void> {
    if (!(ROLES as readonly string[]).includes(input.role)) throw new Error('unknown role');
    if (!UUID.test(input.userId) || !UUID.test(input.grantedBy)) throw new Error('user ids must be UUIDs');
    await withTenant(this.pool, this.ctx(tenantId), (c) => c.query(
      `INSERT INTO cp.role_assignment (tenant_id, user_id, role, granted_by) VALUES ($1,$2,$3,$4)
       ON CONFLICT (tenant_id, user_id, role) DO UPDATE SET revoked_at = NULL, granted_by = EXCLUDED.granted_by, granted_at = now()`,
      [tenantId, input.userId, input.role, input.grantedBy],
    ));
  }
}
