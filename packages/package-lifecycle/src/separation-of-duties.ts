/**
 * Release rules for a package version (design pack DP-03 section 5, master prompt ZIP-11 and
 * section 22). Pure function: it never changes state, it only explains whether release is allowed.
 * Approvals count only for the exact package hash.
 */
export type ReviewRole = 'clinical_owner' | 'second_reviewer' | 'independent_safety_reviewer' | 'specialty_reviewer';

export interface Approval {
  readonly role: ReviewRole;
  readonly userId: string;
  readonly packageHash: string;
  readonly decision: 'approve' | 'reject';
  /** ISO timestamp; the latest decision per role and user counts. */
  readonly at: string;
}

export interface ReleaseContext {
  readonly packageHash: string;
  readonly uploaderId: string;
  readonly clinicalOwnerId: string;
  readonly approvals: readonly Approval[];
  readonly requiresIndependentSafetyReview: boolean;
  readonly requiredSpecialtyReviews: number;
  readonly openBlockers: number;
  /** Every package that shares a changed section has been re-reviewed. */
  readonly dependentSharedSectionsReReviewed: boolean;
  readonly placeholderCount: number;
  readonly placeholdersAcceptedByOwner: boolean;
  /** Qualification, competence, independence and conflict-of-interest evidence recorded (section 22). */
  readonly reviewerEvidenceRecorded: boolean;
}

export interface ReleaseDecision {
  readonly allowed: boolean;
  readonly reasons: readonly string[];
}

function currentDecisions(approvals: readonly Approval[], hash: string): Approval[] {
  const latest = new Map<string, Approval>();
  for (const a of approvals) {
    if (a.packageHash !== hash) continue; // stale approval for another version: ignored
    const key = `${a.role}|${a.userId}`;
    const prior = latest.get(key);
    if (!prior || prior.at <= a.at) latest.set(key, a);
  }
  return [...latest.values()];
}

export function canRelease(ctx: ReleaseContext): ReleaseDecision {
  const reasons: string[] = [];
  const decisions = currentDecisions(ctx.approvals, ctx.packageHash);
  const approvals = decisions.filter((d) => d.decision === 'approve');
  const approvedBy = (role: ReviewRole) => approvals.filter((a) => a.role === role).map((a) => a.userId);

  if (decisions.some((d) => d.decision === 'reject')) reasons.push('A reviewer has an outstanding rejection for this version.');
  if (approvals.some((a) => a.userId === ctx.uploaderId)) reasons.push('The uploader cannot approve their own package version.');

  const owners = approvedBy('clinical_owner').filter((u) => u === ctx.clinicalOwnerId);
  if (owners.length === 0) reasons.push('The clinical owner has not approved this exact version.');

  const second = approvedBy('second_reviewer').filter((u) => u !== ctx.clinicalOwnerId);
  if (second.length === 0) reasons.push('No second reviewer, different from the clinical owner, has approved this exact version.');

  if (ctx.requiresIndependentSafetyReview) {
    const taken = new Set([ctx.clinicalOwnerId, ...second]);
    const independent = approvedBy('independent_safety_reviewer').filter((u) => !taken.has(u));
    if (independent.length === 0) reasons.push('Independent clinical safety review is required from a third person, different from the clinical owner and the second reviewer.');
  }

  if (ctx.requiredSpecialtyReviews > 0) {
    const excluded = new Set([ctx.clinicalOwnerId, ctx.uploaderId]);
    const specialty = new Set(approvedBy('specialty_reviewer').filter((u) => !excluded.has(u)));
    if (specialty.size < ctx.requiredSpecialtyReviews) reasons.push(`${ctx.requiredSpecialtyReviews} specialty review(s) required; ${specialty.size} recorded.`);
  }

  if (ctx.openBlockers > 0) reasons.push(`${ctx.openBlockers} open blocker(s) in the import report.`);
  if (!ctx.dependentSharedSectionsReReviewed) reasons.push('Shared sections used by this package changed and dependants have not been re-reviewed.');
  if (ctx.placeholderCount > 0 && !ctx.placeholdersAcceptedByOwner) reasons.push('Placeholder links exist and the clinical owner has not accepted them for this release.');
  if (!ctx.reviewerEvidenceRecorded) reasons.push('Reviewer qualification, competence and independence evidence is not recorded.');

  return { allowed: reasons.length === 0, reasons };
}
