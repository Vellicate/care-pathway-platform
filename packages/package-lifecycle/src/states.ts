/**
 * Package lifecycle vocabulary (master prompt v4.6 section 20.6, the single vocabulary).
 * "imported" is a draft created by the importer. A released package is immutable: there is no
 * path back to draft or in_review from released; a change is a new version.
 */
export const PACKAGE_STATES = ['draft', 'imported', 'in_review', 'approved', 'released', 'suspended', 'withdrawn', 'retired'] as const;
export type PackageState = (typeof PACKAGE_STATES)[number];

const TRANSITIONS: Readonly<Record<PackageState, readonly PackageState[]>> = {
  draft: ['in_review', 'retired'],
  imported: ['draft', 'in_review', 'retired'],
  in_review: ['draft', 'approved'],
  approved: ['released', 'in_review'],
  released: ['suspended', 'withdrawn'],
  suspended: ['released', 'withdrawn'],
  withdrawn: ['retired'],
  retired: [],
};

export function allowedTransitions(from: PackageState): readonly PackageState[] {
  return TRANSITIONS[from];
}

export function canTransition(from: PackageState, to: PackageState): boolean {
  return TRANSITIONS[from].includes(to);
}

export class IllegalTransitionError extends Error {
  constructor(readonly from: PackageState, readonly to: PackageState) {
    super(`Illegal package transition: ${from} to ${to}.`);
    this.name = 'IllegalTransitionError';
  }
}
