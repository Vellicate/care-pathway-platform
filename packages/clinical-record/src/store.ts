import type { EventRequest, PatientEvent } from './types.js';

/**
 * Persistence port for the clinical record. Implementations must keep history append-only, serialise appends per
 * patient so the hash chain cannot fork, and run inside the tenant's row-level-security context.
 */
export interface RecordStore {
  /** Registers a patient: the registry row, the first history event, and a care relationship for the registering user. */
  registerPatient(tenantId: string, recordedBy: string, payload: unknown): Promise<{ patientId: string; event: PatientEvent }>;
  /** Plans (applying every rule) and appends one event. Refuses to extend a history that no longer verifies. */
  append(tenantId: string, patientId: string, recordedBy: string, request: EventRequest): Promise<PatientEvent>;
  history(tenantId: string, patientId: string): Promise<PatientEvent[]>;
  hasCareRelationship(tenantId: string, userId: string, patientId: string): Promise<boolean>;
  listPatientsFor(tenantId: string, userId: string): Promise<{ patientId: string; label: string }[]>;
}
