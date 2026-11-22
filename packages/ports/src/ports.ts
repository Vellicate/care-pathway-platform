/** The fourteen ports of the deployment abstraction (design pack DP-08, DEP-02). The database is not behind a port. */
export const PORT_NAMES = [
  'identity',
  'object_storage',
  'ai_gateway',
  'notification',
  'search',
  'jobs',
  'configuration',
  'secrets',
  'key_management',
  'audit_sink',
  'trusted_time',
  'content_scanning',
  'telemetry',
  'licence_validation',
] as const;
export type PortName = (typeof PORT_NAMES)[number];
