import { describe, expect, it } from 'vitest';
import { ACTIONS, ROLES, decide, type Action, type Context, type PolicyConfig, type Resource, type Subject } from '../src/index.js';

const NOW = '2026-11-23T10:00:00.000Z';
const ctx: Context = { now: NOW, dataMode: 'synthetic' };
const base: Subject = { userId: 'u-author', tenantId: 't1', roles: ['author'], authAssurance: 'strong', stepUpAt: '2026-11-23T09:58:00.000Z', deviceTrusted: true, synthetic: true };
const as = (over: Partial<Subject>): Subject => ({ ...base, ...over });
const pkg: Resource = { type: 'package_version', tenantId: 't1', id: 'pv1', uploaderId: 'u-author', clinicalOwnerId: 'u-owner' };
const outcome = (s: Subject, a: Action, r: Resource = pkg, c: Context = ctx, cfg?: PolicyConfig) => decide(s, a, r, c, cfg).effect;

describe('isolation', () => {
  it('denies cross-tenant access for every action', () => {
    for (const a of ACTIONS) expect(outcome(as({ roles: [...ROLES] }), a, { ...pkg, tenantId: 't2' })).toBe('deny');
  });
  it('keeps real and synthetic worlds apart', () => {
    expect(outcome(as({}), 'package.upload', pkg, { ...ctx, dataMode: 'real' })).toBe('deny');
    expect(outcome(as({ synthetic: false }), 'package.upload', pkg, ctx)).toBe('deny');
  });
  it('denies a subject without roles or without authentication', () => {
    expect(outcome(as({ roles: [] }), 'package.upload')).toBe('deny');
    expect(outcome(as({ authAssurance: 'none' }), 'package.upload')).toBe('deny');
  });
});

describe('deny by default: every role and every action', () => {
  it('only allows what a rule explicitly allows (9 roles by 18 actions, no scope matrix)', () => {
    const allowed: string[] = [];
    for (const role of ROLES) {
      for (const action of ACTIONS) {
        const s = as({ userId: `u-${role}`, roles: [role] });
        const r: Resource = { ...pkg, uploaderId: 'someone-else', clinicalOwnerId: `u-${role}`, targetUserId: 'u-target', careRelationship: true };
        if (outcome(s, action, r) === 'allow') allowed.push(`${role}:${action}`);
      }
    }
    expect(allowed.sort()).toEqual([
      'administrator:admin.configure', 'administrator:admin.role.grant', 'administrator:audit.read',
      'author:import.decide', 'author:import.read', 'author:package.upload',
      'clinical_owner:import.decide', 'clinical_owner:import.decide.owner', 'clinical_owner:import.read', 'clinical_owner:package.approve', 'clinical_owner:package.release', 'clinical_owner:package.review', 'clinical_owner:package.upload', 'clinical_owner:package.withdraw',
      'independent_safety_reviewer:import.read', 'independent_safety_reviewer:package.approve', 'independent_safety_reviewer:package.review', 'independent_safety_reviewer:package.withdraw',
      'second_reviewer:import.read', 'second_reviewer:package.review',
      // rules: reading and the calculator for five roles, editing for the owner; no one reviews here because each subject is also the named owner
      'author:rule.read', 'author:rule.evaluate', 'clinical_owner:rule.read', 'clinical_owner:rule.evaluate', 'clinical_owner:rule.edit',
      'independent_safety_reviewer:rule.read', 'independent_safety_reviewer:rule.evaluate', 'second_reviewer:rule.read', 'second_reviewer:rule.evaluate',
      'specialty_reviewer:rule.read', 'specialty_reviewer:rule.evaluate',
      'specialty_reviewer:import.read', 'specialty_reviewer:package.approve', 'specialty_reviewer:package.review',
    ].sort());
  });
  it('denies clinical record access for every role until the scope matrix is approved', () => {
    for (const role of ROLES) {
      for (const a of ['record.read', 'record.write', 'record.create'] as const) {
        const d = decide(as({ roles: [role] }), a, { ...pkg, careRelationship: true }, ctx);
        expect(d.effect).toBe('deny');
        expect(d.reasons.join(' ')).toMatch(/scope-of-practice matrix is not approved/);
      }
    }
  });
});

describe('privileged actions need strong, fresh, trusted authentication', () => {
  const owner = as({ userId: 'u-owner', roles: ['clinical_owner'] });
  it('allows with all three', () => expect(outcome(owner, 'package.release')).toBe('allow'));
  it('denies with basic assurance', () => expect(outcome({ ...owner, authAssurance: 'basic' }, 'package.release')).toBe('deny'));
  it('denies a stale step-up and a missing one', () => {
    expect(outcome({ ...owner, stepUpAt: '2026-11-23T09:50:00.000Z' }, 'package.release')).toBe('deny');
    expect(outcome({ ...owner, stepUpAt: undefined }, 'package.release')).toBe('deny');
  });
  it('denies a future-dated step-up (clock manipulation)', () => expect(outcome({ ...owner, stepUpAt: '2026-11-23T11:00:00.000Z' }, 'package.release')).toBe('deny'));
  it('denies an untrusted device', () => expect(outcome({ ...owner, deviceTrusted: false }, 'package.release')).toBe('deny'));
  it('does not require step-up for ordinary upload', () => expect(outcome(as({ stepUpAt: undefined }), 'package.upload')).toBe('allow'));
});

describe('separation of duties in policy', () => {
  it('the uploader cannot approve their own version, even as a reviewer', () => {
    expect(outcome(as({ userId: 'u-author', roles: ['second_reviewer'] }), 'package.approve', pkg)).toBe('deny');
  });
  it('only the named clinical owner may approve or release as owner', () => {
    expect(outcome(as({ userId: 'u-other', roles: ['clinical_owner'] }), 'package.approve', pkg)).toBe('deny');
    expect(outcome(as({ userId: 'u-other', roles: ['clinical_owner'] }), 'package.release', pkg)).toBe('deny');
    expect(outcome(as({ userId: 'u-owner', roles: ['clinical_owner'] }), 'package.approve', pkg)).toBe('allow');
  });
  it('a second reviewer other than the owner may approve; the owner cannot be their own second reviewer', () => {
    expect(outcome(as({ userId: 'u-rev', roles: ['second_reviewer'] }), 'package.approve', pkg)).toBe('allow');
    expect(outcome(as({ userId: 'u-owner', roles: ['second_reviewer'] }), 'package.approve', pkg)).toBe('deny');
  });
  it('nobody may grant a role to themselves, and a grant must name a target', () => {
    const admin = as({ userId: 'u-admin', roles: ['administrator'] });
    expect(outcome(admin, 'admin.role.grant', { ...pkg, targetUserId: 'u-admin' })).toBe('deny');
    expect(outcome(admin, 'admin.role.grant', pkg)).toBe('deny');
    expect(outcome(admin, 'admin.role.grant', { ...pkg, targetUserId: 'u-new' })).toBe('allow');
  });
});

describe('clinical record access once a scope matrix is supplied', () => {
  const cfg: PolicyConfig = { stepUpWindowMinutes: 5, clinicalScope: { 'record.read': ['clinician', 'nurse'], 'record.write': ['clinician'] } };
  const doctor = as({ userId: 'u-doc', roles: ['clinician'] });
  const patient: Resource = { type: 'patient', tenantId: 't1', id: 'p1' };
  it('allows with a care relationship and obliges an audit event', () => {
    const d = decide(doctor, 'record.read', { ...patient, careRelationship: true }, ctx, cfg);
    expect(d.effect).toBe('allow');
    expect(d.obligations).toContainEqual({ kind: 'audit', event: 'policy.allowed.record.read' });
  });
  it('denies without a care relationship', () => expect(outcome(doctor, 'record.read', patient, ctx, cfg)).toBe('deny'));
  it('denies a role outside the matrix', () => expect(outcome(as({ roles: ['nurse'] }), 'record.write', { ...patient, careRelationship: true }, ctx, cfg)).toBe('deny'));
  it('allows break-glass read with mandatory review, never for writes, and not after expiry', () => {
    const bg = { reasonRef: 'bg-001', expiresAt: '2026-11-23T10:10:00.000Z' };
    const d = decide(doctor, 'record.read', patient, { ...ctx, breakGlass: bg }, cfg);
    expect(d.effect).toBe('allow');
    expect(d.obligations).toContainEqual({ kind: 'break_glass_review', dueWithinHours: 24 });
    expect(decide(doctor, 'record.write', patient, { ...ctx, breakGlass: bg }, cfg).effect).toBe('deny');
    expect(decide(doctor, 'record.read', patient, { ...ctx, breakGlass: { ...bg, expiresAt: '2026-11-23T09:00:00.000Z' } }, cfg).effect).toBe('deny');
  });
});

describe('creating a clinical record', () => {
  const cfg: PolicyConfig = { stepUpWindowMinutes: 5, clinicalScope: { 'record.read': ['clinician', 'nurse'], 'record.write': ['clinician'] } };
  const patient: Resource = { type: 'patient', tenantId: 't1' };
  it('is decided by role scope alone, because no care relationship exists yet', () => {
    expect(outcome(as({ roles: ['clinician'] }), 'record.create', patient, ctx, cfg)).toBe('allow');
    expect(outcome(as({ roles: ['nurse'] }), 'record.create', patient, ctx, cfg)).toBe('deny');
    expect(outcome(as({ roles: ['administrator'] }), 'record.create', patient, ctx, cfg)).toBe('deny');
  });
  it('is denied for everyone while the scope matrix is not supplied', () => {
    expect(outcome(as({ roles: ['clinician'] }), 'record.create', patient, ctx)).toBe('deny');
  });
  it('still respects tenant isolation', () => {
    expect(outcome(as({ roles: ['clinician'] }), 'record.create', { ...patient, tenantId: 't2' }, ctx, cfg)).toBe('deny');
  });
});

describe('explanations', () => {
  it('every denial explains why and asks for an audit event', () => {
    const d = decide(as({ roles: ['author'] }), 'admin.configure', pkg, ctx);
    expect(d.effect).toBe('deny');
    expect(d.reasons.length).toBeGreaterThan(0);
    expect(d.obligations).toContainEqual({ kind: 'audit', event: 'policy.denied' });
  });
});

describe('structured rules', () => {
  // The resource is a version of a rule: uploaderId is its author, clinicalOwnerId the named owner.
  const rule: Resource = { type: 'import', tenantId: 't1', id: 'r1', uploaderId: 'u-owner', clinicalOwnerId: 'u-owner' };
  const reviewer = as({ userId: 'u-rev', roles: ['second_reviewer'] });
  it('lets only the clinical owner create or change a rule', () => {
    expect(outcome(as({ roles: ['clinical_owner'] }), 'rule.edit', rule)).toBe('allow');
    for (const r of ROLES.filter((x) => x !== 'clinical_owner')) expect(outcome(as({ roles: [r] }), 'rule.edit', rule), r).toBe('deny');
  });
  it('lets a second reviewer who is not the author review a rule version', () => {
    expect(outcome(reviewer, 'rule.review', rule)).toBe('allow');
    expect(outcome(as({ userId: 'u-safety', roles: ['independent_safety_reviewer'] }), 'rule.review', rule)).toBe('allow');
    expect(outcome(as({ userId: 'u-spec', roles: ['specialty_reviewer'] }), 'rule.review', rule)).toBe('allow');
  });
  it('never lets the author review their own version, nor the clinical owner act as their own second reviewer', () => {
    expect(decide(as({ userId: 'u-owner', roles: ['second_reviewer'] }), 'rule.review', rule, ctx).reasons.join(' ')).toMatch(/author of a rule version cannot review it/);
    expect(outcome(as({ userId: 'u-rev', roles: ['second_reviewer'] }), 'rule.review', { ...rule, uploaderId: 'u-rev' })).toBe('deny');
    expect(decide(as({ userId: 'u-rev', roles: ['second_reviewer', 'clinical_owner'] }), 'rule.review', { ...rule, uploaderId: 'u-someone', clinicalOwnerId: 'u-rev' }, ctx).reasons.join(' ')).toMatch(/cannot be their own second reviewer/);
  });
  it('does not let the owner, an author, a clinician or an administrator review', () => {
    for (const r of ['clinical_owner', 'author', 'clinician', 'nurse', 'administrator'] as const) expect(outcome(as({ userId: 'u-x', roles: [r] }), 'rule.review', rule), r).toBe('deny');
  });
  it('needs strong authentication and a fresh step-up to review', () => {
    expect(decide(as({ ...reviewer, authAssurance: 'basic' }), 'rule.review', rule, ctx).reasons.join(' ')).toMatch(/strong authentication/);
    expect(decide(as({ ...reviewer, stepUpAt: '2026-11-23T09:00:00.000Z' }), 'rule.review', rule, ctx).reasons.join(' ')).toMatch(/fresh step-up/);
    expect(decide(as({ ...reviewer, stepUpAt: undefined }), 'rule.review', rule, ctx).effect).toBe('deny');
    expect(decide(as({ ...reviewer, deviceTrusted: false }), 'rule.review', rule, ctx).reasons.join(' ')).toMatch(/trusted device/);
  });
  it('lets authors, reviewers and the owner read a rule and try its calculator, and not clinicians', () => {
    for (const a of ['rule.read', 'rule.evaluate'] as const) {
      for (const r of ['author', 'clinical_owner', 'second_reviewer', 'independent_safety_reviewer', 'specialty_reviewer'] as const) expect(outcome(as({ roles: [r] }), a, rule), `${r} ${a}`).toBe('allow');
      for (const r of ['clinician', 'nurse', 'administrator'] as const) expect(outcome(as({ roles: [r] }), a, rule), `${r} ${a}`).toBe('deny');
    }
  });
});
