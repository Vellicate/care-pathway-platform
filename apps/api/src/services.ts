import type { AuditEvent, AuditEventInput } from '@care-pathway/audit';
import type { RecordStore } from '@care-pathway/clinical-record';
import type { Role } from '@care-pathway/policy';
import type { SessionService } from '@care-pathway/sessions';
import type { ImportStore, ObjectStore } from '@care-pathway/imports';
import type { RuleStore } from '@care-pathway/rules';
import type { IntakeOutcome } from '@care-pathway/zip-intake';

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
  /** The importer's safe intake (checks an uploaded ZIP in a sandbox). Without it the route answers 404. */
  readonly intake?: { readonly maxBytes: number; readonly profile: 'test' | 'production'; run(zip: Buffer, uploadName?: string): Promise<IntakeOutcome> };
  /** Stored imports and decisions (opt-in: ALLOW_PATHWAY_CONTENT_STORAGE). Without it the store routes answer 404; the dry-run check still works. */
  readonly imports?: { readonly store: ImportStore; readonly objects: ObjectStore };
  /** Structured rules (score rules, golden cases, second-reviewer approval). Opt-in with the stored imports they are made from. Without it the rule routes answer 404. */
  readonly rules?: RuleStore;
  /** Present only in synthetic test environments: enables the test login. */
  readonly testLoginSecret?: string;
}
