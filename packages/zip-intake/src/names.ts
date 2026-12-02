import type { IntakeLimits } from './limits.js';

/** Why a name was refused or changed, in words an author can act on. */
export interface NameResult {
  readonly ok: boolean;
  readonly safe: string;
  readonly changed: boolean;
  readonly refusal?: 'PATH_ESCAPE' | 'PATH_TOO_LONG' | 'TOO_DEEP' | 'BAD_NAME';
  readonly changes: readonly string[];
}

// Characters that can hide the real name of a file: control characters and invisible direction/format marks.
const CONTROL = /[\u0000-\u001F\u007F-\u009F]/g;
const INVISIBLE = /[\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g;
const RESERVED = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])$/i;

/** A name made safe to show: control and direction marks are written out instead of acted on, and it is shortened. */
export function printable(name: string, max = 120): string {
  const s = name.replace(/[\u0000-\u001F\u007F-\u009F\u061C\u200B-\u200F\u202A-\u202E\u2060-\u2064\u2066-\u2069\uFEFF]/g, (c) => `\\u{${c.codePointAt(0)!.toString(16).toUpperCase()}}`);
  return s.length > max ? `${s.slice(0, max)}...` : s;
}

/**
 * Turn a stored entry name into a safe relative path, or refuse it. Backslashes count as separators (a hostile
 * archive can use them to escape), absolute paths, drive letters and ".." are refused, and risky characters are
 * replaced with a recorded change. The result is Unicode-normalised so look-alike duplicates can be found.
 */
export function checkName(raw: string, limits: IntakeLimits): NameResult {
  const changes: string[] = [];
  if (raw.includes('\u0000')) return { ok: false, safe: '', changed: false, refusal: 'BAD_NAME', changes };
  let name = raw.replace(/\\/g, '/');
  if (name !== raw) changes.push('backslashes treated as folder separators');
  name = name.normalize('NFC');
  if (name !== raw.replace(/\\/g, '/')) changes.push('Unicode normalised');
  if (name.startsWith('/') || /^[A-Za-z]:/.test(name)) return { ok: false, safe: '', changed: false, refusal: 'PATH_ESCAPE', changes };
  const out: string[] = [];
  for (const seg of name.split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') return { ok: false, safe: '', changed: false, refusal: 'PATH_ESCAPE', changes };
    let s = seg;
    const cleaned = s.replace(INVISIBLE, '').replace(CONTROL, '_');
    if (cleaned !== s) { changes.push('control or invisible characters removed or replaced'); s = cleaned; }
    const trimmed = s.replace(/[. ]+$/, '');
    if (trimmed !== s) { changes.push('trailing dots or spaces removed'); s = trimmed; }
    if (s === '') s = '_';
    if (RESERVED.test(s.split('.')[0]!)) { changes.push('reserved device name prefixed'); s = `_${s}`; }
    out.push(s);
  }
  const safe = out.join('/');
  if (safe === '') return { ok: false, safe: '', changed: false, refusal: 'BAD_NAME', changes };
  if (Math.max(raw.length, safe.length) > limits.maxPathLength) return { ok: false, safe, changed: false, refusal: 'PATH_TOO_LONG', changes };
  if (out.length - 1 > limits.maxDepth) return { ok: false, safe, changed: false, refusal: 'TOO_DEEP', changes };
  return { ok: true, safe, changed: changes.length > 0, changes: [...new Set(changes)] };
}

/** Key for finding duplicates that differ only by case or Unicode form. */
export const duplicateKey = (safe: string): string => safe.normalize('NFC').toLowerCase();
