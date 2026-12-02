# Care Pathway platform

Greenfield build of Care Pathway India under the master prompt (v4.5 approved; v4.6 in draft) and the approved design pack (DP-00 to DP-11).

> **Synthetic data only.** Nothing in this repository may contain real patient data, real credentials or real personal identifiers. The application refuses to start with real data in any environment except production **and** only with a real-data gate reference. No such gate has been passed. See `docs/SYNTHETIC_DATA_POLICY.md`.

## Status (step 3 of master prompt section 18, increments 1 and 2)

Built and tested:

| Area | What exists | Design pack |
|---|---|---|
| Ports and adapters | The 14 ports, data classes, adapter capability descriptor, and a start-up check that refuses an adapter that cannot prove it may handle the data class (`packages/ports`) | DP-08 section 1 |
| Audit | Append-only, hash-chained audit log that accepts identifiers only and detects tampering (`packages/audit`) | DP-03 section 10 |
| Package lifecycle | The single lifecycle vocabulary, immutable released packages, and the release rules: uploader cannot approve, owner cannot be the only reviewer, a different second reviewer, an independent third reviewer, exact-hash approvals, placeholders accepted by the owner, evidence recorded (`packages/package-lifecycle`) | DP-03 section 5, DP-04 |
| Configuration guard | Fail-closed start-up rules for environment, data mode, real-data gate and free-tier AI (`packages/config`) | DP-02 section 3 |
| Service shell | Minimal HTTP service with health and readiness, security headers, the synthetic-data banner, correlation ids and audited requests (`apps/api`) | DP-02 |
| Repository protections | Architecture rules, synthetic-data and secret scan, smoke test of the built service, CI workflow, dependency updates (`tools`, `.github`) | DP-01, DP-09 |
| Access-control policy | Deny-by-default decisions with reasons and obligations: tenant and data-mode isolation, strong and fresh step-up for privileged actions, separation of duties, no self-granted roles, break-glass read with mandatory review. **Clinical record access is denied for every role** until the scope-of-practice matrix (D7) is supplied (`packages/policy`) | DP-03 section 4 |
| Sessions | Opaque tokens stored as hashes, refresh rotation with theft detection (reuse revokes the session), device binding, idle and absolute timeouts, step-up (`packages/sessions`) | DP-03 section 3 |
| ZIP importer, stages 1 to 8 with stored imports, decisions and a review screen | Strict ZIP reader; hostile-name, bomb, link, macro, email, nested-archive, XML and picture controls; sandboxed worker; strict XML reader; Word files read into a canonical form with provenance and a content hash; hub proposals, link resolution (nothing followed), shared library with base-and-extension proposals; imports stored (opt-in) with append-only decisions and a worklist of what is left to decide; a review screen with upload (`/ui`: no JavaScript, test sign-in, checked in a real browser); command-line and API checks; corpus report; verified on the real corpus (`packages/zip-intake`, `docs/IMPORTER.md`) | DP-04 |
| Clinical record shell | Patients, care relationships and an append-only, hash-chained history per patient (encounters, notes, corrections) on PostgreSQL; strict input rules; no existence oracle; synthetic-only guards; a stand-in scope switch for testing because the scope-of-practice matrix (D7) is not supplied (`packages/clinical-record`, `packages/adapters-postgres`, `apps/api`, `scripts/voroa-test-records.ps1`) | DP-03, DP-04 |
| Protected API | `/v0/me`, `/v0/audit`, `/v0/admin/roles` with PostgreSQL sessions, roles and audit inside row-level security; tenant-aware foreign keys; a clearly labelled synthetic-only test login and step-up (`apps/api`, `packages/adapters-postgres`, `scripts/voroa-test-api.ps1`) | DP-03 |
| Application login and database self-check | `npm run db:setup` creates a limited login (never a superuser), the service refuses to start with a superuser or bypass-RLS login, and `/readyz` reports the database state (`packages/adapters-postgres`, `tools/db`, `scripts/voroa-db-setup.ps1`) | DP-08, DP-03 |
| PostgreSQL layer | Forward-only migrations, tenant isolation by forced row-level security, data-mode trigger, append-only hash-chained audit table, least-privilege application role (`packages/adapters-postgres`, see `docs/DATABASE.md`) | DP-08 section 8, DP-03 |
| Test-tier definition | Draft Render blueprint, **not yet applied or validated** (`infra/render.yaml`) | DP-02 |

Not built yet (next increments, in this order): passkey sign-in through the identity provider (needs the spike; the test login is only a scaffold); importer stages 9 to 13 (candidate rules, review and release) and clinical content structures (pathway packages); the real scope-of-practice matrix; the platform spike. No clinical endpoints exist. No clinical content is in this repository.

## Commands

```
npm ci
npm run verify      # typecheck, tests, architecture rules, synthetic scan, build, smoke test
npm run test:unit   # tests without a database (database tests need TEST_DATABASE_URL, see docs/DATABASE.md)
```

Requires Node 22. The single build output is `apps/api/dist/main.mjs`.

## Rules that the tools enforce

1. Business code imports no cloud or vendor SDK; adapters live in `packages/adapters-*` (`npm run arch-check`).
2. Every new third-party dependency is a reviewed decision recorded in `.architecture.json`.
3. Real-looking Aadhaar-style and ABHA-style numbers, Indian mobile numbers, non-example emails and secrets fail the build (`npm run synthetic-scan`).
4. The built service must refuse unsafe configurations and say why (`npm run smoke`).
5. Audit events carry identifiers only, never free text.

## Where things are

- `packages/*` pure domain and policy code (no third-party imports)
- `apps/api` the service shell
- `tools/*` architecture check, synthetic scan, smoke test
- `infra/` environment definitions
- `docs/` decisions, policies and setup guides (`HOSTING_VOROA.md` for the test environment and deploys)
