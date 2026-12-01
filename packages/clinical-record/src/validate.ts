import { RecordError, type EventKind } from './types.js';

// Control characters other than newline and tab are refused (they can hide or corrupt text).
const CONTROL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/;

function text(obj: Record<string, unknown>, key: string, min: number, max: number, required = true): string | undefined {
  const v = obj[key];
  if (v === undefined) {
    if (required) throw new RecordError('INVALID_INPUT', `"${key}" is required.`);
    return undefined;
  }
  if (typeof v !== 'string') throw new RecordError('INVALID_INPUT', `"${key}" must be text.`);
  const t = v.trim();
  if (t.length < min || t.length > max) throw new RecordError('INVALID_INPUT', `"${key}" must be ${min} to ${max} characters.`);
  if (CONTROL.test(t)) throw new RecordError('INVALID_INPUT', `"${key}" contains characters that are not allowed.`);
  return t;
}

function onlyKeys(obj: Record<string, unknown>, allowed: readonly string[]): void {
  for (const k of Object.keys(obj)) if (!allowed.includes(k)) throw new RecordError('INVALID_INPUT', `Unknown field "${k}".`);
}

/** Strict, normalised payloads. Unknown fields are refused so nothing unvetted enters the history. */
export function validatePayload(kind: EventKind, payload: unknown): Record<string, string> {
  if (payload === null || typeof payload !== 'object' || Array.isArray(payload)) throw new RecordError('INVALID_INPUT', 'The payload must be an object.');
  const o = payload as Record<string, unknown>;
  switch (kind) {
    case 'patient.registered':
      onlyKeys(o, ['label']);
      return { label: text(o, 'label', 1, 120)! };
    case 'encounter.opened':
      onlyKeys(o, ['reason']);
      return { reason: text(o, 'reason', 1, 200)! };
    case 'encounter.closed': {
      onlyKeys(o, ['note']);
      const n = text(o, 'note', 1, 500, false);
      return n === undefined ? {} : { note: n };
    }
    case 'note.added':
      onlyKeys(o, ['text']);
      return { text: text(o, 'text', 1, 2000)! };
    case 'correction.added':
      onlyKeys(o, ['text']);
      return { text: text(o, 'text', 1, 2000)! };
  }
}

/** In synthetic environments a patient label must start with "Synthetic ", so a real name cannot be typed in by mistake. */
export function assertSyntheticLabel(label: string): void {
  if (!/^Synthetic /.test(label)) throw new RecordError('NOT_SYNTHETIC', 'In a synthetic environment a patient label must start with "Synthetic ".');
}
