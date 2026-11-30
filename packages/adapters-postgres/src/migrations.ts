/**
 * Forward-only schema migrations. A migration is never edited after it has been applied anywhere:
 * the runner stores a checksum and refuses to continue if an applied migration changed.
 * The application role must exist before migrating (see provisionAppRole).
 */
export interface Migration {
  readonly version: string;
  readonly name: string;
  readonly sql: string;
}

const foundation = `
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'care_app') THEN
    RAISE EXCEPTION 'Role care_app does not exist. Create it first (provisionAppRole or: CREATE ROLE care_app NOLOGIN) and grant it to the login role the application uses.';
  END IF;
END $$;

CREATE EXTENSION IF NOT EXISTS pgcrypto;
CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- Tenant and data-mode context, set per transaction by the application (see withTenant).
CREATE OR REPLACE FUNCTION cp.current_tenant() RETURNS uuid LANGUAGE sql STABLE AS
$$ SELECT nullif(current_setting('care_pathway.tenant_id', true), '')::uuid $$;

-- The database itself refuses synthetic rows in real mode, real rows in synthetic mode, and any write
-- when the mode has not been declared (design pack DP-02, ENV-01).
CREATE OR REPLACE FUNCTION cp.enforce_data_mode() RETURNS trigger LANGUAGE plpgsql AS
$$
DECLARE mode text := current_setting('care_pathway.data_mode', true);
BEGIN
  IF mode IS NULL OR mode = '' THEN
    RAISE EXCEPTION 'care_pathway.data_mode is not set; refusing to write' USING ERRCODE = 'check_violation';
  END IF;
  IF mode NOT IN ('synthetic', 'real') THEN
    RAISE EXCEPTION 'care_pathway.data_mode must be synthetic or real' USING ERRCODE = 'check_violation';
  END IF;
  IF mode = 'synthetic' AND NEW.synthetic IS NOT TRUE THEN
    RAISE EXCEPTION 'non-synthetic row refused in synthetic data mode' USING ERRCODE = 'check_violation';
  END IF;
  IF mode = 'real' AND NEW.synthetic IS NOT FALSE THEN
    RAISE EXCEPTION 'synthetic row refused in real data mode' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE OR REPLACE FUNCTION cp.forbid_change() RETURNS trigger LANGUAGE plpgsql AS
$$ BEGIN RAISE EXCEPTION '% on % is not allowed: the table is append-only', TG_OP, TG_TABLE_NAME USING ERRCODE = 'insufficient_privilege'; END $$;

CREATE TABLE cp.tenant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 200),
  synthetic boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE cp.app_user (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  display_name text NOT NULL CHECK (length(display_name) BETWEEN 1 AND 200),
  synthetic boolean NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX app_user_tenant_idx ON cp.app_user (tenant_id);

-- Hash-chained audit log, one chain per tenant. Identifiers only: no free text columns.
CREATE TABLE cp.audit_event (
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  sequence bigint NOT NULL CHECK (sequence >= 0),
  at_iso text NOT NULL,
  previous_hash text NOT NULL CHECK (length(previous_hash) = 64),
  hash text NOT NULL CHECK (length(hash) = 64),
  actor_id text NOT NULL,
  action text NOT NULL,
  resource_type text NOT NULL,
  resource_id text NOT NULL,
  outcome text NOT NULL CHECK (outcome IN ('success', 'denied', 'failure')),
  correlation_id text NOT NULL,
  refs jsonb,
  PRIMARY KEY (tenant_id, sequence)
);

CREATE TRIGGER tenant_data_mode BEFORE INSERT OR UPDATE ON cp.tenant FOR EACH ROW EXECUTE FUNCTION cp.enforce_data_mode();
CREATE TRIGGER app_user_data_mode BEFORE INSERT OR UPDATE ON cp.app_user FOR EACH ROW EXECUTE FUNCTION cp.enforce_data_mode();
CREATE TRIGGER audit_event_no_update BEFORE UPDATE OR DELETE ON cp.audit_event FOR EACH ROW EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER audit_event_no_truncate BEFORE TRUNCATE ON cp.audit_event FOR EACH STATEMENT EXECUTE FUNCTION cp.forbid_change();

-- Row-level security: a row is visible and writable only inside its own tenant context. Forced, so the
-- table owner is subject to it as well. With no tenant context, no rows are visible (fail closed).
ALTER TABLE cp.tenant ENABLE ROW LEVEL SECURITY;      ALTER TABLE cp.tenant FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.app_user ENABLE ROW LEVEL SECURITY;    ALTER TABLE cp.app_user FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.audit_event ENABLE ROW LEVEL SECURITY; ALTER TABLE cp.audit_event FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cp.tenant      USING (id = cp.current_tenant())        WITH CHECK (id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.app_user    USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.audit_event USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());

-- Least privilege for the application role: no deletes, and the audit log can only be read and appended.
REVOKE ALL ON SCHEMA cp FROM PUBLIC;
REVOKE ALL ON ALL TABLES IN SCHEMA cp FROM PUBLIC;
GRANT USAGE ON SCHEMA cp TO care_app;
GRANT SELECT, INSERT ON cp.tenant, cp.audit_event TO care_app;
GRANT SELECT, INSERT, UPDATE ON cp.app_user TO care_app;
GRANT EXECUTE ON FUNCTION cp.current_tenant() TO care_app;
`;

const ledgerRead = `
-- The application login may read which migrations are applied (used by the readiness check), nothing more.
GRANT SELECT ON cp.schema_migrations TO care_app;
`;

export const MIGRATIONS: readonly Migration[] = [
  { version: '0001', name: 'foundation', sql: foundation },
  { version: '0002', name: 'ledger_read', sql: ledgerRead },
];
