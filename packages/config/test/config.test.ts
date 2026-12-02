import { describe, expect, it } from 'vitest';
import { ConfigError, SYNTHETIC_BANNER, loadConfig } from '../src/index.js';

const run = (env: Record<string, string>) => () => loadConfig(env);

describe('pathway content storage switch', () => {
  it('is off unless set to true, and refuses other values', () => {
    expect(loadConfig({ APP_ENV: 'test' }).pathwayContentStorage).toBe(false);
    expect(loadConfig({ APP_ENV: 'test', ALLOW_PATHWAY_CONTENT_STORAGE: 'true' }).pathwayContentStorage).toBe(true);
    expect(() => loadConfig({ APP_ENV: 'test', ALLOW_PATHWAY_CONTENT_STORAGE: 'maybe' })).toThrow(/ALLOW_PATHWAY_CONTENT_STORAGE must be/);
  });
});

describe('test clinical scope switch', () => {
  it('is off by default and on only when set to true', () => {
    expect(loadConfig({ APP_ENV: 'test' }).testClinicalScope).toBe(false);
    expect(loadConfig({ APP_ENV: 'test', TEST_CLINICAL_SCOPE: 'true' }).testClinicalScope).toBe(true);
  });
  it('refuses other values, and refuses to exist in production or with real data', () => {
    expect(() => loadConfig({ APP_ENV: 'test', TEST_CLINICAL_SCOPE: 'yes' })).toThrow(/TEST_CLINICAL_SCOPE must be/);
    expect(() => loadConfig({ APP_ENV: 'production', DATA_MODE: 'real', REAL_DATA_GATE_REF: 'GATE-2027-001', TEST_CLINICAL_SCOPE: 'true' })).toThrow(/must never exist in production/);
  });
});

describe('test login switch', () => {
  const secret = 'S'.repeat(32);
  it('is off by default and on when a long enough secret is set', () => {
    expect(loadConfig({ APP_ENV: 'test' }).testLoginEnabled).toBe(false);
    expect(loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: secret }).testLoginEnabled).toBe(true);
  });
  it('refuses a short secret', () => {
    expect(() => loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: 'short' })).toThrow(/at least 24/);
  });
  it('refuses to exist in production or with real data', () => {
    expect(() => loadConfig({ APP_ENV: 'production', DATA_MODE: 'real', REAL_DATA_GATE_REF: 'GATE-2027-001', TEST_LOGIN_SECRET: secret })).toThrow(/must never exist in production/);
    expect(() => loadConfig({ APP_ENV: 'production', TEST_LOGIN_SECRET: secret })).toThrow();
  });
  it('does not keep the secret in the config object', () => {
    expect(JSON.stringify(loadConfig({ APP_ENV: 'test', TEST_LOGIN_SECRET: secret }))).not.toContain(secret);
  });
});

describe('diagnostics switch', () => {
  it('is off by default and on only when set to true', () => {
    expect(loadConfig({ APP_ENV: 'test' }).diagnostics).toBe(false);
    expect(loadConfig({ APP_ENV: 'test', DIAGNOSTICS: 'true' }).diagnostics).toBe(true);
    expect(loadConfig({ APP_ENV: 'test', DIAGNOSTICS: 'false' }).diagnostics).toBe(false);
  });
  it('refuses other values and refuses to run with real data', () => {
    expect(() => loadConfig({ APP_ENV: 'test', DIAGNOSTICS: 'yes' })).toThrow(/DIAGNOSTICS must be/);
    expect(() => loadConfig({ APP_ENV: 'production', DATA_MODE: 'real', REAL_DATA_GATE_REF: 'GATE-2027-001', DIAGNOSTICS: 'true' })).toThrow(/DIAGNOSTICS is allowed only with synthetic data/);
  });
});

describe('database address variables', () => {
  it('counts either APP_DATABASE_URL or DATABASE_URL as a configured database', () => {
    expect(loadConfig({ APP_ENV: 'test', APP_DATABASE_URL: 'postgresql://u:p@h/d' }).databaseConfigured).toBe(true);
    expect(loadConfig({ APP_ENV: 'test', DATABASE_URL: 'postgresql://u:p@h/d' }).databaseConfigured).toBe(true);
    expect(loadConfig({ APP_ENV: 'test' }).databaseConfigured).toBe(false);
  });
  it('validates whichever of the two is set, and names it in the error', () => {
    expect(() => loadConfig({ APP_ENV: 'test', APP_DATABASE_URL: 'db-host-only' })).toThrow(/APP_DATABASE_URL must be a PostgreSQL connection string/);
    expect(() => loadConfig({ APP_ENV: 'test', DATABASE_URL: 'db-host-only' })).toThrow(/DATABASE_URL must be a PostgreSQL connection string/);
  });
});

describe('configuration guard', () => {
  it('defaults to synthetic data and shows the banner', () => {
    const c = loadConfig({ APP_ENV: 'test' });
    expect(c.dataMode).toBe('synthetic');
    expect(c.synthetic).toBe(true);
    expect(c.banner).toBe(SYNTHETIC_BANNER);
    expect(c.port).toBe(8080);
  });

  it('requires a valid APP_ENV, port, AI provider and database string', () => {
    expect(run({})).toThrow(ConfigError);
    expect(run({ APP_ENV: 'prod' })).toThrow(ConfigError);
    expect(run({ APP_ENV: 'test', PORT: '70000' })).toThrow(ConfigError);
    expect(run({ APP_ENV: 'test', AI_PROVIDER: 'whatever' })).toThrow(ConfigError);
    expect(run({ APP_ENV: 'test', DATABASE_URL: 'mysql://x' })).toThrow(ConfigError);
    expect(loadConfig({ APP_ENV: 'test', DATABASE_URL: 'postgresql://u:p@h/db' }).databaseConfigured).toBe(true);
  });

  it('refuses real data in every environment except production', () => {
    for (const env of ['development', 'test', 'staging']) {
      expect(run({ APP_ENV: env, DATA_MODE: 'real', REAL_DATA_GATE_REF: 'GATE-2027-001' })).toThrow(/only in production/);
    }
  });

  it('refuses real data in production without a gate reference', () => {
    expect(run({ APP_ENV: 'production', DATA_MODE: 'real' })).toThrow(/REAL_DATA_GATE_REF/);
  });

  it('allows production with real data only when a gate reference is given', () => {
    const c = loadConfig({ APP_ENV: 'production', DATA_MODE: 'real', REAL_DATA_GATE_REF: 'GATE-2027-001' });
    expect(c.synthetic).toBe(false);
    expect(c.banner).toBeNull();
  });

  it('refuses to run production in synthetic mode', () => {
    expect(run({ APP_ENV: 'production' })).toThrow(/synthetic mode/);
  });

  it('allows a free-tier AI provider only with synthetic data', () => {
    expect(loadConfig({ APP_ENV: 'staging', AI_PROVIDER: 'free_tier' }).aiProvider).toBe('free_tier');
    expect(run({ APP_ENV: 'production', DATA_MODE: 'real', REAL_DATA_GATE_REF: 'GATE-2027-001', AI_PROVIDER: 'free_tier' })).toThrow(/free-tier AI/);
  });

  it('rejects malformed gate references and returns a frozen object', () => {
    expect(run({ APP_ENV: 'production', DATA_MODE: 'real', REAL_DATA_GATE_REF: 'x' })).toThrow(ConfigError);
    expect(Object.isFrozen(loadConfig({ APP_ENV: 'test' }))).toBe(true);
  });

  it('reports every problem at once', () => {
    try {
      loadConfig({ APP_ENV: 'nope', PORT: '0' });
      throw new Error('should not reach');
    } catch (e) {
      expect(e).toBeInstanceOf(ConfigError);
      expect((e as ConfigError).issues.length).toBeGreaterThanOrEqual(2);
    }
  });
});
