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

const directoryAndSessions = `
-- Roles per user, sessions and session tokens. All tenant-scoped, with forced row-level security.
-- Foreign keys include the tenant: PostgreSQL checks foreign keys without applying row-level security, so a plain
-- reference to a user id would let a row in one tenant point at a user of another tenant.
ALTER TABLE cp.app_user ADD CONSTRAINT app_user_tenant_id_key UNIQUE (tenant_id, id);

CREATE TABLE cp.role_assignment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  user_id uuid NOT NULL,
  role text NOT NULL CHECK (role IN ('clinician','nurse','author','clinical_owner','second_reviewer','independent_safety_reviewer','specialty_reviewer','administrator','support')),
  granted_by uuid,
  granted_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  UNIQUE (tenant_id, user_id, role),
  FOREIGN KEY (tenant_id, user_id) REFERENCES cp.app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, granted_by) REFERENCES cp.app_user (tenant_id, id)
);
CREATE INDEX role_assignment_user_idx ON cp.role_assignment (tenant_id, user_id);

CREATE TABLE cp.session (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  user_id uuid NOT NULL,
  device_id text NOT NULL,
  session_class text NOT NULL CHECK (session_class IN ('standard','privileged')),
  auth_assurance text NOT NULL CHECK (auth_assurance IN ('none','basic','strong')),
  device_trusted boolean NOT NULL DEFAULT false,
  step_up_at timestamptz,
  created_at timestamptz NOT NULL,
  last_activity_at timestamptz NOT NULL,
  absolute_expires_at timestamptz NOT NULL,
  revoked_at timestamptz,
  revoked_reason text,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES cp.app_user (tenant_id, id)
);
CREATE INDEX session_user_idx ON cp.session (tenant_id, user_id);

-- Only SHA-256 hashes of tokens are stored, never the tokens themselves.
CREATE TABLE cp.session_token (
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  hash text NOT NULL CHECK (length(hash) = 64),
  session_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('access','refresh')),
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  PRIMARY KEY (tenant_id, hash),
  FOREIGN KEY (tenant_id, session_id) REFERENCES cp.session (tenant_id, id)
);
CREATE INDEX session_token_session_idx ON cp.session_token (tenant_id, session_id);

ALTER TABLE cp.role_assignment ENABLE ROW LEVEL SECURITY;  ALTER TABLE cp.role_assignment FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.session ENABLE ROW LEVEL SECURITY;          ALTER TABLE cp.session FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.session_token ENABLE ROW LEVEL SECURITY;    ALTER TABLE cp.session_token FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cp.role_assignment USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.session         USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.session_token   USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());

REVOKE ALL ON cp.role_assignment, cp.session, cp.session_token FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON cp.role_assignment, cp.session, cp.session_token TO care_app;
`;

const patientsAndHistory = `
-- A row's synthetic flag must also match its tenant's: a real-mode session cannot write real rows into a synthetic
-- tenant, nor synthetic rows into a real one. (Replaces the function from the first migration; the tenant table itself is skipped.)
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
  IF TG_TABLE_NAME <> 'tenant' THEN
    PERFORM 1 FROM cp.tenant t WHERE t.id = NEW.tenant_id AND t.synthetic IS NOT DISTINCT FROM NEW.synthetic;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'row synthetic flag does not match its tenant' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  RETURN NEW;
END $$;

-- Patients, care relationships and an append-only, hash-chained history per patient. Tenant-scoped, forced
-- row-level security, tenant-aware foreign keys, the data-mode guard, and no way to change or delete history.
CREATE TABLE cp.patient (
  id uuid PRIMARY KEY,
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  synthetic boolean NOT NULL,
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES cp.app_user (tenant_id, id)
);

CREATE TABLE cp.care_relationship (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  patient_id uuid NOT NULL,
  user_id uuid NOT NULL,
  started_at timestamptz NOT NULL DEFAULT now(),
  ended_at timestamptz,
  UNIQUE (tenant_id, patient_id, user_id),
  FOREIGN KEY (tenant_id, patient_id) REFERENCES cp.patient (tenant_id, id),
  FOREIGN KEY (tenant_id, user_id) REFERENCES cp.app_user (tenant_id, id)
);
CREATE INDEX care_relationship_user_idx ON cp.care_relationship (tenant_id, user_id) WHERE ended_at IS NULL;

CREATE TABLE cp.patient_event (
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  patient_id uuid NOT NULL,
  sequence bigint NOT NULL CHECK (sequence >= 0),
  id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('patient.registered','encounter.opened','encounter.closed','note.added','correction.added')),
  encounter_id uuid,
  recorded_by uuid NOT NULL,
  recorded_at_iso text NOT NULL,
  payload jsonb NOT NULL,
  corrects_event_id uuid,
  previous_hash text NOT NULL CHECK (length(previous_hash) = 64),
  hash text NOT NULL CHECK (length(hash) = 64),
  synthetic boolean NOT NULL,
  PRIMARY KEY (tenant_id, patient_id, sequence),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, patient_id) REFERENCES cp.patient (tenant_id, id),
  FOREIGN KEY (tenant_id, recorded_by) REFERENCES cp.app_user (tenant_id, id),
  FOREIGN KEY (tenant_id, corrects_event_id) REFERENCES cp.patient_event (tenant_id, id)
);

CREATE TRIGGER patient_data_mode BEFORE INSERT OR UPDATE ON cp.patient FOR EACH ROW EXECUTE FUNCTION cp.enforce_data_mode();
CREATE TRIGGER patient_event_data_mode BEFORE INSERT OR UPDATE ON cp.patient_event FOR EACH ROW EXECUTE FUNCTION cp.enforce_data_mode();
CREATE TRIGGER patient_no_change BEFORE UPDATE OR DELETE ON cp.patient FOR EACH ROW EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER patient_event_no_change BEFORE UPDATE OR DELETE ON cp.patient_event FOR EACH ROW EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER patient_event_no_truncate BEFORE TRUNCATE ON cp.patient_event FOR EACH STATEMENT EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER patient_no_truncate BEFORE TRUNCATE ON cp.patient FOR EACH STATEMENT EXECUTE FUNCTION cp.forbid_change();

ALTER TABLE cp.patient ENABLE ROW LEVEL SECURITY;           ALTER TABLE cp.patient FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.care_relationship ENABLE ROW LEVEL SECURITY; ALTER TABLE cp.care_relationship FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.patient_event ENABLE ROW LEVEL SECURITY;     ALTER TABLE cp.patient_event FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cp.patient           USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.care_relationship USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.patient_event     USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());

REVOKE ALL ON cp.patient, cp.care_relationship, cp.patient_event FROM PUBLIC;
GRANT SELECT, INSERT ON cp.patient, cp.patient_event TO care_app;
GRANT SELECT, INSERT, UPDATE ON cp.care_relationship TO care_app;
`;

const imports = `
-- Stored imports (decision D68: PostgreSQL as the test tier's stand-in behind the ImportStore and ObjectStore ports).
-- Three append-only, tenant-isolated tables: the original upload (only for accepted uploads, content-addressed), the import
-- job with its report (identical bytes, importer version and limits give one job: AT-15), and the decisions people record.
-- These hold pathway documents, which are not patient data, so the patient data-mode guard does not apply; storing them is
-- opt-in in the service (ALLOW_PATHWAY_CONTENT_STORAGE).
CREATE TABLE cp.import_object (
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  sha256 text NOT NULL CHECK (length(sha256) = 64),
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  content bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, sha256),
  CHECK (octet_length(content) = size_bytes)
);

CREATE TABLE cp.import_job (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  uploaded_by uuid NOT NULL,
  upload_name text NOT NULL CHECK (length(upload_name) <= 120),
  sha256 text NOT NULL CHECK (length(sha256) = 64),
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  status text NOT NULL CHECK (status IN ('accepted', 'refused')),
  importer_version text NOT NULL,
  limits_profile text NOT NULL CHECK (limits_profile IN ('test', 'production')),
  object_stored boolean NOT NULL,
  report jsonb NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, sha256, importer_version, limits_profile),
  FOREIGN KEY (tenant_id, uploaded_by) REFERENCES cp.app_user (tenant_id, id),
  CHECK (NOT object_stored OR status = 'accepted')
);

CREATE TABLE cp.import_decision (
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  import_id uuid NOT NULL,
  kind text NOT NULL CHECK (kind IN ('hub', 'link', 'conflict', 'duplicate', 'library')),
  subject text NOT NULL CHECK (length(subject) BETWEEN 1 AND 700),
  choice jsonb NOT NULL,
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  decided_by uuid NOT NULL,
  decided_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, import_id) REFERENCES cp.import_job (tenant_id, id),
  FOREIGN KEY (tenant_id, decided_by) REFERENCES cp.app_user (tenant_id, id)
);
CREATE INDEX import_decision_import_idx ON cp.import_decision (tenant_id, import_id, seq);

CREATE TRIGGER import_object_no_change BEFORE UPDATE OR DELETE ON cp.import_object FOR EACH ROW EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER import_job_no_change BEFORE UPDATE OR DELETE ON cp.import_job FOR EACH ROW EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER import_decision_no_change BEFORE UPDATE OR DELETE ON cp.import_decision FOR EACH ROW EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER import_object_no_truncate BEFORE TRUNCATE ON cp.import_object FOR EACH STATEMENT EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER import_job_no_truncate BEFORE TRUNCATE ON cp.import_job FOR EACH STATEMENT EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER import_decision_no_truncate BEFORE TRUNCATE ON cp.import_decision FOR EACH STATEMENT EXECUTE FUNCTION cp.forbid_change();

ALTER TABLE cp.import_object ENABLE ROW LEVEL SECURITY;   ALTER TABLE cp.import_object FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.import_job ENABLE ROW LEVEL SECURITY;      ALTER TABLE cp.import_job FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.import_decision ENABLE ROW LEVEL SECURITY; ALTER TABLE cp.import_decision FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cp.import_object   USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.import_job      USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.import_decision USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());

REVOKE ALL ON cp.import_object, cp.import_job, cp.import_decision FROM PUBLIC;
GRANT SELECT, INSERT ON cp.import_object, cp.import_job, cp.import_decision TO care_app;
`;

const candidateDecisions = `
-- Decision kind "candidate": the clinical owner's review of a candidate rule (needs a rule, or information only). Append-only like the rest.
ALTER TABLE cp.import_decision DROP CONSTRAINT import_decision_kind_check;
ALTER TABLE cp.import_decision ADD CONSTRAINT import_decision_kind_check CHECK (kind IN ('hub', 'link', 'conflict', 'duplicate', 'library', 'candidate'));
`;

const rules = `
-- Structured rules (HAZ-33): a rule, its immutable versions, and the reviews of those versions. Append-only. A rule is data, never code.
CREATE TABLE cp.rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL REFERENCES cp.tenant(id),
  kind text NOT NULL CHECK (kind IN ('score')),
  name text NOT NULL CHECK (length(name) BETWEEN 1 AND 120),
  created_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, created_by) REFERENCES cp.app_user (tenant_id, id)
);
CREATE TABLE cp.rule_version (
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  version integer NOT NULL CHECK (version >= 1),
  definition jsonb NOT NULL,
  golden jsonb NOT NULL,
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  authored_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, rule_id, version),
  FOREIGN KEY (tenant_id, rule_id) REFERENCES cp.rule (tenant_id, id),
  FOREIGN KEY (tenant_id, authored_by) REFERENCES cp.app_user (tenant_id, id)
);
CREATE TABLE cp.rule_review (
  seq bigint GENERATED ALWAYS AS IDENTITY UNIQUE,
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  version integer NOT NULL,
  hash text NOT NULL CHECK (hash ~ '^[0-9a-f]{64}$'),
  decision text NOT NULL CHECK (decision IN ('approve', 'changes_requested')),
  note text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  reviewed_by uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (tenant_id, rule_id, version) REFERENCES cp.rule_version (tenant_id, rule_id, version),
  FOREIGN KEY (tenant_id, reviewed_by) REFERENCES cp.app_user (tenant_id, id)
);
CREATE INDEX rule_version_rule_idx ON cp.rule_version (tenant_id, rule_id, version);
CREATE INDEX rule_review_rule_idx ON cp.rule_review (tenant_id, rule_id, seq);

-- Whatever the application does, the database refuses a review by the version's author and a review that does not carry the version's hash.
CREATE FUNCTION cp.rule_review_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE v cp.rule_version;
BEGIN
  SELECT * INTO v FROM cp.rule_version WHERE tenant_id = NEW.tenant_id AND rule_id = NEW.rule_id AND version = NEW.version;
  IF NOT FOUND THEN RAISE EXCEPTION 'There is no such version to review' USING ERRCODE = '23503'; END IF;
  IF v.authored_by = NEW.reviewed_by THEN RAISE EXCEPTION 'The author of a version cannot review it' USING ERRCODE = '23514'; END IF;
  IF v.hash <> NEW.hash THEN RAISE EXCEPTION 'A review must carry the hash of the version it reviews' USING ERRCODE = '23514'; END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER rule_review_guard BEFORE INSERT ON cp.rule_review FOR EACH ROW EXECUTE FUNCTION cp.rule_review_guard();

CREATE TRIGGER rule_no_change BEFORE UPDATE OR DELETE ON cp.rule FOR EACH ROW EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER rule_version_no_change BEFORE UPDATE OR DELETE ON cp.rule_version FOR EACH ROW EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER rule_review_no_change BEFORE UPDATE OR DELETE ON cp.rule_review FOR EACH ROW EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER rule_no_truncate BEFORE TRUNCATE ON cp.rule FOR EACH STATEMENT EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER rule_version_no_truncate BEFORE TRUNCATE ON cp.rule_version FOR EACH STATEMENT EXECUTE FUNCTION cp.forbid_change();
CREATE TRIGGER rule_review_no_truncate BEFORE TRUNCATE ON cp.rule_review FOR EACH STATEMENT EXECUTE FUNCTION cp.forbid_change();

ALTER TABLE cp.rule ENABLE ROW LEVEL SECURITY;         ALTER TABLE cp.rule FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.rule_version ENABLE ROW LEVEL SECURITY; ALTER TABLE cp.rule_version FORCE ROW LEVEL SECURITY;
ALTER TABLE cp.rule_review ENABLE ROW LEVEL SECURITY;  ALTER TABLE cp.rule_review FORCE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON cp.rule         USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.rule_version USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());
CREATE POLICY tenant_isolation ON cp.rule_review  USING (tenant_id = cp.current_tenant()) WITH CHECK (tenant_id = cp.current_tenant());

REVOKE ALL ON cp.rule, cp.rule_version, cp.rule_review FROM PUBLIC;
GRANT SELECT, INSERT ON cp.rule, cp.rule_version, cp.rule_review TO care_app;
`;

export const MIGRATIONS: readonly Migration[] = [
  { version: '0001', name: 'foundation', sql: foundation },
  { version: '0002', name: 'ledger_read', sql: ledgerRead },
  { version: '0003', name: 'directory_and_sessions', sql: directoryAndSessions },
  { version: '0004', name: 'patients_and_history', sql: patientsAndHistory },
  { version: '0005', name: 'imports', sql: imports },
  { version: '0006', name: 'candidate_decisions', sql: candidateDecisions },
  { version: '0007', name: 'rules', sql: rules },
];
