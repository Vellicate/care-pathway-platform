import { describe, expect, it } from 'vitest';
import { PORT_NAMES, assertAdaptersCompatible, checkAdapters, type AdapterDescriptor, type PortPolicy } from '../src/index.js';

const freeAi: AdapterDescriptor = {
  port: 'ai_gateway', name: 'free-tier-ai', version: '0', features: ['speech'], jurisdiction: 'US',
  retention: 'unknown', trainsOnContent: 'unknown', supportsEncryptionAtRest: false, maxDataClass: 'synthetic',
};
const localStore: AdapterDescriptor = {
  port: 'object_storage', name: 'in-india-store', version: '1', features: ['multipart'], jurisdiction: 'IN',
  retention: '7y', trainsOnContent: false, supportsEncryptionAtRest: true, maxDataClass: 'identifiable_health',
};

describe('adapter policy check', () => {
  it('has fourteen ports', () => expect(PORT_NAMES).toHaveLength(14));

  it('accepts a free-tier AI adapter for synthetic and public data only', () => {
    const policy: PortPolicy = { port: 'ai_gateway', dataClasses: ['synthetic', 'public'] };
    expect(checkAdapters([freeAi], [policy])).toEqual([]);
  });

  it('refuses a free-tier AI adapter when the policy would send identifiable data', () => {
    const v = checkAdapters([freeAi], [{ port: 'ai_gateway', dataClasses: ['identifiable_health'], allowedJurisdictions: ['IN'] }]);
    const codes = v.map((x) => x.code);
    expect(codes).toContain('DATA_CLASS_EXCEEDS_ADAPTER_LIMIT');
    expect(codes).toContain('TRAINING_POLICY_UNKNOWN');
    expect(codes).toContain('JURISDICTION_NOT_ALLOWED');
    expect(codes).toContain('ENCRYPTION_REQUIRED');
  });

  it('treats an unknown training policy as unsafe for internal data', () => {
    const adapter: AdapterDescriptor = { ...freeAi, maxDataClass: 'internal' };
    const v = checkAdapters([adapter], [{ port: 'ai_gateway', dataClasses: ['internal'] }]);
    expect(v.map((x) => x.code)).toEqual(['TRAINING_POLICY_UNKNOWN']);
  });

  it('refuses a provider that trains on content', () => {
    const adapter: AdapterDescriptor = { ...freeAi, trainsOnContent: true, maxDataClass: 'internal' };
    expect(checkAdapters([adapter], [{ port: 'ai_gateway', dataClasses: ['internal'] }]).map((x) => x.code)).toContain('PROVIDER_MAY_TRAIN_ON_CONTENT');
  });

  it('requires an explicit jurisdiction list for identifiable data', () => {
    const v = checkAdapters([localStore], [{ port: 'object_storage', dataClasses: ['identifiable_health'] }]);
    expect(v.map((x) => x.code)).toEqual(['JURISDICTION_POLICY_MISSING']);
  });

  it('accepts an in-jurisdiction, encrypting store for identifiable data', () => {
    expect(checkAdapters([localStore], [{ port: 'object_storage', dataClasses: ['identifiable_health'], allowedJurisdictions: ['IN'] }])).toEqual([]);
  });

  it('denies by default: adapter without policy, policy without adapter, duplicate adapters', () => {
    expect(checkAdapters([localStore], []).map((x) => x.code)).toEqual(['NO_POLICY_FOR_PORT']);
    expect(checkAdapters([], [{ port: 'search', dataClasses: ['internal'] }]).map((x) => x.code)).toEqual(['NO_ADAPTER_FOR_PORT']);
    const dup = checkAdapters([localStore, { ...localStore, name: 'second' }], [{ port: 'object_storage', dataClasses: ['internal'] }]);
    expect(dup.map((x) => x.code)).toContain('DUPLICATE_ADAPTER');
  });

  it('assert throws so the application refuses to start', () => {
    expect(() => assertAdaptersCompatible([freeAi], [{ port: 'ai_gateway', dataClasses: ['internal'] }])).toThrow(/Adapter policy check failed/);
    expect(() => assertAdaptersCompatible([freeAi], [{ port: 'ai_gateway', dataClasses: ['synthetic'] }])).not.toThrow();
  });
});
