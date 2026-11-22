# GitHub setup checklist (organisation owner)

Decision (22 Nov 2026): the repository lives on GitHub under the Vellicate account. These settings make the repository's protections real; the files in `.github/` only work once they are in place.

**Account and ownership**
- [ ] The account is an **organisation** owned by Vellicate (not a personal account), on the **Team** plan at least. Enforced branch protection on private repositories needs a paid plan.
- [ ] **Two organisation owners** (Surendra Saxena and a second named administrator). No sole owner.
- [ ] Require two-factor authentication for all members; prefer passkeys for owners.
- [ ] Create teams matching `.github/CODEOWNERS`: `core-maintainers`, `security`, `clinical-governance`; then replace `ORG` in that file.

**Repository**
- [ ] Private repository named `care-pathway-platform`; default branch `main`.
- [ ] Ruleset on `main`: require a pull request, at least one approving review, review from code owners, dismiss stale approvals, required status check `verify` (the CI job), block force pushes and deletion, require signed commits.
- [ ] Turn on Dependabot alerts and security updates; Dependabot version updates use `.github/dependabot.yml`.
- [ ] Secret scanning with push protection is a paid add-on on private repositories; until it is bought, rely on `npm run synthetic-scan` in CI and add a pre-commit scan.
- [ ] Actions: restrict to actions you allow, workflow permissions read-only by default (the workflow already sets `contents: read`).
- [ ] Add the security contact to `SECURITY.md`.

**Not in GitHub**
- The unapproved clinical corpus is held in restricted storage, not in this repository.
- Required deployment reviewers on private repositories and SAML single sign-on need the Enterprise plan; revisit when needed. India data residency for GitHub Enterprise Cloud was reported as starting in December 2026; check GitHub's own announcement before relying on it.

**Render (test tier)**
- Account owner: Surendra Saxena; a second named administrator; a Vellicate company email.
- Connect the repository to Render only after the ruleset above is on. `infra/render.yaml` is a draft to be validated in spike S0.
