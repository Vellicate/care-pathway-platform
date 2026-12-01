import { randomUUID } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  GENESIS, RecordError, assertSyntheticLabel, deriveView, hashEvent, openEncounterId, planNextEvent, validatePayload, verifyHistory,
  type EventRequest, type PatientEvent,
} from '../src/index.js';

const PATIENT = 'a0000000-0000-4000-8000-0000000000c1';
const DOC = 'a0000000-0000-4000-8000-0000000000d1';

/** Append like the service does: plan, then build the next link of the chain. */
function append(history: PatientEvent[], req: EventRequest, at = '2026-12-02T10:00:00.000Z'): PatientEvent[] {
  const plan = planNextEvent(history, req);
  const base = {
    patientId: PATIENT, sequence: history.length, id: randomUUID(), kind: plan.kind, encounterId: plan.encounterId, recordedBy: DOC, recordedAt: at,
    payload: plan.payload, correctsEventId: plan.correctsEventId, previousHash: history.length ? history[history.length - 1]!.hash : GENESIS,
  };
  return [...history, { ...base, hash: hashEvent(base) }];
}
const code = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return e instanceof RecordError ? e.code : 'other'; } };
const registered = () => append([], { kind: 'patient.registered', payload: { label: 'Synthetic Patient 0001' } });
const withEncounter = () => append(registered(), { kind: 'encounter.opened', payload: { reason: 'Synthetic visit' } });

describe('payload validation', () => {
  it('accepts well-formed payloads and trims text', () => {
    expect(validatePayload('patient.registered', { label: '  Synthetic Patient 0001  ' })).toEqual({ label: 'Synthetic Patient 0001' });
    expect(validatePayload('encounter.closed', {})).toEqual({});
    expect(validatePayload('encounter.closed', { note: 'done' })).toEqual({ note: 'done' });
    expect(validatePayload('note.added', { text: 'Line one\nLine two' })).toEqual({ text: 'Line one\nLine two' });
  });
  it('refuses missing, empty, too long, non-text and unknown fields', () => {
    expect(code(() => validatePayload('patient.registered', {}))).toBe('INVALID_INPUT');
    expect(code(() => validatePayload('patient.registered', { label: '   ' }))).toBe('INVALID_INPUT');
    expect(code(() => validatePayload('patient.registered', { label: 'x'.repeat(121) }))).toBe('INVALID_INPUT');
    expect(code(() => validatePayload('note.added', { text: 'x'.repeat(2001) }))).toBe('INVALID_INPUT');
    expect(code(() => validatePayload('note.added', { text: 42 }))).toBe('INVALID_INPUT');
    expect(code(() => validatePayload('note.added', { text: 'ok', extra: 'sneaky' }))).toBe('INVALID_INPUT');
  });
  it('refuses non-objects and control characters', () => {
    for (const bad of [null, 'text', 5, [], [{ text: 'a' }]]) expect(code(() => validatePayload('note.added', bad))).toBe('INVALID_INPUT');
    expect(code(() => validatePayload('note.added', { text: 'bad\u0000char' }))).toBe('INVALID_INPUT');
    expect(code(() => validatePayload('note.added', { text: 'esc\u001b[31m' }))).toBe('INVALID_INPUT');
  });
  it('keeps synthetic environments synthetic: labels must start with "Synthetic "', () => {
    expect(code(() => assertSyntheticLabel('Synthetic Patient 7'))).toBe('ok');
    expect(code(() => assertSyntheticLabel('Real Person'))).toBe('NOT_SYNTHETIC');
    expect(code(() => assertSyntheticLabel('synthetic lowercase'))).toBe('NOT_SYNTHETIC');
  });
});

describe('what may be appended', () => {
  it('registers a patient exactly once, and first', () => {
    expect(code(() => append(registered(), { kind: 'patient.registered', payload: { label: 'Synthetic Again' } }))).toBe('RULE_VIOLATION');
    expect(code(() => append([], { kind: 'encounter.opened', payload: { reason: 'x' } }))).toBe('RULE_VIOLATION');
    expect(code(() => append([], { kind: 'note.added', encounterId: randomUUID(), payload: { text: 'x' } }))).toBe('RULE_VIOLATION');
  });
  it('allows one open encounter at a time', () => {
    expect(code(() => append(withEncounter(), { kind: 'encounter.opened', payload: { reason: 'second' } }))).toBe('RULE_VIOLATION');
  });
  it('accepts notes only in the open encounter, and refuses a wrong or missing encounter', () => {
    const h = withEncounter();
    const enc = openEncounterId(h)!;
    expect(code(() => append(h, { kind: 'note.added', encounterId: enc, payload: { text: 'ok' } }))).toBe('ok');
    expect(code(() => append(h, { kind: 'note.added', encounterId: randomUUID(), payload: { text: 'x' } }))).toBe('RULE_VIOLATION');
    expect(code(() => append(registered(), { kind: 'note.added', encounterId: enc, payload: { text: 'x' } }))).toBe('RULE_VIOLATION');
  });
  it('closes only the open encounter, and a closed encounter takes no more notes but a new one can open', () => {
    let h = withEncounter();
    const enc = openEncounterId(h)!;
    expect(code(() => append(h, { kind: 'encounter.closed', encounterId: randomUUID(), payload: {} }))).toBe('RULE_VIOLATION');
    h = append(h, { kind: 'encounter.closed', encounterId: enc, payload: {} });
    expect(openEncounterId(h)).toBeNull();
    expect(code(() => append(h, { kind: 'note.added', encounterId: enc, payload: { text: 'late' } }))).toBe('RULE_VIOLATION');
    expect(code(() => append(h, { kind: 'encounter.closed', encounterId: enc, payload: {} }))).toBe('RULE_VIOLATION');
    expect(code(() => append(h, { kind: 'encounter.opened', payload: { reason: 'next visit' } }))).toBe('ok');
  });
  it('corrects a note by adding an event, never by editing, and even after the encounter closed', () => {
    let h = withEncounter();
    const enc = openEncounterId(h)!;
    h = append(h, { kind: 'note.added', encounterId: enc, payload: { text: 'wrong value' } });
    const note = h[h.length - 1]!;
    h = append(h, { kind: 'encounter.closed', encounterId: enc, payload: {} });
    h = append(h, { kind: 'correction.added', correctsEventId: note.id, payload: { text: 'right value' } });
    expect(note.payload['text']).toBe('wrong value'); // the original is untouched
    expect(h[h.length - 1]!.correctsEventId).toBe(note.id);
    expect(verifyHistory(h).ok).toBe(true);
  });
  it('refuses a correction of something that is not a note of this patient', () => {
    const h = withEncounter();
    expect(code(() => append(h, { kind: 'correction.added', correctsEventId: h[0]!.id, payload: { text: 'x' } }))).toBe('RULE_VIOLATION');
    expect(code(() => append(h, { kind: 'correction.added', correctsEventId: randomUUID(), payload: { text: 'x' } }))).toBe('RULE_VIOLATION');
  });
  it('rejects invalid payloads before checking state', () => {
    expect(code(() => append(withEncounter(), { kind: 'encounter.closed', encounterId: openEncounterId(withEncounter())!, payload: { evil: 1 } }))).toBe('INVALID_INPUT');
  });
});

describe('tamper evidence', () => {
  const build = () => {
    let h = withEncounter();
    const enc = openEncounterId(h)!;
    h = append(h, { kind: 'note.added', encounterId: enc, payload: { text: 'first' } });
    h = append(h, { kind: 'note.added', encounterId: enc, payload: { text: 'second' } });
    return h;
  };
  it('verifies an intact history', () => expect(verifyHistory(build())).toEqual({ ok: true, brokenAt: null, reason: null }));
  it('detects an edited payload, a removed event, a reorder, and a swapped author', () => {
    const h = build();
    const edited = h.map((e, i) => (i === 2 ? { ...e, payload: { text: 'changed' } } : e));
    expect(verifyHistory(edited).ok).toBe(false);
    expect(verifyHistory([h[0]!, h[2]!, h[3]!]).ok).toBe(false);
    expect(verifyHistory([h[0]!, h[2]!, h[1]!, h[3]!]).ok).toBe(false);
    expect(verifyHistory(h.map((e, i) => (i === 3 ? { ...e, recordedBy: 'a0000000-0000-4000-8000-0000000000ee' } : e))).ok).toBe(false);
  });
  it('detects a history that does not start with registration or mixes patients', () => {
    const h = build();
    expect(verifyHistory(h.slice(1)).ok).toBe(false);
    expect(verifyHistory(h.map((e, i) => (i === 1 ? { ...e, patientId: 'a0000000-0000-4000-8000-0000000000c2' } : e))).ok).toBe(false);
  });
  it('detects a correction that points at an unknown event, even when re-hashed', () => {
    const h = build();
    const forged = (() => {
      const base = { patientId: PATIENT, sequence: h.length, id: randomUUID(), kind: 'correction.added' as const, encounterId: null, recordedBy: DOC, recordedAt: '2026-12-02T11:00:00.000Z', payload: { text: 'x' }, correctsEventId: randomUUID(), previousHash: h[h.length - 1]!.hash };
      return { ...base, hash: hashEvent(base) };
    })();
    expect(verifyHistory([...h, forged]).reason).toMatch(/unknown or later/);
  });
  it('gives the same hash for the same content regardless of payload key order', () => {
    const base = { patientId: PATIENT, sequence: 0, id: 'x', kind: 'note.added' as const, encounterId: null, recordedBy: DOC, recordedAt: 't', correctsEventId: null, previousHash: GENESIS };
    expect(hashEvent({ ...base, payload: { a: '1', b: '2' } })).toBe(hashEvent({ ...base, payload: { b: '2', a: '1' } }));
  });
});

describe('readable view', () => {
  it('lists encounters and notes, keeping originals visible beside their corrections', () => {
    let h = withEncounter();
    const enc = openEncounterId(h)!;
    h = append(h, { kind: 'note.added', encounterId: enc, payload: { text: 'original' } });
    const noteId = h[h.length - 1]!.id;
    h = append(h, { kind: 'correction.added', correctsEventId: noteId, payload: { text: 'corrected' } });
    h = append(h, { kind: 'encounter.closed', encounterId: enc, payload: {} });
    const v = deriveView(h);
    expect(v.label).toBe('Synthetic Patient 0001');
    expect(v.encounters).toHaveLength(1);
    expect(v.encounters[0]!.closedAt).not.toBeNull();
    expect(v.encounters[0]!.notes[0]!.text).toBe('original');
    expect(v.encounters[0]!.notes[0]!.corrections.map((c) => c.text)).toEqual(['corrected']);
  });
});
