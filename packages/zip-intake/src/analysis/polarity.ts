import type { CanonicalElement } from '../canonical/types.js';
import type { PolarityDeclaration } from './manifest.js';

/**
 * The polarity line (ZIP-10, decision D78). Beside each Yes/No question the author writes, in plain words, what Yes means:
 *   "Yes means normal: capillary refill under 2 seconds"      "Yes means abnormal: a seizure within a week"
 *   "Yes means capillary refill under 2 seconds (normal)"
 * The line may follow the question in the same paragraph, sit in the paragraph directly after it, or directly before it. The
 * importer READS it; it never decides what is normal. A line that says neither "normal" nor "abnormal" is read as plain words only.
 */
export type Polarity = 'normal' | 'abnormal' | 'unstated';
export interface PolarityLine { readonly meaning: string; readonly polarity: Polarity; readonly text: string }

const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const SEP = '[:\\-\\u2013\\u2014,;.]';
const LEAD = new RegExp(`^yes\\s+means\\s*${SEP}?\\s*(normal|abnormal)\\b\\s*${SEP}?\\s*(.*)$`, 'i');
const TRAIL = /^yes\s+means\s*[:\-\u2013\u2014]?\s*(.+?)\s*[(\[]\s*(normal|abnormal)\s*[)\]]\s*\.?$/i;
const PLAIN = /^yes\s+means\b\s*[:\-\u2013\u2014]?\s*(\S.*)$/i;

/** A whole paragraph that is a polarity line, or null. */
export function parsePolarityLine(text: string): PolarityLine | null {
  const t = clean(text);
  const lead = LEAD.exec(t);
  if (lead) return { meaning: lead[2]!.trim(), polarity: lead[1]!.toLowerCase() as Polarity, text: t };
  const trail = TRAIL.exec(t);
  if (trail) return { meaning: trail[1]!.trim(), polarity: trail[2]!.toLowerCase() as Polarity, text: t };
  const plain = PLAIN.exec(t);
  if (plain && /[\p{L}\p{N}]/u.test(plain[1]!)) return { meaning: plain[1]!.trim(), polarity: 'unstated', text: t };
  return null;
}

/** A question whose polarity line follows it in the same paragraph: the question text and the line, split. */
export function splitPolarity(text: string): { question: string; line: PolarityLine | null } {
  const t = clean(text);
  const m = /(^|[\s.;:?)\]])(yes\s+means\b.*)$/i.exec(t);
  if (!m || m.index === undefined) return { question: t, line: null };
  const line = parsePolarityLine(m[2]!);
  if (!line) return { question: t, line: null };
  return { question: t.slice(0, m.index + m[1]!.length).replace(/[\s.;:]+$/g, '').trim(), line };
}

export const isYesNo = (options: readonly string[]) => options.some((o) => /^yes\b/i.test(o)) && options.some((o) => /^no\b/i.test(o));

export interface PolarityField {
  /** Index of the dropdown in the document's elements. */
  readonly at: number;
  readonly question: string;
  readonly line: PolarityLine | null;
  readonly where: 'same' | 'next' | 'previous' | null;
  readonly manifest: PolarityDeclaration | null;
  /** What counts: the line when it says normal or abnormal, otherwise the manifest. */
  readonly effective: Polarity | 'none';
  /** The line and the manifest both say normal or abnormal, and they differ. */
  readonly disagree: boolean;
}
export interface PolarityRead {
  readonly fields: PolarityField[];
  /** Elements that are polarity-line paragraphs (to keep out of other detectors). */
  readonly lineElements: ReadonlySet<number>;
  /** Polarity lines that sit beside no Yes/No question. */
  readonly orphans: { at: number; text: string }[];
  /** Element index to the paragraph or label text with its polarity clause removed. */
  readonly stripped: ReadonlyMap<number, string>;
}

export function questionKey(label: string): string {
  return clean(label).toLowerCase().replace(/\s*([<>=\u2264\u2265])\s*/g, '$1').replace(/[\s?:.]+$/g, '');
}

export function readPolarity(els: readonly CanonicalElement[], manifest: readonly PolarityDeclaration[] = []): PolarityRead {
  const fields: PolarityField[] = []; const claimed = new Set<number>(); const stripped = new Map<number, string>();
  for (let i = 0; i < els.length; i++) {
    const el = els[i]!;
    if (el.type !== 'dropdown' || !isYesNo(el.options)) continue;
    let question = clean(el.label); let line: PolarityLine | null = null; let where: PolarityField['where'] = null;
    const sp = splitPolarity(el.label);
    if (sp.line) { question = sp.question; line = sp.line; where = 'same'; stripped.set(i, sp.question); if (els[i - 1]?.type === 'paragraph' && clean((els[i - 1] as { text: string }).text) === clean(el.label)) stripped.set(i - 1, sp.question); }
    if (!line) {
      const nx = els[i + 1];
      const l = nx?.type === 'paragraph' ? parsePolarityLine(nx.text) : null;
      if (l && !claimed.has(i + 1)) { line = l; where = 'next'; claimed.add(i + 1); }
    }
    if (!line) {
      let k = i - 1;
      const lab = els[k];
      if (lab?.type === 'paragraph' && clean(lab.text) === clean(el.label)) k = i - 2; // the question's own label paragraph is not a line
      const pv = k >= 0 ? els[k] : undefined;
      const l = pv?.type === 'paragraph' ? parsePolarityLine(pv.text) : null;
      if (l && !claimed.has(k)) { line = l; where = 'previous'; claimed.add(k); }
    }
    const decl = manifest.find((x) => questionKey(x.question) === questionKey(question)) ?? null;
    const lineSays = line && line.polarity !== 'unstated' ? line.polarity : null;
    const effective: PolarityField['effective'] = lineSays ?? decl?.yes ?? (line ? 'unstated' : 'none');
    fields.push({ at: i, question, line, where, manifest: decl, effective, disagree: lineSays !== null && decl !== null && lineSays !== decl.yes });
  }
  const orphans: PolarityRead['orphans'] = [];
  els.forEach((el, i) => { if (el.type === 'paragraph' && !claimed.has(i) && parsePolarityLine(el.text)) orphans.push({ at: i, text: clean(el.text) }); });
  const lineElements = new Set<number>([...claimed, ...orphans.map((o) => o.at)]);
  return { fields, lineElements, orphans, stripped };
}
