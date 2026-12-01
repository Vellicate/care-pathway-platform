/**
 * The clinical record shell: an append-only history per patient. Nothing here decides clinical content; it only
 * defines the structure of what was recorded, by whom and when, and makes the history tamper-evident.
 * Corrections are new events that point at the original; history is never edited or deleted.
 */
export const EVENT_KINDS = ['patient.registered', 'encounter.opened', 'encounter.closed', 'note.added', 'correction.added'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];

export interface PatientEvent {
  readonly patientId: string;
  readonly sequence: number;
  readonly id: string;
  readonly kind: EventKind;
  readonly encounterId: string | null;
  readonly recordedBy: string;
  /** ISO time; part of the hashed content. */
  readonly recordedAt: string;
  readonly payload: Readonly<Record<string, unknown>>;
  readonly correctsEventId: string | null;
  readonly previousHash: string;
  readonly hash: string;
}

export type EventRequest =
  | { readonly kind: 'patient.registered'; readonly payload: unknown }
  | { readonly kind: 'encounter.opened'; readonly payload: unknown }
  | { readonly kind: 'encounter.closed'; readonly encounterId: string; readonly payload: unknown }
  | { readonly kind: 'note.added'; readonly encounterId: string; readonly payload: unknown }
  | { readonly kind: 'correction.added'; readonly correctsEventId: string; readonly payload: unknown };

export class RecordError extends Error {
  constructor(readonly code: 'INVALID_INPUT' | 'RULE_VIOLATION' | 'NOT_SYNTHETIC', message: string) {
    super(message);
    this.name = 'RecordError';
  }
}
