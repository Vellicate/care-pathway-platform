import { describe, expect, it } from 'vitest';
import {
  IllegalTransitionError, PACKAGE_STATES, ReleaseBlockedError, canRelease, canTransition, transitionPackage,
  type Approval, type ReleaseContext,
} from '../src/index.js';

const HASH = 'sha256:aaaa';
const ap = (role: Approval['role'], userId: string, over: Partial<Approval> = {}): Approval => ({ role, userId, packageHash: HASH, decision: 'approve', at: '2026-11-22T10:00:00Z', ...over });

const good: ReleaseContext = {
  packageHash: HASH, uploaderId: 'author-1', clinicalOwnerId: 'owner-1',
  approvals: [ap('clinical_owner', 'owner-1'), ap('second_reviewer', 'reviewer-2'), ap('independent_safety_reviewer', 'safety-3')],
  requiresIndependentSafetyReview: true, requiredSpecialtyReviews: 0, openBlockers: 0,
  dependentSharedSectionsReReviewed: true, placeholderCount: 0, placeholdersAcceptedByOwner: false, reviewerEvidenceRecorded: true,
};
const withCtx = (over: Partial<ReleaseContext>): ReleaseContext => ({ ...good, ...over });

describe('release rules (separation of duties)', () => {
  it('allows release when every rule is met', () => expect(canRelease(good)).toEqual({ allowed: true, reasons: [] }));

  it('blocks the uploader approving their own version', () => {
    const r = canRelease(withCtx({ approvals: [...good.approvals, ap('specialty_reviewer', 'author-1')] }));
    expect(r.allowed).toBe(false);
    expect(r.reasons.join(' ')).toMatch(/uploader cannot approve/);
  });

  it('blocks when the clinical owner is the only reviewer', () => {
    const r = canRelease(withCtx({ approvals: [ap('clinical_owner', 'owner-1')], requiresIndependentSafetyReview: false }));
    expect(r.reasons.join(' ')).toMatch(/second reviewer/);
  });

  it('does not accept the clinical owner as their own second reviewer', () => {
    const r = canRelease(withCtx({ approvals: [ap('clinical_owner', 'owner-1'), ap('second_reviewer', 'owner-1')], requiresIndependentSafetyReview: false }));
    expect(r.allowed).toBe(false);
  });

  it('requires the independent safety reviewer to be a third person', () => {
    const r = canRelease(withCtx({ approvals: [ap('clinical_owner', 'owner-1'), ap('second_reviewer', 'reviewer-2'), ap('independent_safety_reviewer', 'reviewer-2')] }));
    expect(r.reasons.join(' ')).toMatch(/third person/);
  });

  it('ignores approvals recorded against a different package hash', () => {
    const stale = good.approvals.map((a) => ({ ...a, packageHash: 'sha256:old' }));
    const r = canRelease(withCtx({ approvals: stale }));
    expect(r.allowed).toBe(false);
    expect(r.reasons.join(' ')).toMatch(/clinical owner has not approved this exact version/);
  });

  it('lets the latest decision per reviewer win, so a later rejection blocks', () => {
    const r = canRelease(withCtx({ approvals: [...good.approvals, ap('second_reviewer', 'reviewer-2', { decision: 'reject', at: '2026-11-22T11:00:00Z' })] }));
    expect(r.allowed).toBe(false);
    expect(r.reasons.join(' ')).toMatch(/rejection/);
  });

  it('blocks on open blockers, unreviewed shared sections, unaccepted placeholders and missing evidence', () => {
    expect(canRelease(withCtx({ openBlockers: 2 })).allowed).toBe(false);
    expect(canRelease(withCtx({ dependentSharedSectionsReReviewed: false })).allowed).toBe(false);
    expect(canRelease(withCtx({ placeholderCount: 3, placeholdersAcceptedByOwner: false })).allowed).toBe(false);
    expect(canRelease(withCtx({ placeholderCount: 3, placeholdersAcceptedByOwner: true })).allowed).toBe(true);
    expect(canRelease(withCtx({ reviewerEvidenceRecorded: false })).allowed).toBe(false);
  });

  it('counts specialty reviewers, excluding the owner and the uploader', () => {
    const base = withCtx({ requiredSpecialtyReviews: 2 });
    expect(canRelease(base).allowed).toBe(false);
    const ok = withCtx({ requiredSpecialtyReviews: 2, approvals: [...good.approvals, ap('specialty_reviewer', 'spec-a'), ap('specialty_reviewer', 'spec-b')] });
    expect(canRelease(ok).allowed).toBe(true);
    const owner = withCtx({ requiredSpecialtyReviews: 1, approvals: [...good.approvals, ap('specialty_reviewer', 'owner-1')] });
    expect(canRelease(owner).allowed).toBe(false);
  });
});

describe('package lifecycle', () => {
  it('has the single vocabulary of eight states', () => expect(PACKAGE_STATES).toHaveLength(8));

  it('never allows a released package to return to draft or review (immutable)', () => {
    expect(canTransition('released', 'draft')).toBe(false);
    expect(canTransition('released', 'in_review')).toBe(false);
    expect(canTransition('released', 'approved')).toBe(false);
  });

  it('does not allow skipping review or reviving a withdrawn package', () => {
    expect(() => transitionPackage('in_review', 'released', good)).toThrow(IllegalTransitionError);
    expect(() => transitionPackage('draft', 'approved')).toThrow(IllegalTransitionError);
    expect(() => transitionPackage('withdrawn', 'released', good)).toThrow(IllegalTransitionError);
    expect(canTransition('retired', 'draft')).toBe(false);
  });

  it('re-checks release rules on every move to released, including after suspension', () => {
    expect(transitionPackage('approved', 'released', good)).toBe('released');
    expect(() => transitionPackage('approved', 'released')).toThrow(ReleaseBlockedError);
    expect(() => transitionPackage('suspended', 'released', withCtx({ openBlockers: 1 }))).toThrow(ReleaseBlockedError);
    expect(transitionPackage('suspended', 'released', good)).toBe('released');
  });

  it('allows the imported draft to go to review and a review to send changes back', () => {
    expect(transitionPackage('imported', 'in_review')).toBe('in_review');
    expect(transitionPackage('in_review', 'draft')).toBe('draft');
  });
});
