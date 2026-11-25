import { GENESIS_HASH, hashEvent, validateInput, verifyChain, type AuditEvent, type AuditEventInput, type ChainVerification } from '@care-pathway/audit';
import type { Pool } from 'pg';
import { withTenant, type TenantContext } from './db.js';

interface Row {
  sequence: string; at_iso: string; previous_hash: string; hash: string; actor_id: string; action: string;
  resource_type: string; resource_id: string; outcome: AuditEvent['outcome']; correlation_id: string; refs: Record<string, string> | null;
}

const toEvent = (r: Row): AuditEvent => ({
  sequence: Number(r.sequence), at: r.at_iso, previousHash: r.previous_hash, hash: r.hash, actorId: r.actor_id, action: r.action,
  resourceType: r.resource_type, resourceId: r.resource_id, outcome: r.outcome, correlationId: r.correlation_id,
  ...(r.refs ? { refs: r.refs } : {}),
});

/**
 * Durable, append-only, hash-chained audit store, one chain per tenant. Appends are serialised per
 * tenant with a transaction-level advisory lock so concurrent writers cannot fork the chain.
 */
export class PostgresAuditStore {
  constructor(private readonly pool: Pool, private readonly now: () => Date = () => new Date()) {}

  async append(ctx: TenantContext, input: AuditEventInput): Promise<AuditEvent> {
    validateInput(input); // identifiers only; free text is refused before anything is written
    return withTenant(this.pool, ctx, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtextextended($1, 0))', [ctx.tenantId]);
      const last = await c.query<{ sequence: string; hash: string }>('SELECT sequence, hash FROM cp.audit_event ORDER BY sequence DESC LIMIT 1');
      const prev = last.rows[0];
      const base = { ...input, sequence: prev ? Number(prev.sequence) + 1 : 0, at: this.now().toISOString(), previousHash: prev ? prev.hash : GENESIS_HASH };
      const event: AuditEvent = { ...base, hash: hashEvent(base) };
      await c.query(
        `INSERT INTO cp.audit_event (tenant_id, sequence, at_iso, previous_hash, hash, actor_id, action, resource_type, resource_id, outcome, correlation_id, refs)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
        [ctx.tenantId, event.sequence, event.at, event.previousHash, event.hash, event.actorId, event.action, event.resourceType, event.resourceId, event.outcome, event.correlationId, event.refs ? JSON.stringify(event.refs) : null],
      );
      return event;
    });
  }

  async events(ctx: TenantContext): Promise<AuditEvent[]> {
    return withTenant(this.pool, ctx, async (c) => (await c.query<Row>('SELECT * FROM cp.audit_event ORDER BY sequence')).rows.map(toEvent));
  }

  async verify(ctx: TenantContext): Promise<ChainVerification> {
    return verifyChain(await this.events(ctx));
  }
}
