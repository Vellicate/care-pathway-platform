import { fileKey, looseKey, packageNameCandidates } from './keys.js';

/**
 * Hub detection (DP-04 section 2). Rule order: (1) a manifest that names the hub; (2) the document whose name matches the
 * package (case, punctuation and a trailing " copy" ignored); (3) the document with the most outbound links. A single
 * document is trivially the hub; a folder where no document links to another is a shared library and needs no hub (D62). If rule 3 decides, or rules 2 and 3 disagree, the AUTHOR MUST CONFIRM, and the report
 * shows the winner, the runner-up and the margin. Never silent.
 */
export interface HubCandidate { readonly path: string; readonly links: number }
export interface HubDecision {
  readonly package: string;
  readonly hub: string | null;
  readonly rule: 'manifest' | 'name' | 'only_document' | 'most_links' | 'library' | 'none';
  readonly needsConfirmation: boolean;
  readonly reason: string;
  readonly winner: HubCandidate | null;
  readonly runnerUp: HubCandidate | null;
  readonly margin: number | null;
}

const base = (p: string) => p.split('/').pop() ?? p;

export function detectHub(pkg: { name: string; documents: readonly HubCandidate[]; manifestHub?: string; kind?: 'pathway' | 'library' }): HubDecision {
  const docs = [...pkg.documents].sort((a, b) => b.links - a.links || a.path.localeCompare(b.path));
  const winner = docs[0] ?? null;
  const runnerUp = docs[1] ?? null;
  const margin = winner && runnerUp ? winner.links - runnerUp.links : null;
  const mk = (rule: HubDecision['rule'], hub: HubCandidate | null, needsConfirmation: boolean, reason: string): HubDecision =>
    ({ package: pkg.name, hub: hub?.path ?? null, rule, needsConfirmation, reason, winner, runnerUp, margin });

  if (docs.length === 0) return mk('none', null, false, 'This package has no Word files.');

  if (pkg.manifestHub) {
    const k = fileKey(pkg.manifestHub);
    const hit = docs.filter((d) => fileKey(base(d.path)) === k);
    if (hit.length === 1) return mk('manifest', hit[0]!, false, 'The manifest names this file as the hub.');
    // A manifest that points at nothing (or at an ambiguous name) is a mistake to surface, not something to guess around.
    const fallback = detectHub({ name: pkg.name, documents: pkg.documents, ...(pkg.kind ? { kind: pkg.kind } : {}) });
    return { ...fallback, needsConfirmation: true, reason: `The manifest names "${pkg.manifestHub}" as the hub, but ${hit.length === 0 ? 'no such file is in the package' : 'several files match'}. ${fallback.reason}` };
  }

  // Decision D69: a manifest may declare the folder a shared library, which needs no hub even when a document links to others.
  if (pkg.kind === 'library') return mk('library', null, false, 'The manifest declares this folder a shared library, so no hub is needed.');

  if (docs.length === 1) return mk('only_document', docs[0]!, false, 'The package has only one document, so it is the hub.');

  const names = packageNameCandidates(pkg.name).map(looseKey);
  const byName = docs.filter((d) => names.includes(looseKey(base(d.path))));
  const tied = winner !== null && runnerUp !== null && winner.links === runnerUp.links;

  if (byName.length === 1) {
    const named = byName[0]!;
    if (winner!.path === named.path && !tied) return mk('name', named, false, 'The document named like the package is also the one with the most links.');
    return mk('name', named, true, `The document named like the package is "${base(named.path)}" (${named.links} links), but "${base(winner!.path)}" has the most links (${winner!.links}). Please confirm.`);
  }
  if (byName.length > 1) return mk('most_links', winner, true, `Several documents are named like the package (${byName.map((d) => base(d.path)).join(', ')}), so the one with the most links is proposed. Please confirm.`);

  // Decision D62: a folder of independent sections (for example a set of checklists) is a shared library and needs no hub.
  if (winner!.links === 0) return mk('library', null, false, 'No document links to any other, so this folder is a shared library of independent sections and needs no hub.');
  if (tied) return mk('most_links', winner, true, `"${base(winner!.path)}" and "${base(runnerUp!.path)}" tie on links (${winner!.links}). Please choose the hub.`);
  return mk('most_links', winner, true, `No document is named like the package; "${base(winner!.path)}" has the most links (${winner!.links}; the next has ${runnerUp!.links}). Please confirm.`);
}
