/**
 * Access-control model (design pack DP-03 section 4). Deny by default; decisions are explained.
 * The scope-of-practice matrix (which clinical role may do what to a record) is the owner's and
 * counsel's decision (D7) and is NOT invented here: clinical record actions deny until it is supplied.
 */
export const ROLES = [
  'clinician', 'nurse', 'author', 'clinical_owner', 'second_reviewer',
  'independent_safety_reviewer', 'specialty_reviewer', 'administrator', 'support',
] as const;
export type Role = (typeof ROLES)[number];

export const ACTIONS = [
  'package.upload', 'package.review', 'package.approve', 'package.release', 'package.withdraw',
  'admin.role.grant', 'admin.configure', 'audit.read', 'record.read', 'record.write', 'record.create',
  'import.read', 'import.decide', 'import.decide.owner',
  'rule.read', 'rule.edit', 'rule.review', 'rule.evaluate',
] as const;
export type Action = (typeof ACTIONS)[number];

export type Assurance = 'none' | 'basic' | 'strong';

export interface Subject {
  readonly userId: string;
  readonly tenantId: string;
  readonly roles: readonly Role[];
  readonly authAssurance: Assurance;
  /** ISO time of the last fresh strong authentication (step-up), if any. */
  readonly stepUpAt?: string | undefined;
  readonly deviceTrusted: boolean;
  /** True for synthetic accounts. Must match the data mode of the deployment. */
  readonly synthetic: boolean;
}

export interface Resource {
  readonly type: string;
  readonly tenantId: string;
  readonly id?: string;
  readonly uploaderId?: string;
  readonly clinicalOwnerId?: string;
  /** For admin.role.grant: the user receiving the role. */
  readonly targetUserId?: string;
  /** For record actions: the subject has a recorded care relationship with the patient. */
  readonly careRelationship?: boolean;
}

export interface BreakGlass {
  /** Reference of the stored reason (the reason text itself is never put in audit or policy). */
  readonly reasonRef: string;
  readonly expiresAt: string;
}

export interface Context {
  readonly now: string;
  readonly dataMode: 'synthetic' | 'real';
  readonly breakGlass?: BreakGlass;
}

export type Obligation =
  | { readonly kind: 'audit'; readonly event: string }
  | { readonly kind: 'break_glass_review'; readonly dueWithinHours: number };

export interface Decision {
  readonly effect: 'allow' | 'deny';
  readonly reasons: readonly string[];
  readonly obligations: readonly Obligation[];
}

export interface PolicyConfig {
  /** How long a step-up counts as fresh, in minutes. */
  readonly stepUpWindowMinutes: number;
  /** Roles allowed to perform clinical record actions. Empty until the scope matrix is approved (D7). */
  readonly clinicalScope: Readonly<Partial<Record<'record.read' | 'record.write', readonly Role[]>>>;
}

export const DEFAULT_POLICY_CONFIG: PolicyConfig = {
  stepUpWindowMinutes: 5,
  clinicalScope: {},
};
