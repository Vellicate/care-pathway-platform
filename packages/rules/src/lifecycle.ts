import { coverageProblems, definitionProblems, evaluate, runGolden, type GoldenResult } from './score.js';
import { RuleError, type RuleRecord, type RuleReview, type RuleVersion, type ScoreBand } from './types.js';

/**
 * Where a rule stands. Derived, never stored: draft (something is missing or a golden case fails), ready (complete, waiting for the
 * second reviewer), changes_requested, or approved. An approval belongs to one version's hash, so a newer version starts again, and
 * the newest APPROVED version stays the one that is used until a newer one is approved.
 */
export type RuleState = 'draft' | 'ready' | 'changes_requested' | 'approved';
export interface RuleStatus {
  readonly latest: RuleVersion;
  readonly state: RuleState;
  /** What stops the latest version from being ready, in plain words. */
  readonly problems: readonly string[];
  readonly golden: readonly GoldenResult[];
  /** The review that stands for the latest version, if any. */
  readonly review: RuleReview | null;
  /** The newest version that is approved: the one the calculator uses. */
  readonly approved: RuleVersion | null;
}

/** The review that stands for a version: the latest one, and only if it was made on this exact content. */
export function standingReview(record: RuleRecord, v: RuleVersion): RuleReview | null {
  const mine = record.reviews.filter((r) => r.ruleId === v.ruleId && r.version === v.version && r.hash === v.hash);
  return mine.length === 0 ? null : mine.reduce((a, b) => (b.seq > a.seq ? b : a));
}

export function versionProblems(v: RuleVersion): { problems: string[]; golden: GoldenResult[] } {
  const golden = runGolden(v.definition, v.golden);
  const problems = [
    ...definitionProblems(v.definition),
    ...coverageProblems(v.definition, v.golden),
    ...golden.filter((g) => !g.pass).map((g) => `The golden case "${g.case.label}" fails: ${g.reason}.`),
  ];
  return { problems, golden };
}

export function describeRule(record: RuleRecord): RuleStatus {
  const latest = record.versions.reduce((a, b) => (b.version > a.version ? b : a));
  const { problems, golden } = versionProblems(latest);
  const review = standingReview(record, latest);
  const state: RuleState = problems.length > 0 ? 'draft' : review === null ? 'ready' : review.decision === 'approve' ? 'approved' : 'changes_requested';
  const approved = [...record.versions].sort((a, b) => b.version - a.version).find((v) => standingReview(record, v)?.decision === 'approve') ?? null;
  return { latest, state, problems, golden, review, approved };
}

/** May this person review this version? Only the newest version, only when ready, and never its author. */
export function assertReviewable(record: RuleRecord, version: number, reviewerId: string): RuleVersion {
  const v = record.versions.find((x) => x.version === version);
  if (!v) throw new RuleError('NOT_FOUND', 'There is no such version of this rule.');
  const status = describeRule(record);
  if (v.version !== status.latest.version) throw new RuleError('NOT_READY', 'Only the newest version can be reviewed.');
  if (status.problems.length > 0) throw new RuleError('NOT_READY', `This version is not ready for review: ${status.problems[0]}`);
  if (v.authoredBy === reviewerId) throw new RuleError('NOT_ALLOWED', 'The author of a version cannot review it.');
  return v;
}

export interface Evaluation { readonly ruleId: string; readonly name: string; readonly version: number; readonly hash: string; readonly population: string; readonly total: number; readonly band: Pick<ScoreBand, 'id' | 'label'> | null }
/**
 * The calculator. It refuses anything that is not approved, and it re-runs the golden cases of the approved version before it
 * answers, so a rule whose own tests no longer pass is never used.
 */
export function evaluateApproved(record: RuleRecord, answers: unknown): Evaluation {
  const { approved } = describeRule(record);
  if (!approved) throw new RuleError('NOT_APPROVED', 'This rule has no approved version, so it cannot be used.');
  const { problems } = versionProblems(approved);
  if (problems.length > 0) throw new RuleError('GOLDEN_FAILED', `The approved version no longer passes its own checks: ${problems[0]}`);
  const r = evaluate(approved.definition, answers);
  return { ruleId: record.id, name: record.name, version: approved.version, hash: approved.hash, population: approved.definition.population, total: r.total, band: r.band ? { id: r.band.id, label: r.band.label } : null };
}
