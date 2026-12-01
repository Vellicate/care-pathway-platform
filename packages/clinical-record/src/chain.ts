import { createHash } from 'node:crypto';
import type { PatientEvent } from './types.js';

export const GENESIS = '0'.repeat(64);

function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== 'object') return JSON.stringify(v);
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(',')}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`).join(',')}}`;
}

export type UnhashedEvent = Omit<PatientEvent, 'hash'>;

export function hashEvent(e: UnhashedEvent): string {
  const content = canonicalJson([e.patientId, e.sequence, e.id, e.kind, e.encounterId, e.recordedBy, e.recordedAt, e.payload, e.correctsEventId, e.previousHash]);
  return createHash('sha256').update(content, 'utf8').digest('hex');
}

export interface HistoryCheck { readonly ok: boolean; readonly brokenAt: number | null; readonly reason: string | null }

/** Check a patient's whole history: order, links, content hashes, one patient, and that it starts with registration. */
export function verifyHistory(events: readonly PatientEvent[]): HistoryCheck {
  let previous = GENESIS;
  const ids = new Set<string>();
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    const fail = (reason: string): HistoryCheck => ({ ok: false, brokenAt: e.sequence, reason });
    if (e.sequence !== i) return fail('sequence gap or reorder');
    if (e.patientId !== events[0]!.patientId) return fail('events of more than one patient');
    if (i === 0 && e.kind !== 'patient.registered') return fail('history does not start with registration');
    if (i > 0 && e.kind === 'patient.registered') return fail('second registration');
    if (e.previousHash !== previous) return fail('previous hash does not match');
    const { hash, ...rest } = e;
    if (hashEvent(rest) !== hash) return fail('content does not match its hash');
    if (e.correctsEventId !== null && !ids.has(e.correctsEventId)) return fail('correction points at an unknown or later event');
    ids.add(e.id);
    previous = hash;
  }
  return { ok: true, brokenAt: null, reason: null };
}
