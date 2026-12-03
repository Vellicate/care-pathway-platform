import type { IntakeReport } from '@care-pathway/zip-intake';

/**
 * Stored imports (decision D68: PostgreSQL as the test tier's stand-in, behind these ports so the store can move).
 * An import job is IMMUTABLE: the checked upload and its report. What people decide about it is recorded separately,
 * append-only, with who and when; the latest decision on a subject stands and earlier ones stay in the history.
 */
export type DecisionKind = 'hub' | 'link' | 'conflict' | 'duplicate' | 'library' | 'candidate';
export const DECISION_KINDS: readonly DecisionKind[] = ['hub', 'link', 'conflict', 'duplicate', 'library', 'candidate'];

export interface ImportJob {
  readonly id: string;
  readonly tenantId: string;
  readonly uploadedBy: string;
  readonly uploadName: string;
  readonly sha256: string;
  readonly sizeBytes: number;
  readonly status: 'accepted' | 'refused';
  readonly importerVersion: string;
  readonly limitsProfile: string;
  /** True when the original bytes are kept (only for accepted uploads). */
  readonly objectStored: boolean;
  readonly report: IntakeReport;
  readonly createdAt: string;
}
export type NewImportJob = Omit<ImportJob, 'id' | 'tenantId' | 'createdAt'>;

export interface ImportDecision {
  readonly seq: number;
  readonly id: string;
  readonly importId: string;
  readonly kind: DecisionKind;
  readonly subject: string;
  readonly choice: Readonly<Record<string, unknown>>;
  readonly note: string;
  readonly decidedBy: string;
  readonly decidedAt: string;
}
export interface NewDecision { readonly importId: string; readonly kind: DecisionKind; readonly subject: string; readonly choice: Record<string, unknown>; readonly note: string; readonly decidedBy: string }

export class DecisionError extends Error {
  constructor(readonly code: 'INVALID' | 'UNKNOWN_SUBJECT' | 'NOT_ACCEPTED', message: string) {
    super(message);
    this.name = 'DecisionError';
  }
}
