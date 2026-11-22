import type { DataClass } from './data-class.js';
import type { PortName } from './ports.js';

/** What an adapter can do and what data it may handle. Declared by the adapter, checked at start-up (DEP-03). */
export interface AdapterDescriptor {
  readonly port: PortName;
  readonly name: string;
  readonly version: string;
  readonly features: readonly string[];
  /** ISO 3166 country code of where content is processed or stored, or "local" for in-deployment. */
  readonly jurisdiction: string;
  readonly retention: string;
  /** Whether the provider may train on content. "unknown" is never treated as safe. */
  readonly trainsOnContent: boolean | 'unknown';
  readonly supportsEncryptionAtRest: boolean;
  /** The most sensitive data class this adapter is cleared to receive. */
  readonly maxDataClass: DataClass;
}

/** What a deployment intends to send through a port. */
export interface PortPolicy {
  readonly port: PortName;
  readonly dataClasses: readonly DataClass[];
  /** Required whenever identifiable health data may flow. */
  readonly allowedJurisdictions?: readonly string[];
}

export type ViolationCode =
  | 'NO_ADAPTER_FOR_PORT'
  | 'NO_POLICY_FOR_PORT'
  | 'DUPLICATE_ADAPTER'
  | 'DATA_CLASS_EXCEEDS_ADAPTER_LIMIT'
  | 'PROVIDER_MAY_TRAIN_ON_CONTENT'
  | 'TRAINING_POLICY_UNKNOWN'
  | 'JURISDICTION_POLICY_MISSING'
  | 'JURISDICTION_NOT_ALLOWED'
  | 'ENCRYPTION_REQUIRED';

export interface Violation {
  readonly port: PortName;
  readonly adapter: string | null;
  readonly code: ViolationCode;
  readonly message: string;
}
