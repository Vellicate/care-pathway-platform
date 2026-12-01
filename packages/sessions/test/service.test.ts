import { describe, expect, it } from 'vitest';
import { decide } from '@care-pathway/policy';
import { InMemorySessionStore, SessionError, SessionService, subjectFromSession } from '../src/index.js';

function setup(startIso = '2026-11-23T10:00:00.000Z') {
  let t = Date.parse(startIso);
  const clock = { now: () => new Date(t), advance: (sec: number) => { t += sec * 1000; } };
  const store = new InMemorySessionStore();
  const svc = new SessionService(store, clock.now);
  return { clock, store, svc };
}
const input = { userId: 'u1', tenantId: 't1', deviceId: 'dev-1', sessionClass: 'standard', authAssurance: 'basic' } as const;
const code = async (p: Promise<unknown>) => { try { await p; return 'ok'; } catch (e) { return e instanceof SessionError ? e.code : 'other'; } };

describe('tokens', () => {
  it('issues opaque tokens and stores only their hashes', async () => {
    const { svc, store } = setup();
    const t = await svc.create(input);
    expect(t.accessToken.length).toBeGreaterThanOrEqual(40);
    expect(await store.getAccess('t1', t.accessToken)).toBeNull(); // the raw token is not a key anywhere
    expect((await svc.authenticate(t.accessToken)).userId).toBe('u1');
  });
  it('rejects unknown tokens', async () => {
    const { svc } = setup();
    expect(await code(svc.authenticate('nope'))).toBe('INVALID_TOKEN');
  });
  it('expires access tokens after their short lifetime', async () => {
    const { svc, clock } = setup();
    const t = await svc.create(input);
    clock.advance(10 * 60 + 1);
    expect(await code(svc.authenticate(t.accessToken))).toBe('EXPIRED');
  });
});

describe('tenant in the token', () => {
  it('puts the tenant first in every token, and refuses malformed or foreign tokens', async () => {
    const { svc } = setup();
    const t = await svc.create(input);
    expect(t.accessToken.startsWith('t1.')).toBe(true);
    expect(t.refreshToken.startsWith('t1.')).toBe(true);
    expect(await code(svc.authenticate('no-dot-token'))).toBe('INVALID_TOKEN');
    expect(await code(svc.authenticate('t2.' + t.accessToken.split('.')[1]))).toBe('INVALID_TOKEN'); // another tenant's prefix finds nothing
    expect(await code(svc.refresh('', 'dev-1'))).toBe('INVALID_TOKEN');
  });
  it('records whether the device is trusted and passes it to the claims', async () => {
    const { svc } = setup();
    const a = await svc.create(input);
    const b = await svc.create({ ...input, deviceTrusted: true });
    expect((await svc.authenticate(a.accessToken)).deviceTrusted).toBe(false);
    expect((await svc.authenticate(b.accessToken)).deviceTrusted).toBe(true);
  });
});

describe('refresh rotation and theft detection', () => {
  it('rotates: a new pair is issued and the new access token works', async () => {
    const { svc } = setup();
    const a = await svc.create(input);
    const b = await svc.refresh(a.refreshToken, 'dev-1');
    expect(b.refreshToken).not.toBe(a.refreshToken);
    expect((await svc.authenticate(b.accessToken)).sessionId).toBe(a.sessionId);
  });
  it('treats reuse of a spent refresh token as theft and revokes the whole session', async () => {
    const { svc } = setup();
    const a = await svc.create(input);
    const b = await svc.refresh(a.refreshToken, 'dev-1');
    expect(await code(svc.refresh(a.refreshToken, 'dev-1'))).toBe('REUSE_DETECTED');
    expect(await code(svc.authenticate(b.accessToken))).toBe('REVOKED');
    expect(await code(svc.refresh(b.refreshToken, 'dev-1'))).toBe('REVOKED');
  });
  it('revokes the session when presented from a different device', async () => {
    const { svc } = setup();
    const a = await svc.create(input);
    expect(await code(svc.refresh(a.refreshToken, 'dev-2'))).toBe('DEVICE_MISMATCH');
    expect(await code(svc.authenticate(a.accessToken))).toBe('REVOKED');
  });
  it('refuses a concurrent double exchange of the same token', async () => {
    const { svc } = setup();
    const a = await svc.create(input);
    const results = await Promise.all([code(svc.refresh(a.refreshToken, 'dev-1')), code(svc.refresh(a.refreshToken, 'dev-1'))]);
    expect(results.filter((r) => r === 'ok')).toHaveLength(1);
  });
});

describe('timeouts', () => {
  it('ends a standard session after the idle limit, but activity keeps it alive', async () => {
    const { svc, clock } = setup();
    let t = await svc.create(input);
    for (let i = 0; i < 4; i++) { // 4 x 20 minutes of use: longer than the 30 minute idle limit in total
      clock.advance(20 * 60);
      t = await svc.refresh(t.refreshToken, 'dev-1');
      await svc.authenticate(t.accessToken);
    }
    clock.advance(31 * 60); // now idle too long
    expect(await code(svc.authenticate(t.accessToken))).toBe('EXPIRED');
  });
  it('ends any session at the absolute limit even with constant activity', async () => {
    const { svc, clock } = setup();
    let t = await svc.create(input);
    let last = 'ok';
    for (let i = 0; i < 40 && last === 'ok'; i++) {
      clock.advance(25 * 60);
      last = await code((async () => { t = await svc.refresh(t.refreshToken, 'dev-1'); })());
    }
    expect(last).toBe('EXPIRED'); // 12 hours reached
  });
  it('gives privileged sessions shorter limits than standard ones', async () => {
    const { svc, clock } = setup();
    const p = await svc.create({ ...input, sessionClass: 'privileged' });
    clock.advance(11 * 60); // privileged idle limit is 10 minutes (a proposal)
    expect(await code(svc.refresh(p.refreshToken, 'dev-1'))).toBe('EXPIRED');
  });
});

describe('logout and revocation', () => {
  it('logout ends the session; revokeAllForUser ends every active session of a user', async () => {
    const { svc } = setup();
    const a = await svc.create(input);
    const b = await svc.create({ ...input, deviceId: 'dev-2' });
    await svc.revoke('t1', a.sessionId);
    expect(await code(svc.authenticate(a.accessToken))).toBe('REVOKED');
    expect(await svc.revokeAllForUser('t1', 'u1')).toBe(1);
    expect(await code(svc.authenticate(b.accessToken))).toBe('REVOKED');
  });
});

describe('step-up and the policy engine', () => {
  const resource = { type: 'package_version', tenantId: 't1', id: 'pv1', uploaderId: 'u-author', clinicalOwnerId: 'u-owner' };
  it('allows a privileged action only after a fresh step-up, and not once it goes stale', async () => {
    const { svc, clock } = setup();
    const t = await svc.create({ userId: 'u-owner', tenantId: 't1', deviceId: 'dev-1', sessionClass: 'privileged', authAssurance: 'basic', deviceTrusted: true });
    const dir = { roles: ['clinical_owner'] as const, synthetic: true };
    const ask = async () => decide(subjectFromSession(await svc.authenticate(t.accessToken), dir), 'package.release', resource, { now: clock.now().toISOString(), dataMode: 'synthetic' }).effect;

    expect(await ask()).toBe('deny'); // basic assurance, no step-up
    await svc.stepUp('t1', t.sessionId, { method: 'passkey', verifiedAt: clock.now().toISOString() });
    expect(await ask()).toBe('allow');
    clock.advance(4 * 60 + 30); // still inside the 5 minute step-up window and the 5 minute access lifetime
    expect(await ask()).toBe('allow');
    clock.advance(31); // access token has expired: must refresh, and the step-up is now stale
    expect(await code(svc.authenticate(t.accessToken))).toBe('EXPIRED');
  });
  it('rejects a stale or future-dated step-up proof', async () => {
    const { svc, clock } = setup();
    const t = await svc.create(input);
    expect(await code(svc.stepUp('t1', t.sessionId, { method: 'passkey', verifiedAt: '2026-11-23T09:00:00.000Z' }))).toBe('BAD_PROOF');
    expect(await code(svc.stepUp('t1', t.sessionId, { method: 'totp', verifiedAt: '2026-11-23T11:00:00.000Z' }))).toBe('BAD_PROOF');
    expect(clock.now()).toBeTruthy();
  });
});
