# Open decisions and inputs (2 December 2026)

Built from the design pack's decision register (DP-11), the decision record, the sovereignty analysis (ADR-028) and the importer work. IDs in brackets (D, DQ, K, HAZ) point to the source. **"Default applies"** means your 22 November approval of the DP-11 recommended defaults already settles it unless you say otherwise.

**Suggested order** (what blocks the most): 1. C1 and C2 (they unblock storing imports and recording decisions). 2. B1 to B5 (give me the outcomes so they are recorded). 3. D1 and D2 (production hosting, the longest lead time). 4. C7 and C9 (real sign-in and the scope-of-practice matrix, which gate any clinical use). 5. F (counsel's opinions, which gate real data).

## A. Recorded today
| ID | Decision |
|---|---|
| D61 | The manifest is `manifest.json`, one in each package folder |
| D62 | Shared-library folders such as the checklists need no hub |

## B. You reported these resolved on 2 December; the outcomes are not recorded
| # | Item | Owner | What I need |
|---|---|---|---|
| B1 | Importer limits (DQ-08, default: as proposed in DP-04) and the new picture and XML limits (10 MB a picture, 10,000 pixels a side, 40 megapixels) | Security lead | "Accepted" or the changed numbers |
| B2 | Email files (`.eml`, `.msg`): refused outright, as designed. The delivered ZIP has seven, all in the Wound folder | Product owner, Dr. Suresh's Team | Confirm the refusal and how authors should supply the attachments |
| B3 | The interim GitHub rule (D59): development stays on GitHub only while the repository holds nothing but code, documents and obviously synthetic fixtures; moving to India-controlled hosting is a condition of the real-data gate and any pilot | Product owner | Accepted or not |
| B4 | The 13 placeholder documents (listed in `docs/IMPORTER.md`; the design expects 14, so one is probably in the Wound folders), each with a reason; and the mapping of Elbow Lt and Elbow Rt to the lateral and medial drawings | Dr. Suresh's Team | The list, the reasons, the mapping |
| B5 | The four real section conflicts: Monitor (proposed base of six fields used in four packages, extension COHB, a bilateral variant), Symptoms, Examination of the back, References; the four mirrored-drawing duplicates; the four drawing-versus-form names kept apart | Clinical owner | Approve or change each proposal, and the extension names |

## C. Needed for the next builds
| # | Decision or input | Owner | Blocks | Default or note |
|---|---|---|---|---|
| C1 | Where imports are stored for now: in PostgreSQL as the test tier's stand-in, or only a storage port with an in-memory version until the production platform is chosen | Architecture lead | Storing imports, recording confirmations, version pinning (AT-15) | I recommend PostgreSQL as the stand-in, kept behind a port so it moves cleanly |
| C2 | Who may upload and approve packages; tenant packages versus a global library (D33) | Dr. Suresh's Team | Permissions on stored imports | None |
| C3 | Library folders that have an index document (Annotation, Examinations) and the Thoracic spine checklist folder (two documents, one links to the other): hub or library? May a manifest declare a folder a library? | Dr. Suresh's Team, security lead | The last hub questions in the real folders | None; I suggest a `kind` field in the manifest |
| C4 | Which manifest fields are read (DQ-12 approved the DP-06 list of 13; the importer reads `hub`, `category`, `title` and `placeholders` so far) | Security lead | Later import stages | Read them all |
| C5 | What counts as "advice inside a Yes label" (AT-06; the design says 44 option sets, a simple definition finds 31 here and also catches findings such as "Yes. Compression fracture") | Clinical owner | The warning | None |
| C6 | The Wound and Unconscious patient folders as `.docx` files (they arrived only as emails) | Dr. Suresh's Team | Checking hub detection and the Monitor with guidance text in its label on the real documents | None |
| C7 | Authentication details (D35): assurance targets, SMS policy, session lifetimes, administrator controls, identity-proofing method, provider choice | Security lead | Real sign-in | Default applies for DQ-10: device-bound passkeys for approvers and administrators, no SMS for them |
| C8 | Platform strategy (D28) and iPadOS confirmation; minimum OS and browser versions (D55); the test hardware list (DQ-02) | Architecture lead | The platform spike and client build | None; the spike cannot run without the hardware list |
| C9 | The scope-of-practice matrix (D7) | Dr. Suresh's Team with counsel | Any clinical access beyond the test stand-in, orders, signing | Every clinical action is denied for every role until it exists |

## D. Hosting and sovereignty (ADR-028)
| # | Decision or input | Owner | Note |
|---|---|---|---|
| D1 | Production hosting region and provider (D5, D30, DQ-03), including residency and empanelment | Dr. Suresh's Team, Surendra Saxena, counsel | No default; decide with counsel. Gates staging and the pilot |
| D2 | The shortlist and a date for the provider evaluation (2 to 4 weeks, ten pass/fail checks) | Surendra Saxena | Candidate Indian operators are named in the memo and none is verified |
| D3 | Operator staff location and ownership chain | Counsel | Part of D1 |
| D4 | Formally confirm Voroa is the test tier only, with synthetic data | Product owner | Already your working decision |
| D5 | Does the team plan resource on-call, patching and restore drills for platform operations (D60, Surendra Saxena owns it) | Product owner | The open half of D60 |
| D6 | The scope of D59 beyond code hosting and CI: container registry, package mirrors, DNS, AI coding assistants; and a date for moving code hosting and CI to India | Counsel, product owner | Before the real-data gate |
| D7 | Production controls for the importer's sandbox: read-only root, disk quota, no network | Platform operations | Voroa gives no network isolation |
| D8 | Data processing agreement and service levels review | Counsel | Before any real data |
| D9 | Second administrator of the Voroa workspace (needs the Growth plan), the billing entity, and the Cloudflare question (DQ-06) | Surendra Saxena | Pending since 22 November |

## E. GitHub housekeeping (Tanvi, Surendra Saxena)
Create a GitHub organisation and transfer the repository (it is on a personal account); create the teams core-maintainers, security and clinical-governance; replace the `@ORG/` placeholders in `.github/CODEOWNERS` only after the teams exist; require `ci` on `main` with a branch ruleset; add a second owner; deal with the two Dependabot pull requests (merge the `vitest` bump, close `@types/node` 26 and ignore that major version); optionally add the Voroa deploy hook and test URL. Steps are in `docs/GITHUB_SETUP.md`.

## F. Legal and regulatory (Utkarsh Saxena)
Counsel's written opinions on D3 (classification), D4 (roles), D7 (scope of practice), D11 (retention and erasure) and D18 (DPDP plan), and the engagement scope; the DPDP readiness package (role determination, impact assessment, notices, consent flows, Consent Manager); the free AI tier terms (D32); the CDSCO classification outcome (unknown); trademark and domain clearance for "Care Pathway" (not needed for the test tier). These gate real data and clinical modules.

## G. Clinical content (Dr. Suresh's Team)
The local anaesthetic dose method and units (I-01, D49; blocks any Wounds release); sources, versions and licences of embedded criteria and management text (D51; blocks any release); paediatric and pregnancy handling (D46); annotation drawings: ownership, redistribution, side conventions (D50); Lund and Browder and Böhler methods (D49); the capillary-refill label conflict, Circulation wording, scoring boundaries and antibiotic regimens (Appendix B and D questions; Wave 1); which version of the repeated primary-survey block is canonical (D48); whether to build the Glasgow Coma Scale computed total (D49, only if approved); the 14 placeholder documents (B4).

## H. Safety, people and pilot
The independent safety reviewer's statement of independence and the second reviewer's coverage and capacity (HAZ-43, HAZ-44); reviewers' qualification records (O4); the human-factors lead's name (D54, DQ-05; drawn from Dr. Suresh's Team); the accessibility auditor and budget (DQ-14); the penetration-test supplier and timing (DQ-15); ABDM sandbox credentials; pilot site agreements, ethics route and clinical champion; Apple, Google and Windows signing accounts (DQ-16); whether any early customer needs Level 2 in year one (DQ-04); the reviewers' individual sign-offs on the design pack (not attached); the gating items K-01 to K-16 in Appendix G of draft v4.6.

## I. Documents owed (I can prepare these when you say)
The design pack update for the thirteen deliverables in v4.6 section 20.14 and the preselection rule (D56); the cost model update (infrastructure is no longer free-tier; the UX roles); the prompt revision (DQ-17: the Appendix E counts, the nested-archive wording, and the other maintenance items in DP-11 section 6); a revision of DP-04 and DP-06 for D61, D62 and the importer findings (all relative links resolving only in the re-packaged layout, links written as field codes).
