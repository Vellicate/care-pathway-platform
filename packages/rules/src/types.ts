/**
 * Structured rules (DP-04 section 7, HAZ-33). A rule is PLAIN DATA: it is never code, and nothing is ever run from the text of a
 * document. Its options come from the owner's document (the owner sets points, bands and golden cases, not new options), so a rule
 * stays traceable to its source. A version is immutable; a change is a new version; an approval is for one exact version (its hash).
 */
// Kept in step with the importer's list (packages/zip-intake): a rule does not depend on the importer.
export const POPULATIONS = ['adult', 'child', 'pregnancy', 'mixed', 'not_applicable'] as const;
export type Population = (typeof POPULATIONS)[number];

/**
 * Points may be null in a draft (the importer could not read them); a version with a null is never ready. An option the owner marks
 * "not an answer" (a prompt such as the first entry of a list, like "EYES") is kept so the rule stays traceable to the document, but it
 * can never be chosen and never counts.
 */
export interface ScoreOption { readonly id: string; readonly label: string; readonly points: number | null; readonly excluded?: true }
export interface ScoreComponent { readonly id: string; readonly label: string; readonly options: readonly ScoreOption[] }
export interface ScoreBand { readonly id: string; readonly from: number; readonly to: number; readonly label: string }
export interface ScoreDefinition {
  readonly kind: 'score';
  readonly name: string;
  readonly population: Population;
  readonly components: readonly ScoreComponent[];
  readonly bands: readonly ScoreBand[];
  /** Where it came from: the import and the candidate items the components were taken from. */
  readonly source?: { readonly importId: string; readonly candidateIds: readonly string[] };
}
/** A case the owner writes: these answers must give this total and this band. The owner's expectation, never filled in by the machine. */
export interface GoldenCase { readonly id: string; readonly label: string; readonly answers: Readonly<Record<string, string>>; readonly expectedTotal: number; readonly expectedBand: string | null }

export interface RuleVersion { readonly seq: number; readonly id: string; readonly ruleId: string; readonly version: number; readonly definition: ScoreDefinition; readonly golden: readonly GoldenCase[]; readonly hash: string; readonly note: string; readonly authoredBy: string; readonly createdAt: string }
export interface RuleReview { readonly seq: number; readonly id: string; readonly ruleId: string; readonly version: number; readonly hash: string; readonly decision: 'approve' | 'changes_requested'; readonly note: string; readonly reviewedBy: string; readonly createdAt: string }
export interface RuleRecord { readonly id: string; readonly kind: 'score'; readonly name: string; readonly createdBy: string; readonly createdAt: string; readonly versions: readonly RuleVersion[]; readonly reviews: readonly RuleReview[] }

export type RuleErrorCode = 'INVALID' | 'NOT_FOUND' | 'NOT_ALLOWED' | 'NOT_READY' | 'NOT_APPROVED' | 'GOLDEN_FAILED' | 'BAD_ANSWERS' | 'CONFLICT';
export class RuleError extends Error {
  constructor(readonly code: RuleErrorCode, message: string) { super(message); this.name = 'RuleError'; }
}
