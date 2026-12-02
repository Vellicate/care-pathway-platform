import type { CanonicalElement } from '../canonical/types.js';
import { fileKey, safeDecode } from './keys.js';

/**
 * Link resolution (DP-04 section 5, D36). NOTHING is ever followed: a link is matched only against the files of the upload.
 *  - a relative link that resolves inside the upload is accepted;
 *  - a relative link that does not, and any absolute or local-path link, gets PROPOSALS from the file name (exact name after
 *    normalisation; same library breaks a tie; several remaining candidates are listed and none is chosen);
 *  - no match is UNRESOLVED and blocks release unless it is a declared placeholder;
 *  - a link to the presentations index is navigation to the app's pathway list (D52); web addresses are references.
 * Every proposal is only a proposal: the author confirms each one.
 */
export type LinkOutcome = 'resolved' | 'proposed' | 'ambiguous' | 'unresolved' | 'placeholder' | 'navigation' | 'set_aside' | 'anchor_ok' | 'anchor_missing' | 'reference';

export interface LinkFinding {
  readonly from: string;
  readonly text: string;
  readonly target: string;
  readonly outcome: LinkOutcome;
  readonly to?: string;
  readonly candidates?: readonly string[];
  readonly basis?: 'path' | 'name' | 'name in the same library';
  readonly note?: string;
}
export interface SetAside { readonly pattern: RegExp; readonly reason: string }
export interface LinkDoc { readonly path: string; readonly group: string; readonly elements: readonly CanonicalElement[] }

export interface LinkReport {
  total: number;
  counts: Record<LinkOutcome, number>;
  /** Proposals the author must confirm, ambiguous links, unresolved links and declared placeholders (capped; see `truncated`). */
  toConfirm: LinkFinding[];
  ambiguous: LinkFinding[];
  unresolved: LinkFinding[];
  placeholders: LinkFinding[];
  unresolvedNames: { name: string; links: number }[];
  ambiguousNames: { name: string; candidates: string[] }[];
  /** Links that block release as they stand: unresolved (not declared placeholders) and anchors that point nowhere. */
  blockers: number;
  truncated: boolean;
}

const CAP = 400;
const OUTCOMES: LinkOutcome[] = ['resolved', 'proposed', 'ambiguous', 'unresolved', 'placeholder', 'navigation', 'set_aside', 'anchor_ok', 'anchor_missing', 'reference'];

function resolvePath(fromPath: string, target: string): string | null {
  const dir = fromPath.split('/').slice(0, -1);
  const out = [...dir];
  for (const seg of target.replace(/\\/g, '/').split('/')) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (out.length === 0) return null; out.pop(); } else out.push(seg);
  }
  return out.join('/');
}

export function resolveLinks(
  docs: readonly LinkDoc[],
  opts: { setAside: readonly SetAside[]; navigationKeys: readonly string[]; placeholderKeysByGroup: ReadonlyMap<string, ReadonlySet<string>> },
): LinkReport {
  const isAside = (p: string) => opts.setAside.some((s) => s.pattern.test(p));
  const live = docs.filter((d) => !isAside(d.path));
  const lower = (p: string) => p.normalize('NFC').toLowerCase();
  const pathIndex = new Map(live.map((d) => [lower(d.path), d.path]));
  const asideIndex = new Set(docs.filter((d) => isAside(d.path)).map((d) => lower(d.path)));
  const nameIndex = new Map<string, string[]>();
  for (const d of live) { const k = fileKey(d.path); nameIndex.set(k, [...(nameIndex.get(k) ?? []), d.path]); }
  const groupOf = new Map(live.map((d) => [d.path, d.group]));

  const counts = Object.fromEntries(OUTCOMES.map((o) => [o, 0])) as Record<LinkOutcome, number>;
  const rep: LinkReport = { total: 0, counts, toConfirm: [], ambiguous: [], unresolved: [], placeholders: [], unresolvedNames: [], ambiguousNames: [], blockers: 0, truncated: false };
  const unresolvedByName = new Map<string, { name: string; links: number }>();
  const ambiguousByName = new Map<string, { name: string; candidates: string[] }>();
  const push = (list: LinkFinding[], f: LinkFinding) => { if (list.length < CAP) list.push(f); else rep.truncated = true; };

  for (const d of live) {
    for (const el of d.elements) {
      if (el.type !== 'link' && el.type !== 'reference') continue;
      rep.total++;
      const text = el.text.slice(0, 120);
      const finish = (f: Omit<LinkFinding, 'from' | 'text' | 'target'>): void => {
        const finding: LinkFinding = { from: d.path, text, target: el.target, ...f };
        counts[f.outcome]++;
        if (f.outcome === 'proposed') push(rep.toConfirm, finding);
        else if (f.outcome === 'ambiguous') push(rep.ambiguous, finding);
        else if (f.outcome === 'unresolved') push(rep.unresolved, finding);
        else if (f.outcome === 'placeholder') push(rep.placeholders, finding);
      };

      if (el.type === 'reference') { counts.reference++; continue; } // a web address: recorded, never fetched
      if (el.class === 'anchor') { if (el.anchorExists === false) { rep.blockers++; counts.anchor_missing++; } else counts.anchor_ok++; continue; }

      const decoded = safeDecode(el.target).split('#')[0]!;
      const key = fileKey(decoded);
      if (opts.navigationKeys.includes(key)) { counts.navigation++; continue; }

      if (el.class === 'relative') {
        const p = resolvePath(d.path, decoded);
        if (p !== null) {
          const hit = pathIndex.get(lower(p));
          if (hit !== undefined) { finish({ outcome: 'resolved', to: hit, basis: 'path', ...(hit !== p ? { note: 'matched ignoring upper and lower case' } : {}) }); continue; }
          if (asideIndex.has(lower(p))) { finish({ outcome: 'set_aside', note: 'the target is set-aside material and is not imported' }); continue; }
        }
      }

      const group = groupOf.get(d.path) ?? '';
      if (opts.placeholderKeysByGroup.get(group)?.has(key)) { finish({ outcome: 'placeholder', note: 'declared not yet available' }); continue; }

      const all = nameIndex.get(key) ?? [];
      if (all.length === 1) { finish({ outcome: 'proposed', to: all[0]!, basis: 'name', ...(all[0] === d.path ? { note: 'the document links to its own file' } : {}) }); continue; }
      if (all.length > 1) {
        const sameLibrary = all.filter((c) => groupOf.get(c) === group);
        if (sameLibrary.length === 1) { finish({ outcome: 'proposed', to: sameLibrary[0]!, basis: 'name in the same library', ...(sameLibrary[0] === d.path ? { note: 'the document links to its own file' } : {}) }); continue; }
        finish({ outcome: 'ambiguous', candidates: all.slice(0, 8) });
        if (!ambiguousByName.has(key)) ambiguousByName.set(key, { name: decoded.split(/[\\/]/).pop() ?? decoded, candidates: all.slice(0, 8) });
        continue;
      }
      finish({ outcome: 'unresolved' });
      rep.blockers++;
      const u = unresolvedByName.get(key) ?? { name: decoded.split(/[\\/]/).pop() ?? decoded, links: 0 };
      u.links++;
      unresolvedByName.set(key, u);
    }
  }
  rep.unresolvedNames = [...unresolvedByName.values()].sort((a, b) => b.links - a.links || a.name.localeCompare(b.name));
  rep.ambiguousNames = [...ambiguousByName.values()].sort((a, b) => a.name.localeCompare(b.name));
  return rep;
}
