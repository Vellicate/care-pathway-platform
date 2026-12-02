import type { CanonicalElement } from '../canonical/types.js';
import { fileKey } from './keys.js';
import { detectHub, type HubDecision } from './hub.js';
import { findCandidates, questionKey, type CandidateReport } from './candidates.js';
import { analyseLibrary, type LibraryReport } from './library.js';
import { resolveLinks, type LinkReport, type SetAside } from './links.js';
import type { Manifest } from './manifest.js';

/** Material the owner has set aside: not imported, never used as a link target (D52: the presentations index). */
export const DEFAULT_SET_ASIDE: readonly SetAside[] = [
  { pattern: /(^|\/)presentations( copy)?\.docx$/i, reason: "The presentations index is set aside (decision D52); a link to it opens the app's pathway list instead." },
];
export const DEFAULT_NAVIGATION: readonly string[] = ['presentations'];

export interface AnalysedDocument { readonly path: string; readonly elements: readonly CanonicalElement[] }
export interface AnalysisOptions {
  /** Name to use for files at the top level of the ZIP (normally the ZIP's own name without ".zip"). */
  readonly uploadName?: string;
  /** Manifests found, keyed by the package (top-level folder) they sit in. */
  readonly manifests?: ReadonlyMap<string, Manifest>;
  readonly setAside?: readonly SetAside[];
  readonly navigationNames?: readonly string[];
}

export interface PackageAnalysis { readonly name: string; readonly documents: number; readonly documentPaths: readonly string[]; readonly hub: HubDecision; readonly manifestIssues: readonly string[]; readonly manifest: Manifest | null }
export interface AnalysisReport {
  packages: PackageAnalysis[];
  hubsNeedingConfirmation: number;
  setAside: { path: string; reason: string }[];
  links: LinkReport;
  /** Shared sections: reuse, conflicts with proposed base and extensions, separate libraries, duplicates. */
  library: LibraryReport;
  /** Stage 9: rules and calculations found in the text, listed as unapproved candidates (never run). Absent in reports stored by older importer versions. */
  candidates: CandidateReport;
}

export const groupOf = (path: string, uploadName?: string): string => {
  const i = path.indexOf('/');
  return i === -1 ? (uploadName?.trim() || 'upload') : path.slice(0, i);
};

/** Stages 6 and 7: propose a hub for each package and resolve every link, without following anything. */
export function analyseUpload(docs: readonly AnalysedDocument[], opts: AnalysisOptions = {}): AnalysisReport {
  const setAside = opts.setAside ?? DEFAULT_SET_ASIDE;
  const aside = (p: string) => setAside.find((s) => s.pattern.test(p));
  const grouped = new Map<string, AnalysedDocument[]>();
  const asideReport: { path: string; reason: string }[] = [];
  for (const d of docs) {
    const s = aside(d.path);
    if (s) { asideReport.push({ path: d.path, reason: s.reason }); continue; }
    const g = groupOf(d.path, opts.uploadName);
    grouped.set(g, [...(grouped.get(g) ?? []), d]);
  }
  const linkCount = (d: AnalysedDocument) => d.elements.filter((e) => e.type === 'link' || e.type === 'reference').length;

  const packages: PackageAnalysis[] = [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([name, ds]) => {
    const manifest = opts.manifests?.get(name);
    const hub = detectHub({ name, documents: ds.map((d) => ({ path: d.path, links: linkCount(d) })), ...(manifest?.hub ? { manifestHub: manifest.hub } : {}), ...(manifest?.kind ? { kind: manifest.kind } : {}) });
    const have = new Set(ds.map((d) => fileKey(d.path)));
    // A declared meaning of Yes that matches no question is probably a typo: say so.
    const questions = new Set(ds.flatMap((d) => d.elements.flatMap((e) => (e.type === 'dropdown' || e.type === 'laterality' || e.type === 'text_field' ? [questionKey(e.label)] : []))));
    const unmatched = (manifest?.polarity ?? []).filter((x) => !questions.has(questionKey(x.question))).slice(0, 20).map((x) => `The manifest says what "Yes" means for "${x.question.slice(0, 80)}", but no such question is in the package.`);
    const missing = (manifest?.sections ?? []).filter((x) => !have.has(fileKey(x))).slice(0, 20).map((x) => `The manifest lists "${x.slice(0, 80)}" as a section, but no such file is in the package.`);
    return { name, documents: ds.length, documentPaths: ds.map((d) => d.path).sort(), hub, manifestIssues: [...(manifest?.issues ?? []), ...missing, ...unmatched], manifest: manifest ?? null };
  });

  const placeholderKeysByGroup = new Map<string, Set<string>>();
  for (const [name, m] of opts.manifests ?? []) placeholderKeysByGroup.set(name, new Set(m.placeholders.map((p) => fileKey(p.target))));
  const links = resolveLinks(
    docs.map((d) => ({ path: d.path, group: groupOf(d.path, opts.uploadName), elements: d.elements })),
    { setAside, navigationKeys: (opts.navigationNames ?? DEFAULT_NAVIGATION).map(fileKey), placeholderKeysByGroup },
  );
  const live = docs.filter((d) => !aside(d.path)).map((d) => ({ path: d.path, group: groupOf(d.path, opts.uploadName), elements: d.elements }));
  return { packages, hubsNeedingConfirmation: packages.filter((p) => p.hub.needsConfirmation).length, setAside: asideReport, links, library: analyseLibrary(live), candidates: findCandidates(live.map((d) => ({ path: d.path, elements: d.elements })), { polarity: (path) => opts.manifests?.get(groupOf(path, opts.uploadName))?.polarity ?? [] }) };
}
