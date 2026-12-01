import type { Role } from '@care-pathway/policy';
import type { Pool } from 'pg';
import { withTenant } from './db.js';

/**
 * Obviously synthetic starting data for the test tier: two tenants and a handful of users (including a clinician and a nurse) with fixed ids, so the
 * seed can be repeated safely and tests can refer to them. Never real people. Synthetic mode only.
 */
export const SYNTHETIC_TENANT_A = 'a0000000-0000-4000-8000-000000000001';
export const SYNTHETIC_TENANT_B = 'b0000000-0000-4000-8000-000000000001';

export const SYNTHETIC_USERS: readonly { id: string; tenantId: string; name: string; role: Role }[] = [
  { id: 'a0000000-0000-4000-8000-0000000000a1', tenantId: SYNTHETIC_TENANT_A, name: 'Synthetic Administrator', role: 'administrator' },
  { id: 'a0000000-0000-4000-8000-0000000000a2', tenantId: SYNTHETIC_TENANT_A, name: 'Synthetic Author', role: 'author' },
  { id: 'a0000000-0000-4000-8000-0000000000a3', tenantId: SYNTHETIC_TENANT_A, name: 'Synthetic Clinical Owner', role: 'clinical_owner' },
  { id: 'a0000000-0000-4000-8000-0000000000a4', tenantId: SYNTHETIC_TENANT_A, name: 'Synthetic Second Reviewer', role: 'second_reviewer' },
  { id: 'a0000000-0000-4000-8000-0000000000a5', tenantId: SYNTHETIC_TENANT_A, name: 'Synthetic Safety Reviewer', role: 'independent_safety_reviewer' },
  { id: 'a0000000-0000-4000-8000-0000000000a6', tenantId: SYNTHETIC_TENANT_A, name: 'Synthetic Clinician', role: 'clinician' },
  { id: 'a0000000-0000-4000-8000-0000000000a7', tenantId: SYNTHETIC_TENANT_A, name: 'Synthetic Nurse', role: 'nurse' },
  { id: 'b0000000-0000-4000-8000-0000000000b1', tenantId: SYNTHETIC_TENANT_B, name: 'Synthetic Administrator B', role: 'administrator' },
];

const TENANTS = [{ id: SYNTHETIC_TENANT_A, name: 'Synthetic Hospital A' }, { id: SYNTHETIC_TENANT_B, name: 'Synthetic Hospital B' }];

/** Idempotent. Run as the application login so row-level security is exercised. */
export async function seedSynthetic(pool: Pool, appRole?: string): Promise<{ tenants: number; users: number }> {
  for (const t of TENANTS) {
    await withTenant(pool, { tenantId: t.id, dataMode: 'synthetic', appRole }, (c) =>
      c.query('INSERT INTO cp.tenant (id, name, synthetic) VALUES ($1, $2, true) ON CONFLICT (id) DO NOTHING', [t.id, t.name]));
  }
  for (const u of SYNTHETIC_USERS) {
    await withTenant(pool, { tenantId: u.tenantId, dataMode: 'synthetic', appRole }, async (c) => {
      await c.query('INSERT INTO cp.app_user (id, tenant_id, display_name, synthetic) VALUES ($1, $2, $3, true) ON CONFLICT (id) DO NOTHING', [u.id, u.tenantId, u.name]);
      await c.query('INSERT INTO cp.role_assignment (tenant_id, user_id, role) VALUES ($1, $2, $3) ON CONFLICT (tenant_id, user_id, role) DO NOTHING', [u.tenantId, u.id, u.role]);
    });
  }
  return { tenants: TENANTS.length, users: SYNTHETIC_USERS.length };
}
