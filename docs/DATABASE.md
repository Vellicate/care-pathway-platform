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

## How the application uses it

All tenant data access goes through `withTenant(pool, { tenantId, dataMode, appRole }, fn)`. It opens a transaction, switches to the unprivileged role, and sets the tenant and data-mode context for that transaction only, so nothing leaks to the next user of a pooled connection.

## Setting up a database

1. An administrator runs `provisionAppRole` once (it creates the `care_app` role without login).
2. Grant `care_app` to the login role the application connects as (`GRANT care_app TO <login_role>`), so `SET LOCAL ROLE care_app` works.
3. Run `migrate(pool)`. It is forward-only, runs each migration in a transaction, holds an advisory lock, and refuses to continue if an applied migration was edited.

## Running the tests

- `npm run test:unit` needs no database.
- `npm test` (and `npm run verify`) also runs the database tests. They need a **throwaway** PostgreSQL superuser connection in `TEST_DATABASE_URL` and create and drop their own uniquely named databases. They fail loudly, and never skip, when it is missing. CI provides a PostgreSQL 18 container.

## Open points (spike S0, on Render's free PostgreSQL)

- Whether the free database's user may `CREATE ROLE` and `CREATE EXTENSION`. If it cannot create `care_app`, the application can connect as the owner: row-level security is forced, so the owner is still subject to it, but the owner can change policies, so this is acceptable for the test tier only.
- Free databases have no backups and expire after 30 days (rotation rehearsal, design pack DP-02).
- Tested here on PostgreSQL 16; CI runs 18. Treat 18 as unverified until the first CI run passes.
