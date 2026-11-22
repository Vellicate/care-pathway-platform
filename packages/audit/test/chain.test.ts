import { describe, expect, it } from 'vitest';
import { AuditValidationError, GENESIS_HASH, InMemoryAuditLog, verifyChain, type AuditEvent } from '../src/index.js';

const base = { actorId: 'user:synthetic-001', action: 'package.release', resourceType: 'package_version', resourceId: 'pv_0001', outcome: 'success', correlationId: 'corr-0001' } as const;
const fixedClock = () => new Date('2026-11-22T10:00:00.000Z');

describe('audit chain', () => {
  it('starts at the genesis hash and links each event to the previous one', () => {
    const log = new InMemoryAuditLog(fixedClock);
    const a = log.append(base);
    const b = log.append({ ...base, resourceId: 'pv_0002' });
    expect(a.previousHash).toBe(GENESIS_HASH);
    expect(b.previousHash).toBe(a.hash);
    expect(b.sequence).toBe(1);
    expect(log.verify()).toEqual({ ok: true, brokenAt: null, reason: null });
  });

  it('detects an altered event', () => {
    const log = new InMemoryAuditLog(fixedClock);
    log.append(base);
    log.append({ ...base, resourceId: 'pv_0002' });
    log.append({ ...base, resourceId: 'pv_0003' });
    const tampered: AuditEvent[] = log.events().map((e) => ({ ...e }));
    tampered[1] = { ...tampered[1]!, outcome: 'denied' };
    const result = verifyChain(tampered);
    expect(result.ok).toBe(false);
    expect(result.brokenAt).toBe(1);
  });

  it('detects a removed event and a reordered chain', () => {
    const log = new InMemoryAuditLog(fixedClock);
    for (let i = 0; i < 4; i++) log.append({ ...base, resourceId: `pv_${i}` });
    const e = [...log.events()];
    expect(verifyChain([e[0]!, e[2]!, e[3]!]).ok).toBe(false);
    expect(verifyChain([e[1]!, e[0]!, e[2]!, e[3]!]).ok).toBe(false);
  });

  it('rejects free text: ids only', () => {
    const log = new InMemoryAuditLog(fixedClock);
    expect(() => log.append({ ...base, resourceId: 'Patient has chest pain' })).toThrow(AuditValidationError);
    expect(() => log.append({ ...base, refs: { note: 'free text with spaces' } })).toThrow(AuditValidationError);
    expect(() => log.append({ ...base, actorId: '' })).toThrow(AuditValidationError);
    expect(log.events()).toHaveLength(0);
  });

  it('freezes events so callers cannot mutate them', () => {
    const log = new InMemoryAuditLog(fixedClock);
    const e = log.append(base);
    expect(Object.isFrozen(e)).toBe(true);
  });
});
