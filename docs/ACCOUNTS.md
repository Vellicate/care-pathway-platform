# Hosting accounts for the test tier (Render and Cloudflare)

> **Update 25 Nov 2026:** the test tier now uses **Voroa** (Mumbai) instead of Render. Section 1 below (Render) is **superseded**; the same reasoning applies to Voroa (use a separate workspace, not one shared with other projects) and is in `docs/HOSTING_VOROA.md`. Section 2 (Cloudflare) is now optional: Voroa provides HTTPS and custom domains itself, and the access gate can use Voroa's inbound IP rules if available on the plan.

Decision status: **recommended 22 Nov 2026, awaiting the owner's confirmation of the billing entity (section 3).** Facts below were checked against Render's and Cloudflare's own documentation on 22 November 2026; limits change, so re-check in spike S0.

## 1. Render: same login, separate workspace

Everything on Render belongs to a **workspace**. The free-tier limits are **per workspace**, not per project and not per login:

- 750 free instance hours per workspace per month. If they run out, **all** free web services in that workspace are suspended until next month.
- **One** free PostgreSQL database per workspace. It expires 30 days after creation; no backups.
- A Hobby (free) workspace has **one seat**: team members cannot be added until the workspace is upgraded to a paid plan.
- Upgrading the plan does **not** lift free-instance limits.
- One login can hold up to five Hobby workspaces.

**Do not put Care Pathway in the workspace that hosts the ReqDrive and Baseline services.** In a shared workspace: Care Pathway's test traffic and rebuilds can exhaust the hours the other sites rely on; Care Pathway cannot create its free database if one already exists there; everyone with access sees both sets of services and environment variables; and the second administrator we agreed (DQ-06) cannot be added to a one-seat workspace.

**Do this:** create a new workspace (suggested name: "Vellicate Care Pathway test") under the same login. Start on the free Hobby plan; **upgrade it to the paid Pro plan before adding the second administrator** (Render's current plan page shows a flat monthly fee for Pro; older pages show a per-member fee; confirm at checkout). Set the workspace's own billing details to the correct company (section 3). Connect the GitHub repository only after the branch ruleset in `docs/GITHUB_SETUP.md` is on. Then apply `infra/render.yaml` (draft; validate in S0).

## 2. Cloudflare: same login, separate account

A Cloudflare **account** is the container for zones (domains), Workers, R2 storage, Zero Trust Access applications, members and API tokens. Free allowances (Workers AI daily Neurons, R2 free storage and operations, Workers requests, Access seats) are described at account level. Sharing ReqDrive's account would mean shared quotas, shared members and tokens, and a shared blast radius: a firewall, rate-limit or DNS mistake made for Care Pathway could affect a live site.

**Do this:** from the Cloudflare dashboard use "Create Account" to make a new **free** account (suggested name: "Vellicate Care Pathway test"). A login can create up to five additional free accounts; the login must be at least 7 days old. Use scoped API tokens limited to that account. Keep Zero Trust (Access, free for up to 50 users) in that account.

**A domain is needed for the access gate.** Access sits in front of a hostname on a domain managed in the account. Decide which domain or subdomain the test tier will use (for example a subdomain of a Vellicate domain). Until then the Render-provided address works for early checks, without the Cloudflare gate.

## 3. Who owns the accounts (needs an answer)

Care Pathway is a Vellicate Technologies Private Limited product. The Render and Cloudflare accounts should be owned and billed by **Vellicate**, with Surendra Saxena as owner and a second named administrator. Please confirm whether the existing login and its organisational email belong to Vellicate. If they belong to a different company (for example the company that runs ReqDrive), use a **Vellicate email** for the new Render workspace and Cloudflare account instead, so that ownership, billing and later contracts (including data-processing terms) sit with the right legal entity.

## 4. Quick checklist

- [ ] New Render workspace created; billing set to the correct company
- [ ] New Cloudflare free account created; scoped API tokens only
- [ ] Domain or subdomain for the test tier chosen
- [ ] Second administrator named; Render workspace upgraded to Pro before they are added
- [ ] Nothing for Care Pathway created inside the ReqDrive or Baseline workspace or account
- [ ] Repository ruleset on before Render is connected
