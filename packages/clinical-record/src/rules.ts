import { RecordError, type EventKind, type EventRequest, type PatientEvent } from './types.js';
import { validatePayload } from './validate.js';

export interface PlannedEvent {
  readonly kind: EventKind;
  readonly encounterId: string | null;
  readonly correctsEventId: string | null;
  readonly payload: Record<string, string>;
}

/** The encounter currently open for this patient, if any. */
export function openEncounterId(history: readonly PatientEvent[]): string | null {
  let open: string | null = null;
  for (const e of history) {
    if (e.kind === 'encounter.opened') open = e.id; // an encounter is identified by the id of its opening event
    if (e.kind === 'encounter.closed' && e.encounterId === open) open = null;
  }
  return open;
}

const violation = (m: string) => new RecordError('RULE_VIOLATION', m);

/**
 * Decide whether a request may be appended to this history, and return what to append. Pure: it never writes.
 * Rules: one open encounter at a time; notes only in the open encounter; closing only the open encounter; a correction
 * points at an existing note and never changes it; registration happens exactly once, first.
 */
export function planNextEvent(history: readonly PatientEvent[], req: EventRequest): PlannedEvent {
  const payload = validatePayload(req.kind, req.payload);
  const registered = history.length > 0;
  if (req.kind === 'patient.registered') {
    if (registered) throw violation('The patient is already registered.');
    return { kind: req.kind, encounterId: null, correctsEventId: null, payload };
  }
  if (!registered) throw violation('The patient is not registered.');
  const open = openEncounterId(history);
  switch (req.kind) {
    case 'encounter.opened':
      if (open !== null) throw violation('An encounter is already open for this patient.');
      return { kind: req.kind, encounterId: null, correctsEventId: null, payload };
    case 'encounter.closed':
      if (open === null || req.encounterId !== open) throw violation('That encounter is not the open encounter.');
      return { kind: req.kind, encounterId: open, correctsEventId: null, payload };
    case 'note.added':
      if (open === null || req.encounterId !== open) throw violation('Notes can only be added to the open encounter.');
      return { kind: req.kind, encounterId: open, correctsEventId: null, payload };
    case 'correction.added': {
      const target = history.find((e) => e.id === req.correctsEventId);
      if (!target) throw violation('The event to correct does not exist for this patient.');
      if (target.kind !== 'note.added') throw violation('Only notes can be corrected.');
      return { kind: req.kind, encounterId: target.encounterId, correctsEventId: target.id, payload };
    }
  }
}

export interface NoteView { readonly id: string; readonly recordedBy: string; readonly recordedAt: string; readonly text: string; readonly corrections: readonly { id: string; recordedBy: string; recordedAt: string; text: string }[] }
export interface EncounterView { readonly id: string; readonly reason: string; readonly openedAt: string; readonly closedAt: string | null; readonly notes: readonly NoteView[] }

/** A readable view of the history. Original notes stay visible; corrections are listed beside them. */
export function deriveView(history: readonly PatientEvent[]): { label: string | null; encounters: EncounterView[] } {
  const label = history[0]?.kind === 'patient.registered' ? String(history[0].payload['label'] ?? '') : null;
  const encounters = new Map<string, { id: string; reason: string; openedAt: string; closedAt: string | null; notes: Map<string, NoteView & { corrections: NoteView['corrections'][number][] }> }>();
  for (const e of history) {
    if (e.kind === 'encounter.opened') encounters.set(e.id, { id: e.id, reason: String(e.payload['reason'] ?? ''), openedAt: e.recordedAt, closedAt: null, notes: new Map() });
    const enc = e.encounterId ? encounters.get(e.encounterId) : undefined;
    if (!enc) continue;
    if (e.kind === 'encounter.closed') enc.closedAt = e.recordedAt;
    if (e.kind === 'note.added') enc.notes.set(e.id, { id: e.id, recordedBy: e.recordedBy, recordedAt: e.recordedAt, text: String(e.payload['text'] ?? ''), corrections: [] });
    if (e.kind === 'correction.added' && e.correctsEventId) enc.notes.get(e.correctsEventId)?.corrections.push({ id: e.id, recordedBy: e.recordedBy, recordedAt: e.recordedAt, text: String(e.payload['text'] ?? '') });
  }
  return { label, encounters: [...encounters.values()].map((x) => ({ id: x.id, reason: x.reason, openedAt: x.openedAt, closedAt: x.closedAt, notes: [...x.notes.values()] })) };
}
