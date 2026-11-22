import { createHash } from 'node:crypto';

/**
 * Append-only, hash-chained audit events. Events carry identifiers only, never clinical text
 * (core rule 7). Any value that is not an identifier-shaped string is rejected at append time.
 */
export type AuditOutcome = 'success' | 'denied' | 'failure';

export interface AuditEventInput {
  readonly actorId: string;
  readonly action: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly outcome: AuditOutcome;
  readonly correlationId: string;
  /** Extra identifiers only. */
  readonly refs?: Readonly<Record<string, string>>;
}

export interface AuditEvent extends AuditEventInput {
  readonly sequence: number;
  readonly at: string;
  readonly previousHash: string;
  readonly hash: string;
}

const ID_SHAPE = /^[A-Za-z0-9_.:\-/]{1,128}$/;
export const GENESIS_HASH = '0'.repeat(64);

export class AuditValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AuditValidationError';
  }
}

function assertIdentifier(field: string, value: string): void {
  if (!ID_SHAPE.test(value)) {
    throw new AuditValidationError(`Audit field "${field}" must be an identifier (letters, digits and _ . : - /, up to 128 characters); free text is not allowed.`);
  }
}

export function validateInput(input: AuditEventInput): void {
  assertIdentifier('actorId', input.actorId);
  assertIdentifier('action', input.action);
  assertIdentifier('resourceType', input.resourceType);
  assertIdentifier('resourceId', input.resourceId);
  assertIdentifier('correlationId', input.correlationId);
  if (input.refs) {
    for (const [k, v] of Object.entries(input.refs)) {
      assertIdentifier(`refs.${k}`, k);
      assertIdentifier(`refs.${k} value`, v);
    }
  }
}

function canonical(e: Omit<AuditEvent, 'hash'>): string {
  const refs = e.refs ? Object.fromEntries(Object.entries(e.refs).sort(([a], [b]) => a.localeCompare(b))) : null;
  return JSON.stringify([e.sequence, e.at, e.previousHash, e.actorId, e.action, e.resourceType, e.resourceId, e.outcome, e.correlationId, refs]);
}

export function hashEvent(e: Omit<AuditEvent, 'hash'>): string {
  return createHash('sha256').update(canonical(e)).digest('hex');
}

export interface ChainVerification {
  readonly ok: boolean;
  /** Sequence number of the first event that fails, if any. */
  readonly brokenAt: number | null;
  readonly reason: string | null;
}

export function verifyChain(events: readonly AuditEvent[]): ChainVerification {
  let previous = GENESIS_HASH;
  for (let i = 0; i < events.length; i++) {
    const e = events[i]!;
    if (e.sequence !== i) return { ok: false, brokenAt: e.sequence, reason: 'sequence gap or reorder' };
    if (e.previousHash !== previous) return { ok: false, brokenAt: e.sequence, reason: 'previous hash does not match' };
    const { hash, ...rest } = e;
    if (hashEvent(rest) !== hash) return { ok: false, brokenAt: e.sequence, reason: 'content does not match its hash' };
    previous = hash;
  }
  return { ok: true, brokenAt: null, reason: null };
}

export interface AuditLog {
  append(input: AuditEventInput): AuditEvent;
  events(): readonly AuditEvent[];
  verify(): ChainVerification;
}

/** In-memory log for tests and the first walking skeleton. A durable store comes with the database work. */
export class InMemoryAuditLog implements AuditLog {
  private readonly list: AuditEvent[] = [];
  constructor(private readonly now: () => Date = () => new Date()) {}

  append(input: AuditEventInput): AuditEvent {
    validateInput(input);
    const previousHash = this.list.length === 0 ? GENESIS_HASH : this.list[this.list.length - 1]!.hash;
    const base = { ...input, sequence: this.list.length, at: this.now().toISOString(), previousHash };
    const event: AuditEvent = Object.freeze({ ...base, hash: hashEvent(base) });
    this.list.push(event);
    return event;
  }

  events(): readonly AuditEvent[] {
    return this.list;
  }

  verify(): ChainVerification {
    return verifyChain(this.list);
  }
}
