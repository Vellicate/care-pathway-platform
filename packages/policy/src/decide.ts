import { DEFAULT_POLICY_CONFIG, type Action, type Context, type Decision, type Obligation, type PolicyConfig, type Resource, type Role, type Subject } from './types.js';

const PRIVILEGED_ACTIONS: ReadonlySet<Action> = new Set<Action>(['package.approve', 'package.release', 'package.withdraw', 'rule.review', 'admin.role.grant', 'admin.configure']);
const APPROVER_ROLES: readonly Role[] = ['clinical_owner', 'second_reviewer', 'independent_safety_reviewer', 'specialty_reviewer'];

const has = (s: Subject, ...roles: readonly Role[]) => roles.some((r) => s.roles.includes(r));

function deny(reason: string): Decision {
  return { effect: 'deny', reasons: [reason], obligations: [{ kind: 'audit', event: 'policy.denied' }] };
}

function stepUpFresh(s: Subject, now: string, windowMinutes: number): boolean {
  if (!s.stepUpAt) return false;
  const age = Date.parse(now) - Date.parse(s.stepUpAt);
  return Number.isFinite(age) && age >= 0 && age <= windowMinutes * 60_000;
}

/**
 * Decide whether the subject may perform the action on the resource. Pure and deterministic.
 * Order: tenant and data-mode isolation, then assurance, then the action's own rules.
 * Every allow carries an audit obligation; the caller must perform obligations.
 */
export function decide(subject: Subject, action: Action, resource: Resource, context: Context, config: PolicyConfig = DEFAULT_POLICY_CONFIG): Decision {
  // 1. Isolation
  if (subject.tenantId !== resource.tenantId) return deny('Cross-tenant access is never allowed.');
  if (subject.synthetic && context.dataMode !== 'synthetic') return deny('A synthetic account cannot act on real data.');
  if (!subject.synthetic && context.dataMode === 'synthetic') return deny('A real account cannot act in a synthetic-data environment.');
  if (subject.roles.length === 0) return deny('Subject has no role.');

  // 2. Assurance
  if (subject.authAssurance === 'none') return deny('Not authenticated.');
  if (PRIVILEGED_ACTIONS.has(action)) {
    if (subject.authAssurance !== 'strong') return deny('This action needs strong authentication.');
    if (!stepUpFresh(subject, context.now, config.stepUpWindowMinutes)) return deny('This action needs a fresh step-up authentication.');
    if (!subject.deviceTrusted) return deny('This action needs a trusted device.');
  }

  const allow = (...obligations: Obligation[]): Decision => ({ effect: 'allow', reasons: [], obligations: [{ kind: 'audit', event: `policy.allowed.${action}` }, ...obligations] });

  // 3. Action rules
  switch (action) {
    case 'package.upload':
      return has(subject, 'author', 'clinical_owner') ? allow() : deny('Only an author or the clinical owner may upload a package.');

    case 'package.review':
      return has(subject, ...APPROVER_ROLES) ? allow() : deny('Only reviewers and the clinical owner may review a package.');

    // Stored imports (the importer's checked uploads and the decisions recorded against them).
    case 'import.read':
      return has(subject, 'author', ...APPROVER_ROLES) ? allow() : deny('Only authors, reviewers and the clinical owner may read an import.');
    case 'import.decide':
      return has(subject, 'author', 'clinical_owner') ? allow() : deny('Only an author or the clinical owner may record an import decision.');
    case 'import.decide.owner':
      return has(subject, 'clinical_owner') ? allow() : deny('Only the clinical owner may decide section conflicts and duplicates.');

    // Structured rules (HAZ-33): the owner builds, a second reviewer who is not the author approves, anyone who may read can try the approved calculator.
    case 'rule.read':
    case 'rule.evaluate':
      return has(subject, 'author', ...APPROVER_ROLES) ? allow() : deny(action === 'rule.read' ? 'Only authors, reviewers and the clinical owner may read a rule.' : 'Only authors, reviewers and the clinical owner may use a rule calculator.');
    case 'rule.edit':
      return has(subject, 'clinical_owner') ? allow() : deny('Only the clinical owner may create or change a rule.');
    case 'rule.review':
      if (!has(subject, 'second_reviewer', 'independent_safety_reviewer', 'specialty_reviewer')) return deny('Only a second reviewer may review a rule.');
      if (resource.uploaderId !== undefined && resource.uploaderId === subject.userId) return deny('The author of a rule version cannot review it.');
      if (resource.clinicalOwnerId !== undefined && resource.clinicalOwnerId === subject.userId) return deny('The clinical owner cannot be their own second reviewer.');
      return allow();

    case 'package.approve': {
      if (!has(subject, ...APPROVER_ROLES)) return deny('Only a reviewer or the clinical owner may approve a package.');
      if (resource.uploaderId !== undefined && resource.uploaderId === subject.userId) return deny('The uploader cannot approve their own package version.');
      if (has(subject, 'clinical_owner') && !has(subject, 'second_reviewer', 'independent_safety_reviewer', 'specialty_reviewer')) {
        if (resource.clinicalOwnerId !== subject.userId) return deny('Only the named clinical owner of this package may approve as clinical owner.');
      }
      if (has(subject, 'second_reviewer') && !has(subject, 'clinical_owner') && resource.clinicalOwnerId === subject.userId) {
        return deny('The clinical owner cannot be their own second reviewer.');
      }
      return allow();
    }

    case 'package.release':
      if (!has(subject, 'clinical_owner')) return deny('Only the clinical owner may release a package.');
      if (resource.clinicalOwnerId !== subject.userId) return deny('Only the named clinical owner of this package may release it.');
      return allow();

    case 'package.withdraw':
      return has(subject, 'clinical_owner', 'independent_safety_reviewer') ? allow() : deny('Only the clinical owner or the independent safety reviewer may withdraw a package.');

    case 'admin.role.grant':
      if (!has(subject, 'administrator')) return deny('Only an administrator may grant roles.');
      if (resource.targetUserId === undefined) return deny('A role grant must name the user receiving it.');
      if (resource.targetUserId === subject.userId) return deny('Nobody may grant a role to themselves.');
      return allow();

    case 'admin.configure':
      return has(subject, 'administrator') ? allow() : deny('Only an administrator may change configuration.');

    case 'audit.read':
      return has(subject, 'administrator') ? allow() : deny('Only an administrator may read the audit log.');

    case 'record.create': {
      // Registering a new record: there is no care relationship yet, so the role scope alone decides.
      const permitted = config.clinicalScope['record.write'] ?? [];
      if (permitted.length === 0) return deny('The scope-of-practice matrix is not approved (decision D7); clinical record access is denied until it is supplied.');
      return has(subject, ...permitted) ? allow() : deny('Role not permitted to create clinical records.');
    }

    case 'record.read':
    case 'record.write': {
      const permitted = config.clinicalScope[action] ?? [];
      if (permitted.length === 0) return deny('The scope-of-practice matrix is not approved (decision D7); clinical record access is denied until it is supplied.');
      if (!has(subject, ...permitted)) return deny(`Role not permitted to ${action}.`);
      if (resource.careRelationship === true) return allow();
      if (action === 'record.read' && context.breakGlass) {
        if (Date.parse(context.breakGlass.expiresAt) > Date.parse(context.now)) {
          return allow({ kind: 'audit', event: 'break_glass.used' }, { kind: 'break_glass_review', dueWithinHours: 24 });
        }
        return deny('Break-glass has expired.');
      }
      return deny('No recorded care relationship with this patient.');
    }

    default: {
      const exhaustive: never = action;
      return deny(`Unknown action ${String(exhaustive)}.`);
    }
  }
}
