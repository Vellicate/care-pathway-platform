import type { CanonicalElement } from '../canonical/types.js';
import { contentHash, norm } from '../canonical/hash.js';
import { fileKey } from './keys.js';

/**
 * Shared library and variants (DP-04 section 6, ADR-019). A section's identity is its package or library, its normalised
 * path and its CONTENT HASH; a file name alone never identifies content.
 *  - same name, same content, used in several places: REUSE;
 *  - same name, different content, same kind: a CONFLICT the owner must decide, with a proposed BASE and EXTENSIONS;
 *  - same name, different kind (an annotation drawing and a form): separate libraries, not a conflict;
 *  - different name, same content: a DUPLICATE to confirm.
 * Everything here is a proposal. Nothing is merged and nothing is chosen for the owner.
 */
export type SectionKind = 'form' | 'annotation' | 'text';
export interface FieldRef { readonly key: string; readonly label: string; readonly type: 'dropdown' | 'laterality' | 'text_field' | 'checkbox'; readonly options?: readonly string[] }
export interface SectionVersion { readonly contentHash: string; readonly files: readonly string[]; readonly packages: readonly string[]; readonly fields: number; readonly images: number; readonly paragraphs: number; readonly longLabels: number }
export interface ExtensionProposal {
  readonly contentHash: string;
  readonly suggestedName: string;
  readonly description: string;
  readonly usedIn: readonly string[];
  readonly adds: readonly FieldRef[];
  readonly removes: readonly FieldRef[];
  readonly changed: readonly { label: string; from: readonly string[]; to: readonly string[] }[];
  /** Paragraph text the version has and the base lacks (text that is only a field's own label is not counted). Guidance text shows up here. */
  readonly textAdds: readonly string[];
  readonly textRemoves: readonly string[];
  /** True when every field of the base is present, unchanged, in this version (a pure extension). */
  readonly containsBase: boolean;
  readonly similarity: number;
}
export interface VariantProposal { readonly baseHash: string; readonly basis: string; readonly baseUsedIn: readonly string[]; readonly extensions: readonly ExtensionProposal[] }
export interface SharedSection { readonly name: string; readonly kind: SectionKind; readonly classification: 'reuse' | 'conflict'; readonly versions: readonly SectionVersion[]; readonly variants?: VariantProposal; readonly note?: string }
export interface SeparateLibraries { readonly name: string; readonly kinds: readonly { kind: SectionKind; files: readonly string[] }[] }
export interface DuplicateGroup { readonly contentHash: string; readonly kind: SectionKind; readonly names: readonly string[]; readonly files: readonly string[] }
export interface LibraryReport {
  reuse: SharedSection[];
  conflicts: SharedSection[];
  separateLibraries: SeparateLibraries[];
  duplicates: DuplicateGroup[];
}
export interface LibraryDoc { readonly path: string; readonly group: string; readonly elements: readonly CanonicalElement[] }

const FIELD_TYPES = new Set(['dropdown', 'laterality', 'text_field', 'checkbox']);
const LONG_LABEL = 90;

function fieldsOf(els: readonly CanonicalElement[]): FieldRef[] {
  const seen = new Map<string, number>();
  const out: FieldRef[] = [];
  for (const e of els) {
    if (!FIELD_TYPES.has(e.type)) continue;
    const f = e as Extract<CanonicalElement, { type: 'dropdown' | 'laterality' | 'text_field' | 'checkbox' }>;
    const label = norm(f.label);
    const base = label.toLowerCase().replace(/[:\s]+$/, '');
    const n = (seen.get(base) ?? 0) + 1; seen.set(base, n);
    out.push({ key: n === 1 ? base : `${base} #${n}`, label, type: f.type, ...('options' in f ? { options: f.options.map(norm) } : {}) });
  }
  return out;
}
const sameField = (a: FieldRef, b: FieldRef) => a.type === b.type && JSON.stringify(a.options ?? null) === JSON.stringify(b.options ?? null);

interface Ver { hash: string; kind: SectionKind; docs: LibraryDoc[]; fields: FieldRef[]; images: number; paragraphs: number; texts: string[] }

function diff(base: Ver, v: Ver): Omit<ExtensionProposal, 'contentHash' | 'suggestedName' | 'description' | 'usedIn'> {
  const a = new Map(base.fields.map((f) => [f.key, f])); const b = new Map(v.fields.map((f) => [f.key, f]));
  const adds = v.fields.filter((f) => !a.has(f.key));
  const removes = base.fields.filter((f) => !b.has(f.key));
  const changed = base.fields.filter((f) => b.has(f.key) && !sameField(f, b.get(f.key)!)).map((f) => ({ label: f.label, from: f.options ?? [], to: b.get(f.key)!.options ?? [] }));
  const identical = base.fields.filter((f) => b.has(f.key) && sameField(f, b.get(f.key)!)).length;
  const extraText = (from: Ver, other: Ver) => {
    // A paragraph made only of the words of that version's own field labels is just the labels; anything else is real text.
    const words = new Set(from.fields.flatMap((f) => f.label.toLowerCase().split(/\s+/)));
    const otherTexts = new Set(other.texts.map((t) => t.toLowerCase()));
    return from.texts.filter((t) => !otherTexts.has(t.toLowerCase()) && !t.toLowerCase().split(/\s+/).every((w) => words.has(w))).slice(0, 5).map((t) => t.slice(0, 120));
  };
  const textAdds = extraText(v, base); const textRemoves = extraText(base, v);
  const union = new Set([...a.keys(), ...b.keys()]).size;
  return { adds, removes, changed, textAdds, textRemoves, containsBase: removes.length === 0 && changed.length === 0, similarity: union === 0 ? 1 : Math.round((identical / union) * 1000) / 1000 };
}

const list = (fs: readonly { label: string }[]) => fs.slice(0, 4).map((f) => f.label.slice(0, 30)).join(', ') + (fs.length > 4 ? `, and ${fs.length - 4} more` : '');
function describe(d: ReturnType<typeof diff>): string {
  const parts: string[] = [];
  if (d.adds.length) parts.push(`adds ${list(d.adds)}`);
  if (d.removes.length) parts.push(`removes ${list(d.removes)}`);
  if (d.changed.length) parts.push(`changes the options of ${list(d.changed)}`);
  if (d.textAdds.length) parts.push(`adds the text ${d.textAdds.slice(0, 2).map((t) => `"${t.slice(0, 80)}"`).join(' and ')}`);
  if (d.textRemoves.length) parts.push(`removes the text ${d.textRemoves.slice(0, 2).map((t) => `"${t.slice(0, 80)}"`).join(' and ')}`);
  return parts.length ? parts.join('; ') : 'the fields are the same; only formatting or the order of the text differs';
}

function propose(versions: Ver[]): VariantProposal {
  const used = (v: Ver) => new Set(v.docs.map((d) => d.group)).size;
  const containedInAll = versions.filter((c) => versions.every((o) => o === c || diff(c, o).containsBase));
  const pool = containedInAll.length > 0 ? containedInAll : versions;
  const firstPath = (v: Ver) => v.docs.map((d) => d.path).sort()[0]!;
  // Most widely used first; then the smaller one; then, to be predictable for a person reading the report, the first by file name.
  const base = [...pool].sort((x, y) => used(y) - used(x) || x.fields.length - y.fields.length || firstPath(x).localeCompare(firstPath(y)) || x.hash.localeCompare(y.hash))[0]!;
  const basis = containedInAll.length > 0
    ? 'every other version contains all of its fields unchanged, so it can be the base and the others pure extensions'
    : 'no version is contained in all the others, so the most widely used version is proposed as the base; some variants replace base fields';
  let n = 0;
  const extensions = versions.filter((v) => v !== base).map((v) => {
    const d = diff(base, v);
    return { contentHash: v.hash, suggestedName: d.adds.length === 1 && d.removes.length === 0 && d.changed.length === 0 ? d.adds[0]!.label : `variant ${++n}`, description: describe(d), usedIn: [...new Set(v.docs.map((x) => x.group))].sort(), ...d };
  }).sort((x, y) => y.usedIn.length - x.usedIn.length || x.contentHash.localeCompare(y.contentHash));
  return { baseHash: base.hash, basis, baseUsedIn: [...new Set(base.docs.map((x) => x.group))].sort(), extensions };
}

export function analyseLibrary(docs: readonly LibraryDoc[]): LibraryReport {
  const items = docs.map((d) => {
    const fields = fieldsOf(d.elements);
    const images = d.elements.filter((e) => e.type === 'image').length;
    const paragraphs = d.elements.filter((e) => e.type === 'paragraph' || e.type === 'heading').length;
    const kind: SectionKind = fields.length > 0 ? 'form' : images > 0 ? 'annotation' : 'text';
    const texts = d.elements.flatMap((e) => (e.type === 'paragraph' || e.type === 'heading' ? [norm(e.text)] : []));
    return { doc: d, name: fileKey(d.path), hash: contentHash(d.elements), kind, fields, images, paragraphs, texts };
  });

  const byName = new Map<string, typeof items>();
  for (const it of items) byName.set(it.name, [...(byName.get(it.name) ?? []), it]);

  const rep: LibraryReport = { reuse: [], conflicts: [], separateLibraries: [], duplicates: [] };
  const display = (its: typeof items) => (its[0]!.doc.path.split('/').pop() ?? its[0]!.name).replace(/\.docx$/i, '');
  for (const [, group] of [...byName].sort(([a], [b]) => a.localeCompare(b))) {
    const kinds = [...new Set(group.map((g) => g.kind))].sort();
    if (kinds.length > 1) rep.separateLibraries.push({ name: display(group), kinds: kinds.map((k) => ({ kind: k, files: group.filter((g) => g.kind === k).map((g) => g.doc.path).sort() })) });
    for (const kind of kinds) {
      const same = group.filter((g) => g.kind === kind);
      if (same.length < 2) continue;
      const byHash = new Map<string, Ver>();
      for (const g of same) {
        const v = byHash.get(g.hash) ?? { hash: g.hash, kind, docs: [], fields: g.fields, images: g.images, paragraphs: g.paragraphs, texts: g.texts };
        v.docs.push(g.doc); byHash.set(g.hash, v);
      }
      const versions = [...byHash.values()].sort((x, y) => new Set(y.docs.map((d) => d.group)).size - new Set(x.docs.map((d) => d.group)).size || y.docs.length - x.docs.length || x.hash.localeCompare(y.hash));
      const asVersion = (v: Ver): SectionVersion => ({ contentHash: v.hash, files: v.docs.map((d) => d.path).sort(), packages: [...new Set(v.docs.map((d) => d.group))].sort(), fields: v.fields.length, images: v.images, paragraphs: v.paragraphs, longLabels: v.fields.filter((f) => f.label.length > LONG_LABEL).length });
      const base = { name: display(same), kind, versions: versions.map(asVersion) };
      if (versions.length === 1) rep.reuse.push({ ...base, classification: 'reuse' });
      else if (kind === 'form') rep.conflicts.push({ ...base, classification: 'conflict', variants: propose(versions) });
      else rep.conflicts.push({ ...base, classification: 'conflict', note: kind === 'annotation' ? 'These are drawings; the owner compares the pictures.' : 'These documents have no fields to compare, so the owner compares the text.' });
    }
  }

  const byHash = new Map<string, typeof items>();
  for (const it of items) byHash.set(it.hash, [...(byHash.get(it.hash) ?? []), it]);
  for (const [hash, group] of [...byHash].sort(([a], [b]) => a.localeCompare(b))) {
    const names = [...new Set(group.map((g) => g.name))];
    if (names.length < 2) continue;
    rep.duplicates.push({ contentHash: hash, kind: group[0]!.kind, names: names.sort(), files: group.map((g) => g.doc.path).sort() });
  }
  rep.duplicates.sort((a, b) => a.names[0]!.localeCompare(b.names[0]!));
  return rep;
}
