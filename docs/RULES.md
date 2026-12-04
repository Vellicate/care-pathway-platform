# Structured rules: score rules (increment 17)

**Status (3 Dec 2026):** the model, storage, permissions and JSON API are built and tested (increment 17), and **the owner's side of the screen is built** (increment 18a): the list of rules, starting a rule, and editing its points, bands and golden cases. **The second reviewer's screen and the test calculator page are the next increment (18b)**; until then reviewing and calculating use the API routes below. Everything here runs in the synthetic-data test tier only.

## What it is, and what it deliberately is not

A **rule** is plain data: a score made of components, each with options that carry points, optional bands (what a total means), and **golden cases** the owner writes. It is never code, and nothing is ever run from the text of a document (HAZ-33). The design's approval path is: the clinical owner turns a reviewed candidate into a rule, the rule gets golden-case tests, a second reviewer approves it, and only then may a calculator use it. This increment builds that path for scores. Doses, criteria lists and thresholds are not built; the local anaesthetic calculation stays blocked until the unit is corrected (D76).

## The safety chain

1. **Where a rule starts.** Only from candidates the clinical owner has reviewed as "needs a rule" (`POST /v0/rules`). The **components and options are the document's own**; points the importer could not read stay empty.
2. **What the owner may change.** Points, bands, the population and the golden cases (`POST /v0/rules/{id}/versions`). **Never the questions or options**: they come from the document, so to change them the document is corrected and uploaded again. Each save is a new, immutable version.
3. **Ready means checked.** A version is *ready* only when: every option has points; any bands cover the whole range from the lowest to the highest possible total with no gap and no overlap; there are **at least 3 golden cases** that reach the **lowest** and **highest** possible totals and **every band**; and **every golden case passes**. The owner writes each expected total and band; the machine never fills them in.
4. **Approval is for one exact version.** A second reviewer approves or asks for changes on the newest ready version (`POST /v0/rules/{id}/review`). The review carries the version's **hash**, so any edit voids it. **The version's author can never review it**, the clinical owner cannot be their own second reviewer, and review is a **privileged** action: it needs strong authentication and a fresh step-up (in the test tier, `POST /v0/test/step-up`; no real passkey is checked). The database enforces the author rule and the hash rule itself, whatever the application does.
5. **The calculator refuses what is not approved.** `POST /v0/rules/{id}/evaluate` uses the newest **approved** version (a newer draft never replaces it until it is approved), works out the total and band, and **re-runs the approved version's golden cases first**; a rule whose own checks no longer pass is not used. It refuses an incomplete or invalid answer rather than guess. It states that it is a test calculator and not a clinical decision.

## The owner's screens (`/ui/rules`)

- **The list** shows each rule's state in words, its newest version and the version in use.
- **Start a rule** (`/ui/rules/new`): the owner chooses an import and ticks the scored questions that make up the score, in order, from those the owner reviewed as needing a rule. Only questions reviewed as "needs a rule" are offered.
- **The rule page** lists what is left before a review is possible, in plain words next to the thing to fix. The owner gives each question a clear name, sets the points, ticks **Not an answer** for an entry that is only a prompt, and sets up to six bands and the population. Golden cases are added one at a time by choosing an answer for each question and writing the total and band the owner expects, and each shows **Passes** or **Fails** with the reason. Everyone else who may read rules sees the same page without the forms.
- **Each save is a new version.** Adding or removing a golden case is a save too. Versions and reviews are listed at the bottom of the page.
- **What the real documents showed.** In the Wound and Unconscious ZIP each Glasgow Coma Scale list starts with a prompt entry ("EYES", "MOTOR", "VERBAL") that is not an answer, and all three questions carry the same label. So an entry can be marked **Not an answer** (kept, so the rule stays traceable to the document, but never chosen and never counted) and a question can be **renamed** (the answers still cannot change). With those done, the points read from the document's own numbers gave the range 3 to 15, and golden cases written independently from the labels passed.

## Who may do what

| Action | Who |
|---|---|
| Read rules, use the test calculator | author, clinical owner, second reviewer, independent safety reviewer, specialty reviewer |
| Create or change a rule | clinical owner only |
| Review a rule version | second reviewer, independent safety reviewer or specialty reviewer, never the version's author, with a fresh step-up |

## Storage (migration 0007)

`rule`, `rule_version` and `rule_review`: append-only (no update, delete or truncate, even for a superuser), tenant-isolated with forced row-level security. A trigger refuses a review by the version's author and a review whose hash is not the version's. Two simultaneous saves get different version numbers. Opt-in with the stored imports (`ALLOW_PATHWAY_CONTENT_STORAGE`).

## Routes

`GET /v0/rules` (list with state), `POST /v0/rules` (`{name, population, importId, candidateIds}`), `GET /v0/rules/{id}` (definition, golden results, problems, versions, reviews), `POST /v0/rules/{id}/versions` (`{definition, golden, note}`), `POST /v0/rules/{id}/review` (`{version, decision: "approve"|"changes_requested", note}`; a note is required when asking for changes), `POST /v0/rules/{id}/evaluate` (`{answers: {componentId: optionId}}`). States: **draft** (something is missing or a golden case fails), **ready**, **changes_requested**, **approved**.
