import type { ImportDecision, ImportJob, NewDecision, NewImportJob } from './types.js';

/** Content-addressed, immutable storage for the original upload. */
export interface ObjectStore {
  put(tenantId: string, bytes: Buffer): Promise<{ sha256: string; sizeBytes: number }>;
  get(tenantId: string, sha256: string): Promise<Buffer | null>;
}

export interface ImportStore {
  /** The job already recorded for the same bytes, importer version and limits, if any (identical bytes give the same report). */
  findExisting(tenantId: string, sha256: string, importerVersion: string, limitsProfile: string): Promise<ImportJob | null>;
  create(tenantId: string, job: NewImportJob): Promise<ImportJob>;
  get(tenantId: string, id: string): Promise<ImportJob | null>;
  list(tenantId: string, limit: number): Promise<ImportJob[]>;
  addDecision(tenantId: string, decision: NewDecision): Promise<ImportDecision>;
  decisions(tenantId: string, importId: string): Promise<ImportDecision[]>;
}
