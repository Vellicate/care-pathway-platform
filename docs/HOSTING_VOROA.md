# Test-tier hosting on Voroa: setup and CI

**Status:** written 25 Nov 2026 from Voroa's own public documentation (voroa's marketing and docs pages). That is a self-reported source, not an independent one. Everything here is for the **test tier with synthetic data only**. It replaces the Render plan in `infra/render.yaml` (kept for reference). Production hosting with real patient data is a separate decision (D5) and is **not** settled by this guide.

## 1. What Voroa offers that matters here (as Voroa states it)

| Item | Voroa's statement |
|---|---|
| Where | Mumbai and Bangalore; billed in INR with GST invoices |
| Deploy | From GitHub, build from the repository (Node 22 is supported), or from a Dockerfile; auto-deploy per service can be switched off |
| Free plan | Up to 15 services; 750 free instance hours a month shared by services and databases; 500 build minutes; **1 team member**; free services are said not to cold-start |
| Growth plan | ₹499 a month plus GST: 5 team members, 1,500 free hours |
| Team roles | Admin, Developer, Contributor, Viewer, Billing; two-step sign-in (authenticator app or passkey) and an option to require it for the workspace; audit logs |
| PostgreSQL | Versions 18, 17 and 16. Free database: 1 GB, 256 MB RAM, 0.1 CPU, 20 connections, **no backups**, paused after 7 days without queries. Paid sizes start at ₹299 a month plus GST with nightly backups kept 7 days |
| Extensions | pgcrypto, pg_trgm and others are enabled from the dashboard; pgvector is described as paid-only. **Measured 28 Nov 2026: all three install on the free database** (see section 1A) |
| Deploy hook | A private URL: one POST request starts a deploy (used by CI below) |

**Not yet confirmed (check these first, "S0-V")**
1. Whether `CREATE EXTENSION` works from SQL or only from the dashboard. Our first migration runs `CREATE EXTENSION IF NOT EXISTS`; if you enable `pgcrypto` and `pg_trgm` in the dashboard first it does nothing.
2. Whether we can create the unprivileged role `care_app` and grant it to the login user. If not, the fallback in `docs/DATABASE.md` applies (connect as the owner; row-level security is forced for the owner too).
3. Whether the free database supports pgvector (probably not).
4. What the free "750 hours" does when used up, and whether "no cold starts" holds in practice.
5. What a deploy hook deploys (the latest commit of the configured branch, we assume) and how failures are reported.
6. Whether inbound IP rules exist on the free plan.
7. How to read runtime logs: in-dashboard logs are listed as "coming soon"; build logs and the CLI exist.
8. Several compliance pages are listed as "coming soon" (certifications, shared responsibility model, penetration-test policy, high availability). That is acceptable for synthetic test data. **It matters a great deal before any real patient data.**

## 1A. Measured results of the capability check (28 Nov 2026, free PostgreSQL, run as the `postgres` login)

| Question | Result |
|---|---|
| Version | PostgreSQL **18.6**; `max_connections` is **20** (keep pools small) |
| Extensions from SQL | `pgcrypto`, `pg_trgm` and `vector` (**pgvector 0.8.7**) all install on the free database |
| Create the application role, grant it, switch to it | Works |
| Row-level security | Works for an ordinary role. **The only supplied login, `postgres`, is a superuser that bypasses it** (so the service must never use it) |
| Reachability | The database is reachable **from the internet** (password and TLS only), although the dashboard says "workspace only". Acceptable for synthetic data, **not acceptable for production** |

Consequence: the application connects only as a limited login (`care_app_login`) created by `scripts/voroa-db-setup.ps1`; the service refuses to start with a superuser or row-level-security-bypassing login.

## 2. Steps

### A. Workspace and sign-in
1. Sign in at the Voroa dashboard with your Vellicate company email.
2. **Create a new workspace** for Care Pathway (name it "Vellicate Care Pathway test") instead of using any workspace that hosts other projects. Free hours, the free database and member limits are per workspace or per account, and another project could use them up or be disturbed by test traffic.
3. Account settings, then two-step verification: turn it on (passkey preferred). Save the recovery codes in your company password manager.
4. Workspace settings: require two-factor sign-in for all members.
5. Second administrator: the free plan allows one member, so upgrade the workspace to **Growth** before inviting them. Invite the second person with the **Admin** role and give nobody the Billing role by default.

### B. PostgreSQL
1. New service, then Postgres. Name `care-pathway-test-db`, **PostgreSQL 18**, region Mumbai.
2. Start on the free size to prove the connection. **Upgrade to DB Starter before you rely on backups or pgvector** (the later increments need pgvector).
3. In the database's extension settings, enable **pgcrypto** and **pg_trgm** (and pgvector once on a paid size).
4. Copy the connection string from the Connect tab. It is shown once: store it only in Voroa's environment variables, never in the repository or in chat. Use the internal (private network) address from the service, not the public one.
5. **Do not give the web service the `postgres` login.** Run `scripts/voroa-db-setup.ps1` (section 2A) once; it creates the limited application login and puts the application's address on your clipboard.

### 2A. Prepare the database (once)
From the repository folder, with Node 22 or newer installed:
```
powershell -ExecutionPolicy Bypass -File .\scripts\voroa-db-setup.ps1
```
(If Windows says scripts are disabled, the `-ExecutionPolicy Bypass` part above is what allows this one run.) It always refreshes the project's tools first (so out-of-date installs cannot break it) and checks the Node version. It asks you to click **Copy new URL** in Voroa, then to press Enter (**press Enter only; the prompt hides input, but never paste anything there**), reads the administrator address from the clipboard, creates the limited login with a random password, runs the migrations, checks that everything is safe, and puts the **application's** address on your clipboard, hidden. Paste it into the web service as `APP_DATABASE_URL`. Run it again any time to rotate the application password (then update `DATABASE_URL` in Voroa and redeploy). **The script was tested under PowerShell 7 on Linux with a stand-in clipboard, not under Windows PowerShell 5.1; report any message that looks wrong.**

### C. Web service
1. Dashboard, then **Connect GitHub**. When GitHub asks which repositories Voroa may read, choose **only `care-pathway-platform`**. This repository is private and Voroa builds your code, so keep its access narrow, and review it in GitHub, Settings, Applications.
2. New service, then Web service. Repository `care-pathway-platform`, branch `main`, root directory `/`. Runtime: Node.
3. Build command: `npm ci && npm run build`. Start command: `npm start` (this runs `node apps/api/dist/main.mjs`). The repository declares Node 22 in `.nvmrc`.
4. Region Mumbai. Size: Free (Nano) for now.
5. Environment variables (Environment tab). Mark every value as secret if the dashboard offers it:

| Name | Value |
|---|---|
| `APP_ENV` | `test` |
| `DATA_MODE` | `synthetic` |
| `AI_PROVIDER` | `none` |
| `APP_DATABASE_URL` | the **application login's** address from the setup script in section 2A (never the `postgres` address). Use this name, not `DATABASE_URL`: the platform may fill `DATABASE_URL` in by itself with the administrator address, and the service prefers `APP_DATABASE_URL` when both exist |

   Do **not** set `PORT`; Voroa provides it and the service reads it. Do **not** set `REAL_DATA_GATE_REF`.
6. Health check path: `/healthz`.
7. **Turn auto-deploy OFF** for this service. Deploys come from CI (section D), so untested code cannot ship by a direct push.
8. Review any database Voroa offers to create or link automatically when it reads the repository ("Databases from your repo"): link the one from step B; do not create a duplicate.
9. Select Deploy once by hand.

### D. CI and deploys
Tests keep running in GitHub Actions (`ci`, unchanged). A second workflow, `deploy-test`, runs only after `ci` has passed on `main`, calls the Voroa deploy hook, then checks the service. It checks out and runs none of the repository's code.
1. In Voroa: service, Settings, **Deploy hooks**, create one, copy its URL. Treat it like a password (anyone with it can trigger a deploy).
2. In GitHub, repository, Settings, Secrets and variables, Actions:
   - **Secret** `VOROA_DEPLOY_HOOK` = the hook URL.
   - **Variable** `VOROA_TEST_URL` = the service address, for example `https://<name>.onvoroa.com` (no trailing slash).
3. Merge to `main` through a pull request, as now. When `ci` is green, `deploy-test` runs; its check passes when `/readyz` reports `synthetic` and the test banner.
4. If a deploy goes wrong, use Voroa's **Rollbacks** on the service to put back the previous version.

Limits to know: until the repository is moved to an organisation on the Team plan, GitHub cannot force the `ci` check to pass before merging, so wait for green yourself. The post-deploy check proves the service is healthy and synthetic-only; it cannot yet prove that the new build is the one answering.

### E. Verify
```
curl -i https://<name>.onvoroa.com/healthz     # 200 {"status":"ok"}
curl -i https://<name>.onvoroa.com/readyz      # 200, dataMode "synthetic", banner "TEST: synthetic data only..."
```
`/readyz` now also reports the database: `"database":{"status":"ok"}`. If it answers 503 with a reason (`migrations_pending`, `database_user_too_privileged`, `database_unreachable`, `row_level_security_not_forced`), that reason says what to fix. Check the headers `X-Data-Mode: synthetic` and `X-Banner`. Then prove the safety guard in the real environment: temporarily set `DATA_MODE` to `real`, redeploy, and confirm the deploy **fails to start** with the log message "refusing to start" (a failed start is the correct result). Set it back to `synthetic` and redeploy.

### F. Database migrations
Migrations are run by `scripts/voroa-db-setup.ps1` (section 2A) from an administrator's computer, because Voroa's "one-off jobs" feature is not available yet and the database accepts connections from the internet. The service itself never migrates and never holds administrator rights.

## 2B. Verified working configuration (1 December 2026)

The synthetic-data test tier runs on Voroa (Mumbai) with these settings, confirmed by the service's own log:

| Setting | Value |
|---|---|
| `APP_ENV`, `DATA_MODE`, `AI_PROVIDER` | `test`, `synthetic`, `none` |
| `APP_DATABASE_URL` | the limited login's address from `scripts/voroa-db-setup.ps1` (user `care_app_login`) |
| `DATABASE_URL` | left over from the first attempt (the administrator address, now out of date); ignored by the service. **Delete it** |
| Node | 22 |
| Port | 3000, supplied by Voroa |
| Health | `/healthz` and `/` answer 200; `/readyz` shows `"database":{"status":"ok"}` |

Expected log lines: `starting` with `"hasAppDatabaseUrl":true`; `database address as saved` with `"variable":"APP_DATABASE_URL"` and `"user":"care_app_login"`; `database check` with `"status":"ok"`; then `listening`.

### Lessons from the first deployment (each cost hours; keep them)

1. **An environment change only takes effect after a new deploy.** The log's `starting` line shows which settings exist; check it before assuming a paste worked.
2. **`28P01` means the database rejected the login or password**, not that it is unreachable. The `database_unreachable` label in `/readyz` covers it; the log's `cause` field names the real reason.
3. **The `postgres` login is a superuser that bypasses row-level security.** The service refuses to start with it, by design. The first attempts failed because the administrator address (with an out-of-date password) was still the one saved.
4. **Use the name `APP_DATABASE_URL`, not `DATABASE_URL`.** The service prefers it, and a platform that fills `DATABASE_URL` in by itself cannot override it.
5. **Never paste anything at the setup script's "press Enter" prompt, and never paste addresses or passwords into chat.** The administrator password was exposed twice during setup and had to be reset each time.
6. **Free-tier behaviour seen:** the service goes to sleep when idle ("Starting your app... resting to save resources") and wakes on the first visit; the database is reachable from the internet; a restart loop uses free hours.
7. **The database login is not needed again after the paste.** Each run of the setup script rotates the application password, so run it only when you will update `APP_DATABASE_URL` straight afterwards.

### Tidy-up after a working deploy
- Delete the old `DATABASE_URL` entry from the service.
- Make sure `DIAGNOSTICS` is not set (it makes the public `/readyz` show more).
- Clear the Windows clipboard history (Windows key + V) and PowerShell's saved history.
- Whether resetting the database administrator password in Voroa also removes the limited login is **not yet known**. Do not reset it while the test tier is in use; if you must, run the setup script again afterwards and update `APP_DATABASE_URL`.

## 2C. The protected API on the test tier (synthetic users only)

The service now has protected routes under `/v0/`, backed by PostgreSQL sessions, roles and a tamper-evident audit log, all inside each tenant's row-level security:

| Route | Who | Notes |
|---|---|---|
| `POST /v0/test/login` | test only | Signs in a **synthetic** user. Needs the header `X-Test-Login-Secret`. Exists only when `TEST_LOGIN_SECRET` is set. **No real authentication happens.** Ten wrong secrets a minute make the route answer 429 |
| `POST /v0/test/step-up` | test only | Marks a fresh strong authentication. **No real passkey is checked** |
| `GET /v0/me` | any signed-in user | Identity, roles, assurance |
| `GET /v0/audit` | administrator | Recent audit events (identifiers only) and whether the tenant's hash chain is intact |
| `POST /v0/admin/roles` | administrator, fresh step-up | Grants a role; refuses self-grants and users of other tenants |

Every access decision, allowed or denied, is written to the tenant's audit log.

**Hazard H-TESTLOGIN:** the test login is a scaffold that must not exist outside synthetic test environments. The configuration refuses `TEST_LOGIN_SECRET` in production or with real data, the secret must be at least 24 characters, and tests prove the routes are absent without it. Remove `TEST_LOGIN_SECRET` from Voroa whenever you are not testing: the service is reachable from the internet.

Setting it up:
1. Make a random secret and keep it in the company password manager. This puts one on your clipboard without showing it:
   `$b = New-Object byte[] 24; [Security.Cryptography.RandomNumberGenerator]::Create().GetBytes($b); Set-Clipboard (($b | ForEach-Object { $_.ToString('x2') }) -join '')`
2. In Voroa add the variable `TEST_LOGIN_SECRET` and paste it. Save.
3. Run `scripts/voroa-db-setup.ps1` (it applies the new migration and adds two synthetic tenants and six synthetic users), paste the new address into `APP_DATABASE_URL` (the script rotates the password), and redeploy.
4. The log should say `protected routes enabled` with `"testLogin":true`.
5. Run `powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-api.ps1`, enter the service address and the secret (hidden). It runs 16 checks and prints `ALL CHECKS PASSED`.

## 2D. Synthetic clinical record routes (patients, encounters, notes, corrections)

A clinical record shell now exists on the test tier: patients, encounters, notes and corrections, kept as an **append-only, hash-chained history per patient** in PostgreSQL (tenant-isolated, no update or delete possible, even for a superuser). Synthetic data only.

| Route | Needs |
|---|---|
| `POST /v0/patients` `{label}` | scope `record.create`; the label must start with "Synthetic " in a synthetic environment; the registering user gets a care relationship |
| `GET /v0/patients` | scope `record.read`; lists only patients the caller has a care relationship with |
| `GET /v0/patients/{id}/history` | scope `record.read` and a care relationship; returns the events, the readable view (originals beside their corrections) and whether the chain verifies |
| `POST /v0/patients/{id}/encounters` `{reason}` | scope `record.write` and a care relationship; one open encounter at a time |
| `POST /v0/patients/{id}/encounters/{eid}/notes` `{text}` | an open encounter |
| `POST /v0/patients/{id}/encounters/{eid}/close` `{note?}` | the open encounter |
| `POST /v0/patients/{id}/corrections` `{correctsEventId, text}` | corrects a note by adding an event; the original is never changed |

Rules worth knowing: unknown fields are refused; control characters are refused; history can never be edited or deleted; a history that no longer verifies cannot be extended; a patient that does not exist and a patient the caller may not see answer **identically** (no way to probe for existence); every decision and every change is audited with identifiers only, never clinical text.

**Hazard H-TESTSCOPE:** the scope-of-practice matrix (decision D7) is the clinical owner's and has not been supplied, so by default **every** record action is denied for **every** role. `TEST_CLINICAL_SCOPE=true` switches on a **stand-in** (clinician: create, read, write; nurse: read) purely so synthetic records can be exercised. It is not a clinical decision. The configuration refuses it in production or with real data. Leave it unset unless you are testing, and delete it afterwards.

Setting it up (after section 2C):
1. In Voroa add `TEST_CLINICAL_SCOPE` = `true`. Save.
2. Run `scripts/voroa-db-setup.ps1` again (it applies migration 0004, adds a synthetic clinician and nurse, and rotates the application password), paste the new address into `APP_DATABASE_URL`, and redeploy.
3. Run `powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-records.ps1` (service address and test-login secret; 21 checks, ending in `ALL CHECKS PASSED`).

## 2E. The importer's safe intake (dry run)

`POST /v0/imports/check` checks an uploaded ZIP in a sandboxed process and returns a plain-language report. **Nothing is stored.** It needs `TEST_LOGIN_SECRET` (to sign in as the synthetic author), the database setup script run, and the build to include the worker file (`apps/api/dist/intake-worker.mjs`, produced by `npm run build`; the log line `importer intake` says `"enabled":true`). Limits on the test tier: 25 MB upload, one check at a time. Details, limits and the threat coverage are in `docs/IMPORTER.md`.

Try it with `powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-import.ps1` (service address, test-login secret, path to a ZIP). On Voroa the sandbox usually cannot isolate the network; the report says so (`network isolated: False`). The empty environment, memory and time limits still apply.

## 2F. Stored imports (opt-in)

With `ALLOW_PATHWAY_CONTENT_STORAGE=true` the service stores each accepted import's original ZIP and its report in the test database, and records the decisions people make about it (see `docs/IMPORTER.md`). This changes what the test database holds: it is otherwise **synthetic only**, and with storing enabled it also holds the owner's pathway documents (not patient data). Leave the variable unset to keep the dry-run check only. Storing needs migration 0005.

To try it:
1. In Voroa add `ALLOW_PATHWAY_CONTENT_STORAGE` = `true` (and `TEST_LOGIN_SECRET` if it is not set). Save.
2. Run `scripts/voroa-db-setup.ps1` again (it applies migration 0005 and rotates the application password), paste the new address into `APP_DATABASE_URL`, and redeploy. The log line `importer intake` should say `"storingImports":true`.
3. Run `powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-imports.ps1` (service address, test-login secret, path to a ZIP). It stores the upload and lists what is left to decide. Running it again with the same ZIP returns the earlier import.
4. When finished, delete `ALLOW_PATHWAY_CONTENT_STORAGE`, and delete `TEST_LOGIN_SECRET` and `TEST_CLINICAL_SCOPE` if you set them. Stored imports stay in the database; they are append-only and cannot be deleted from the service.

## 2G. The review screen

**Rules need migration 0007.** After deploying a version that includes rules, run `scripts/voroa-db-setup.ps1` again (it applies the migration and rotates the application password), paste the new address into `APP_DATABASE_URL`, and redeploy. Rules are available with the stored imports (`ALLOW_PATHWAY_CONTENT_STORAGE`); without the migration the rule routes fail.


**Reviewing candidate rules needs migration 0006.** After deploying a version that includes it, run `scripts/voroa-db-setup.ps1` again (it applies the migration and rotates the application password), paste the new address into `APP_DATABASE_URL`, and redeploy. Without it the database refuses to store a candidate review.


With `TEST_LOGIN_SECRET` and `ALLOW_PATHWAY_CONTENT_STORAGE=true` both set, the service serves a review screen at `https://care-pathway.onvoroa.com/ui`. Open it in a browser, choose Author or Clinical owner, enter the test secret, add a ZIP with the "Add a ZIP" form (or open an import already stored), and open it from the list. The PowerShell scripts are no longer needed for uploading. No extra setting or redeploy is needed beyond those two. Details and the safety measures are in `docs/IMPORTER.md`. Remove both variables when you are not testing, as the service is on the open internet.

If you open the screen in two tabs at the same moment after a pause, the second may sign you out (a refresh token cannot be used twice); just sign in again.

## 3. Before real patient data (not now)

Counsel's review of Voroa's Data Processing Agreement, Terms and SLA; Voroa's security page and any certifications (those pages say "coming soon" today); sub-processors (Voroa lists AWS for backups and instances and another provider for build capacity: confirm where each runs); backup and recovery targets (7 days of nightly backups on paid sizes is the stated level; compare with our RPO and RTO); high availability (listed as "coming soon"); company stability and support terms. None of this blocks synthetic-data testing.

## 4. If the build succeeds but the service does not start

The service writes one line first, `starting`, which lists which settings exist (names only, never values), then either `listening` or `refusing to start` with the reason. Read it in the service's runtime logs. The build log alone does not show it.

| What the log or `/readyz` shows | Meaning | Fix |
|---|---|---|
| `refusing to start: invalid configuration` and an issue text | A setting is missing or wrong (`APP_ENV`, `DATA_MODE`, `AI_PROVIDER`, or `DATABASE_URL` not a PostgreSQL address) | Correct the environment variable and redeploy |
| `refusing to start: the database login is a superuser...` | `DATABASE_URL` holds the **administrator** (`postgres`) address | Run `scripts/voroa-db-setup.ps1` and paste the application address it leaves on the clipboard |
| `database check ... "cause":"28P01"` (or `28000`) | The database rejected the login or password in `DATABASE_URL` | Compare the `passwordFingerprint` in the service's `database address as saved` log line with the fingerprint the setup script printed at the end. **Same code**: the password is what the script set, so the login itself is the problem (it may have been removed by a password reset in Voroa; re-run the script). **Different code**: the saved address is out of date or was altered; re-run the script once and paste once. `hasOuterWhitespace` or `hasQuotes` true means the paste added stray characters |
| `"cause":"ECONNREFUSED"`, `"ETIMEDOUT"` or `"ENOTFOUND"` | The service cannot reach the database address | Check the address was pasted whole; check the service is in the same Voroa workspace as the database; tell the project team |
| `"cause"` is a certificate code (for example `SELF_SIGNED_CERT_IN_CHAIN`, `UNABLE_TO_VERIFY_LEAF_SIGNATURE`, `ERR_TLS_CERT_ALTNAME_INVALID`) | The database's security certificate is not accepted from inside the platform | Send the code to the project team; do not turn encryption checks off |
| no log line at all, and the platform's health check fails | The platform probes a path the service did not answer | The service now answers 200 on both `/` and `/healthz`; set the health check path to `/healthz` |
| `hasPort: false` in the `starting` line | The platform did not supply `PORT` | Tell the project team; do not set it by hand without advice |
| Voroa page "Starting your app... resting to save resources" | Free services can be put to sleep and woken by the first visit | Wait a few seconds and reload; check the Free plan hours |

Node version: Voroa built with Node 20 even though the repository declares 22. The service was tested on both and runs on 20; select Node 22 in the service settings if the option exists (the setting name is not confirmed).

The service's `database address as saved` log line includes `"variable"` (which variable it used) and `"user"` (it must be `care_app_login`). If `user` is `postgres`, the administrator address is being supplied: set `APP_DATABASE_URL` (it wins over `DATABASE_URL`) and delete any `DATABASE_URL`.

### Diagnostics switch (test tier only)
Setting the environment variable `DIAGNOSTICS=true` makes `/readyz` also show a `diagnostics` block: the cause code of a database failure and a safe description of the saved address (which variable, user, host, port, database, password length, a short password fingerprint, stray-space and quote flags, and which database variables exist). It never contains the password. The service refuses to start with `DIAGNOSTICS=true` unless the data is synthetic. Switch it **off** (delete the variable) when you are done: `/readyz` is public.
