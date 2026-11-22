import { mostSensitive, sensitivityRank } from './data-class.js';
import type { AdapterDescriptor, PortPolicy, Violation } from './descriptor.js';
import type { PortName } from './ports.js';

const INTERNAL = 1; // from this rank upward the content is neither public nor synthetic
const IDENTIFIABLE = 3;

/**
 * Compare every adapter's declared capabilities with the deployment policy.
 * Deny by default: an adapter without a policy, a policy without an adapter, or an adapter that
 * cannot prove it may handle the data class is a violation.
 */
export function checkAdapters(adapters: readonly AdapterDescriptor[], policies: readonly PortPolicy[]): Violation[] {
  const violations: Violation[] = [];
  const policyByPort = new Map<PortName, PortPolicy>();
  for (const p of policies) policyByPort.set(p.port, p);

  const adaptersByPort = new Map<PortName, AdapterDescriptor[]>();
  for (const a of adapters) {
    const list = adaptersByPort.get(a.port) ?? [];
    list.push(a);
    adaptersByPort.set(a.port, list);
  }

  for (const [port, list] of adaptersByPort) {
    if (list.length > 1) {
      violations.push({ port, adapter: null, code: 'DUPLICATE_ADAPTER', message: `More than one active adapter for port ${port}.` });
    }
    if (!policyByPort.has(port)) {
      violations.push({ port, adapter: list[0]?.name ?? null, code: 'NO_POLICY_FOR_PORT', message: `Adapter present for port ${port} but no policy allows it.` });
    }
  }

  for (const policy of policies) {
    const list = adaptersByPort.get(policy.port);
    if (!list || list.length === 0) {
      violations.push({ port: policy.port, adapter: null, code: 'NO_ADAPTER_FOR_PORT', message: `Policy for port ${policy.port} has no adapter.` });
      continue;
    }
    const highest = mostSensitive(policy.dataClasses);
    for (const a of list) {
      const add = (code: Violation['code'], message: string) => violations.push({ port: policy.port, adapter: a.name, code, message });
      for (const dc of policy.dataClasses) {
        if (sensitivityRank(dc) > sensitivityRank(a.maxDataClass)) {
          add('DATA_CLASS_EXCEEDS_ADAPTER_LIMIT', `Policy sends ${dc} data but ${a.name} is cleared only up to ${a.maxDataClass}.`);
        }
      }
      if (highest >= INTERNAL) {
        if (a.trainsOnContent === true) add('PROVIDER_MAY_TRAIN_ON_CONTENT', `${a.name} may train on content; not allowed for this data.`);
        if (a.trainsOnContent === 'unknown') add('TRAINING_POLICY_UNKNOWN', `${a.name} has an unknown training policy; unknown is not safe.`);
      }
      if (highest >= IDENTIFIABLE) {
        if (!policy.allowedJurisdictions || policy.allowedJurisdictions.length === 0) {
          add('JURISDICTION_POLICY_MISSING', `Identifiable data on port ${policy.port} needs an explicit list of allowed jurisdictions.`);
        } else if (!policy.allowedJurisdictions.includes(a.jurisdiction)) {
          add('JURISDICTION_NOT_ALLOWED', `${a.name} processes data in ${a.jurisdiction}, which the policy does not allow.`);
        }
        if (!a.supportsEncryptionAtRest) add('ENCRYPTION_REQUIRED', `${a.name} does not support encryption at rest; required for identifiable data.`);
      }
    }
  }
  return violations;
}

export class AdapterPolicyError extends Error {
  readonly violations: readonly Violation[];
  constructor(violations: readonly Violation[]) {
    super(`Adapter policy check failed with ${violations.length} violation(s): ` + violations.map((x) => `${x.code} (${x.port})`).join(', '));
    this.name = 'AdapterPolicyError';
    this.violations = violations;
  }
}

/** Call at start-up. Throws, and the application must refuse to start. */
export function assertAdaptersCompatible(adapters: readonly AdapterDescriptor[], policies: readonly PortPolicy[]): void {
  const v = checkAdapters(adapters, policies);
  if (v.length > 0) throw new AdapterPolicyError(v);
}
