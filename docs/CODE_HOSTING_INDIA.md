# Code hosting and CI under Indian jurisdiction and control (decision D59)

**Decision (2 Dec 2026):** "jurisdiction and control in India" covers code hosting and CI. **Platform operations owner:** Surendra Saxena (D60).

## Where we are today

| Item | Today | Under D59 |
|---|---|---|
| Source code | GitHub (US-owned), private repository on a personal account | Must move to an Indian-owned operator under Indian control before the real-data gate or any pilot |
| CI | GitHub Actions (US-hosted runners) | Runners under Indian control |
| Dependency updates | Dependabot | Self-hosted Renovate or equivalent |
| Packages | Public npm registry (US-owned) | Mirror inside India; lockfile pinned; SBOM |
| Container images | Built by the hosting platform | A registry under Indian control (for example Harbor) |
| Deploys | A Voroa deploy hook called from CI | Deploy from the Indian CI to the chosen platform |

## Interim rule (until migration; the owner must accept it)

Development may continue on GitHub **only while** the repository contains nothing but code, documents and obviously synthetic fixtures:
- no real patient data, no real staff personal data, no real credentials or keys;
- no part of the unapproved clinical corpus (source and licence unknown, D51);
- nothing a customer or regulator would regard as controlled data.

`npm run synthetic-scan` fails the build on real-looking identifiers, contacts and secrets. If the rule cannot be kept, stop and migrate first.

## Target (to be decided with the platform provider, ADR-028 section 6)

1. Code hosting: a self-managed Git service (Forgejo or GitLab) on the Indian-owned operator's infrastructure, with two administrators, enforced sign-in with passkeys, protected main branch, required reviews and signed commits.
2. CI: runners on the same infrastructure; the pipeline is `npm ci`, `npm run verify`, build, smoke test (it already lives in the repository, not in a vendor's file).
3. Package mirror: an npm proxy and cache inside India; builds fetch only from it; a reviewed allowlist (`.architecture.json`) governs new dependencies.
4. Images: a registry under Indian control, with signed images and an SBOM per release.
5. Dependency updates: self-hosted Renovate.
6. Secrets: held in the platform's key service in India; never in the repository.

## Migration steps

1. Choose the operator and the Git service (with ADR-028 evaluation).
2. Stand up the Git service, runners, registry and mirror in a staging account; run the repository's checks there.
3. Move the repository with full history; re-create branch protection, code owners and teams; retire the GitHub copy (archive it, remove access).
4. Replace the deploy workflow with one on the new CI.
5. Re-run the secret scan across the full history before the move.
6. Record the cut-over date and the owner's sign-off in the decision record.

## Portability notes for developers

- Keep the build logic in `package.json` scripts and `tools/`; keep workflow files to calling them.
- Avoid GitHub-only features (Actions marketplace steps beyond checkout and setup, GitHub-specific APIs, hosted secret scanning).
- The CODEOWNERS file format is understood by GitLab and, with limits, by Forgejo; check review rules after the move.
