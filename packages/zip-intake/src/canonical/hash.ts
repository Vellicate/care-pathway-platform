import { createHash } from 'node:crypto';
import type { CanonicalElement } from './types.js';

/** Collapse all whitespace runs to one space and trim. */
export const norm = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** Percent-decode a link target safely, make separators uniform, normalise Unicode and case. For hashing and matching. */
export function normaliseTarget(t: string): string {
  let d = t;
  try { d = decodeURIComponent(t); } catch { /* keep as is */ }
  return norm(d.replace(/\\/g, '/').normalize('NFC')).toLowerCase();
}

/**
 * Content hash (DP-04 section 6): SHA-256 over a normalised serialisation of element types, text, option lists, field
 * kinds and link targets, IGNORING formatting, metadata, provenance and whitespace-only differences. Two files with the
 * same hash have the same content, whatever their bytes.
 */
export function contentHash(elements: readonly CanonicalElement[]): string {
  const rows = elements.map((e) => {
    switch (e.type) {
      case 'heading': return ['h', e.level, norm(e.text)];
      case 'paragraph': return ['p', norm(e.text)];
      case 'dropdown': return ['dd', norm(e.label), e.options.map(norm), e.defaultIndex];
      case 'laterality': return ['lat', norm(e.label), e.options.map(norm), e.defaultIndex];
      case 'text_field': return ['tf', norm(e.label), norm(e.defaultText)];
      case 'checkbox': return ['cb', norm(e.label), e.defaultChecked];
      case 'link': return ['l', e.class, normaliseTarget(e.target), norm(e.text)];
      case 'reference': return ['r', normaliseTarget(e.target), norm(e.text)];
      case 'table': return ['t', e.rows.map((r) => r.map(norm))];
      case 'image': return ['i', e.hash ?? 'external'];
    }
  });
  return createHash('sha256').update(JSON.stringify(rows), 'utf8').digest('hex');
}
