import type { AuditEvent, AuditEventInput } from '@care-pathway/audit';
import type { RecordStore } from '@care-pathway/clinical-record';
import type { Role } from '@care-pathway/policy';
import type { SessionService } from '@care-pathway/sessions';

export interface DirectoryUser { readonly id: string; readonly displayName: string; readonly synthetic: boolean }

export interface Directory {
  getUser(tenantId: string, userId: string): Promise<DirectoryUser | null>;
  rolesFor(tenantId: string, userId: string): Promise<Role[]>;
  grantRole(tenantId: string, input: { userId: string; role: Role; grantedBy: string }): Promise<void>;
}

export interface TenantAudit {
  append(tenantId: string, input: AuditEventInput): Promise<AuditEvent>;
  /** The most recent events, newest last, and whether the tenant's whole chain still verifies. */
  recent(tenantId: string, limit: number): Promise<{ events: readonly AuditEvent[]; chainOk: boolean }>;
}

export interface ApiServices {
  readonly sessions: SessionService;
  readonly directory: Directory;
  readonly audit: TenantAudit;
  /** The clinical record shell (patients, encounters, append-only history). Without it the record routes answer 404. */
  readonly records?: RecordStore;
  /** Present only in synthetic test environments: enables the test login. */
  readonly testLoginSecret?: string;
}
