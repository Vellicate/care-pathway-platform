import { canRelease, type ReleaseContext } from './separation-of-duties.js';
import { IllegalTransitionError, canTransition, type PackageState } from './states.js';

export class ReleaseBlockedError extends Error {
  constructor(readonly reasons: readonly string[]) {
    super(`Release blocked: ${reasons.join(' ')}`);
    this.name = 'ReleaseBlockedError';
  }
}

/**
 * Move a package to a new state. Moving to "released" always re-checks the release rules, so a
 * stale or missing approval cannot slip through a state change.
 */
export function transitionPackage(current: PackageState, target: PackageState, releaseContext?: ReleaseContext): PackageState {
  if (!canTransition(current, target)) throw new IllegalTransitionError(current, target);
  if (target === 'released') {
    if (!releaseContext) throw new ReleaseBlockedError(['No release context supplied.']);
    const decision = canRelease(releaseContext);
    if (!decision.allowed) throw new ReleaseBlockedError(decision.reasons);
  }
  return target;
}
