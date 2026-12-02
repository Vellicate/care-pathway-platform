/**
 * Environment configuration with fail-closed rules (design pack DP-02, ENV-01, master prompt core rules 2 and 3).
 *
 * - Every environment except production is synthetic-data only.
 * - Real data is refused everywhere unless the environment is production AND a real-data gate
 *   reference is supplied. No such reference exists yet, so the application cannot start with real data.
 * - Production never runs in synthetic mode: synthetic data belongs in staging or test.
 * - A free-tier AI provider is allowed only with synthetic data.
 */
export const APP_ENVS = ['development', 'test', 'staging', 'production'] as const;
export type AppEnv = (typeof APP_ENVS)[number];
export type DataMode = 'synthetic' | 'real';
export type AiProvider = 'none' | 'free_tier' | 'approved';

export interface AppConfig {
  readonly env: AppEnv;
  readonly dataMode: DataMode;
  readonly synthetic: boolean;
  readonly port: number;
  readonly aiProvider: AiProvider;
  readonly databaseConfigured: boolean;
  readonly realDataGateRef: string | null;
  /** Test-tier aid: /readyz also shows the cause of a database failure and a safe description of the saved address. Synthetic data only. */
  readonly diagnostics: boolean;
  /** Test tier only: a shared-secret login for synthetic users exists. The secret itself is never kept in the config object. */
  readonly testLoginEnabled: boolean;
  /** Test tier only: a stand-in for the scope-of-practice matrix (D7), so synthetic clinical records can be exercised. */
  readonly testClinicalScope: boolean;
  /** Opt-in: keep uploaded pathway documents (the importer's originals) in the database. Not patient data, but it changes what the database holds. */
  readonly pathwayContentStorage: boolean;
  /** Shown on every screen and report while data is synthetic (ENV-01). */
  readonly banner: string | null;
}

export class ConfigError extends Error {
  readonly issues: readonly string[];
  constructor(issues: readonly string[]) {
    super(`Invalid configuration: ${issues.join('; ')}`);
    this.name = 'ConfigError';
    this.issues = issues;
  }
}

export const SYNTHETIC_BANNER = 'TEST: synthetic data only. Do not enter real patient information.';
const GATE_REF = /^[A-Za-z0-9][A-Za-z0-9_.:-]{5,63}$/;

type Env = Readonly<Record<string, string | undefined>>;

export function loadConfig(env: Env): AppConfig {
  const issues: string[] = [];

  const appEnv = env['APP_ENV'];
  if (!appEnv || !(APP_ENVS as readonly string[]).includes(appEnv)) {
    issues.push(`APP_ENV must be one of ${APP_ENVS.join(', ')}.`);
  }

  const rawMode = env['DATA_MODE'] ?? 'synthetic';
  if (rawMode !== 'synthetic' && rawMode !== 'real') issues.push('DATA_MODE must be "synthetic" or "real".');

  const rawPort = env['PORT'] ?? '8080';
  const port = Number(rawPort);
  if (!Number.isInteger(port) || port < 1 || port > 65535) issues.push('PORT must be an integer from 1 to 65535.');

  const rawAi = env['AI_PROVIDER'] ?? 'none';
  if (rawAi !== 'none' && rawAi !== 'free_tier' && rawAi !== 'approved') issues.push('AI_PROVIDER must be "none", "free_tier" or "approved".');

  // APP_DATABASE_URL (the application's limited login) wins over DATABASE_URL, which a hosting platform may
  // fill in by itself with the administrator address. Whichever is used must be a PostgreSQL address.
  const dbUrl = env['APP_DATABASE_URL'] || env['DATABASE_URL'];
  for (const name of ['APP_DATABASE_URL', 'DATABASE_URL'] as const) {
    const v = env[name];
    if (v !== undefined && v !== '' && !/^postgres(ql)?:\/\//.test(v.trim())) issues.push(`${name} must be a PostgreSQL connection string.`);
  }

  const rawDiag = env['DIAGNOSTICS'];
  if (rawDiag !== undefined && rawDiag !== '' && rawDiag !== 'true' && rawDiag !== 'false') issues.push('DIAGNOSTICS must be "true" or "false".');

  const rawScope = env['TEST_CLINICAL_SCOPE'];
  if (rawScope !== undefined && rawScope !== '' && rawScope !== 'true' && rawScope !== 'false') issues.push('TEST_CLINICAL_SCOPE must be "true" or "false".');

  const rawStore = env['ALLOW_PATHWAY_CONTENT_STORAGE'];
  if (rawStore !== undefined && rawStore !== '' && rawStore !== 'true' && rawStore !== 'false') issues.push('ALLOW_PATHWAY_CONTENT_STORAGE must be "true" or "false".');

  const testSecret = env['TEST_LOGIN_SECRET'];
  if (testSecret !== undefined && testSecret !== '' && testSecret.length < 24) issues.push('TEST_LOGIN_SECRET must be at least 24 characters.');

  const gate = env['REAL_DATA_GATE_REF']?.trim() || null;
  if (gate !== null && !GATE_REF.test(gate)) issues.push('REAL_DATA_GATE_REF must look like an approval reference (6 to 64 identifier characters).');

  if (issues.length === 0) {
    const e = appEnv as AppEnv;
    const mode = rawMode as DataMode;
    if (mode === 'real') {
      if (e !== 'production') issues.push('Real data is allowed only in production; every other environment is synthetic only.');
      if (gate === null) issues.push('Real data requires REAL_DATA_GATE_REF, the reference of the passed real-data gate (master prompt section 1A).');
    }
    if (e === 'production' && mode === 'synthetic') issues.push('Production must not run in synthetic mode; use staging for synthetic data.');
    if (rawAi === 'free_tier' && mode !== 'synthetic') issues.push('A free-tier AI provider is allowed only with synthetic data.');
    if (rawDiag === 'true' && mode !== 'synthetic') issues.push('DIAGNOSTICS is allowed only with synthetic data.');
    if (rawScope === 'true' && (e === 'production' || mode !== 'synthetic')) issues.push('TEST_CLINICAL_SCOPE (the stand-in scope of practice) must never exist in production or with real data.');
    if (testSecret && (e === 'production' || mode !== 'synthetic')) issues.push('TEST_LOGIN_SECRET (the test login) must never exist in production or with real data.');
  }

  if (issues.length > 0) throw new ConfigError(issues);

  const mode = rawMode as DataMode;
  return Object.freeze({
    env: appEnv as AppEnv,
    dataMode: mode,
    synthetic: mode === 'synthetic',
    port,
    aiProvider: rawAi as AiProvider,
    databaseConfigured: Boolean(dbUrl),
    realDataGateRef: gate,
    diagnostics: rawDiag === 'true',
    testLoginEnabled: Boolean(testSecret),
    testClinicalScope: rawScope === 'true',
    pathwayContentStorage: rawStore === 'true',
    banner: mode === 'synthetic' ? SYNTHETIC_BANNER : null,
  });
}
