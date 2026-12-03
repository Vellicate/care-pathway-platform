# Database layer (`packages/adapters-postgres`)

PostgreSQL is the canonical database in every environment (decision D29). Target version 18; 17 accepted; 16 only for customer-managed installs (design pack DP-08 section 8). Required extensions: `pgcrypto`, `pg_trgm` (installed by the first migration) and, in a later increment, `pgvector`.

## What the first migration creates (schema `cp`)

| Object | Purpose |
|---|---|
| `tenant`, `app_user` | Tenant-scoped records; every row carries a `synthetic` flag |
| `audit_event` | Append-only, hash-chained audit log, one chain per tenant, identifiers only |
| Row-level security | On every table, **forced** (the table owner is subject to it too). No tenant context means no rows |
| Data-mode trigger | The database refuses a synthetic row in real mode, a real row in synthetic mode, and any write when the mode was not declared |
| Append-only triggers | Update, delete and truncate on `audit_event` are refused, even for a superuser |
| Privileges | The application role `care_app` can read and insert; it cannot delete, and cannot change the audit log |

## Roles, sessions and tokens (migration 0003)

`role_assignment`, `session` and `session_token` are tenant-scoped with forced row-level security. Their foreign keys **include the tenant** (for example `(tenant_id, user_id)` references `app_user (tenant_id, id)`), because PostgreSQL checks foreign keys without applying row-level security: a plain reference would let a row in one tenant point at a user of another. Session tokens are stored only as SHA-256 hashes, and a token is `<tenantId>.<random>` so the service knows which tenant context to open before it can look the token up.

## Patients and history (migrations 0004)

`patient` (registry), `care_relationship` (who may see whom) and `patient_event` (the history) are tenant-scoped with forced row-level security and tenant-aware foreign keys. `patient` and `patient_event` cannot be updated, deleted or truncated (triggers, even for a superuser); the application role can only read and insert. Each patient's events form a hash chain (`previous_hash`, `hash`), appends are serialised per patient with an advisory lock, and the store refuses to extend a history that no longer verifies. The data-mode guard now also checks that a row's synthetic flag **matches its tenant's**, so a real-mode session cannot write real rows into a synthetic tenant or the reverse.

## Stored imports (migration 0005)

`import_object` (the original upload, only for accepted uploads, content-addressed), `import_job` (the checked upload's report; one per set of identical bytes, importer version and limits) and `import_decision` (what people decide, in order, with who and when) are tenant-scoped with forced row-level security, tenant-aware foreign keys, and **no way to update, delete or truncate** (triggers, even for a superuser, including a cascading truncate); the application role can only read and insert. They hold pathway documents, which are not patient data, so the patient data-mode guard does not apply to them; storing is opt-in in the service.

### Candidate reviews (migration 0006)

Migration 0006 adds `candidate` to the kinds `import_decision` accepts (the clinical owner's review of a candidate rule). The table stays append-only. Run `scripts/voroa-db-setup.ps1` again after deploying a version that needs it.

### Rules (migration 0007)

`rule`, `rule_version` and `rule_review` hold structured rules, their immutable versions and the reviews of them (see `docs/RULES.md`). Append-only and tenant-isolated like the import tables. A trigger refuses a review by the version's author and a review that does not carry the version's hash. Run `scripts/voroa-db-setup.ps1` again after deploying a version that needs it.

## How the application uses it

All tenant data access goes through `withTenant(pool, { tenantId, dataMode, appRole }, fn)`. It opens a transaction, switches to the unprivileged role, and sets the tenant and data-mode context for that transaction only, so nothing leaks to the next user of a pooled connection.

## Setting up a database

1. An administrator runs `provisionAppRole` once (it creates the `care_app` role without login).
2. Create the application login (not a superuser, no bypass of row-level security) and grant `care_app` to it. `provisionAppLogin` / `npm run db:setup` do both.
3. Run `migrate(pool)`. It is forward-only, runs each migration in a transaction, holds an advisory lock, and refuses to continue if an applied migration was edited.

## Running the tests

- `npm run test:unit` needs no database.
- `npm test` (and `npm run verify`) also runs the database tests. They need a **throwaway** PostgreSQL superuser connection in `TEST_DATABASE_URL` and create and drop their own uniquely named databases. They fail loudly, and never skip, when it is missing. CI provides a PostgreSQL 18 container.

## Open points (spike S0, on Render's free PostgreSQL)

- **Measured on Voroa (28 Nov 2026):** `CREATE ROLE` and `CREATE EXTENSION` (pgcrypto, pg_trgm, pgvector) work for the supplied `postgres` login, which is a superuser that **bypasses row-level security**. There is **no owner fallback** on such a database: the application must use a limited login. `npm run db:setup` creates it, and the service refuses to start with a superuser or bypass-RLS login.
- Free databases have no backups and expire after 30 days (rotation rehearsal, design pack DP-02).
- Tested here on PostgreSQL 16; CI runs 18. Treat 18 as unverified until the first CI run passes.
