# Open decisions and inputs (2 December 2026, after the owner's marked-up register)

IDs in brackets (D, DQ, K, HAZ) point to the design pack and the decision record. **"Default applies"** means the 22 November approval of the DP-11 recommended defaults already settles it.

## A. Decided (recorded in `docs/DECISIONS.md`)
D74 storing imports switched on in the test tier (N1 settled by the owner's action). D61 manifest.json, one per package folder. D62 shared-library folders need no hub. D63 importer limits accepted. D64 email files refused. D65 interim GitHub rule accepted. D66 placeholders (the 14th is "Other observations"; Lateral and Medial apply to both Elbow Lt and Elbow Rt). D67 section proposals approved. D68 imports stored in PostgreSQL behind a port. D69 manifest `kind` field and all fields read. D70 passkey defaults. D71 stand-in scope allowed in test mode. D72 second Voroa administrator named. D73 the GitHub account is the company's.

## B. Answered "Agree" without answering the question, so still open
| # | Decision or input | Owner | Blocks | Note |
|---|---|---|---|---|
| C2 | Who may upload and approve packages; tenant packages versus a global library (D33) | Dr. Suresh's Team | The final permissions on stored imports | Built meanwhile on the existing roles: authors and the clinical owner upload; authors and the clinical owner decide hubs and links; only the clinical owner decides section conflicts and duplicates; authors, reviewers and the owner read. Imports belong to one tenant |
| C5 | ~~What counts as "advice inside a Yes label"~~ **Built on the design's wording** (a "Yes" label followed by text; a warning). See S6 for the one detail that is left. Original question: (AT-06) | Clinical owner | The warning | You agreed that the simple definition over-catches; I still need the definition |
| C8 | Platform strategy (D28) and iPadOS; minimum OS and browser versions (D55); the test hardware list (DQ-02) | Architecture lead | The platform spike and client build | The spike cannot run without the hardware list |
| C7 | The rest of authentication (D35): assurance targets, session lifetimes, administrator controls, identity-proofing method, provider choice | Security lead | Real sign-in | DQ-10 defaults decided (D70) |

## C. New questions from the storage build
| # | Question | Owner | Note |
|---|---|---|---|
| N1 | ~~Is keeping pathway documents in the Voroa test database acceptable?~~ **Settled by your action (D74)**: you switched storing on and reported it working | Product owner | Done |
| N2 | The exact mapping of the "Elbow Lt" and "Elbow Rt" links: which drawings does each open (D66)? | Dr. Suresh's Team | Needed before the importer can map them |
| N3 | When a package is imported again with changes, do earlier decisions carry over? | Dr. Suresh's Team | Built so that identical bytes return the same import and any change is a new import with fresh decisions |
| N4 | ~~Wound and Unconscious patient folders as `.docx`~~ **Already supplied**: the small ZIP of 19 November holds them (17 Word files) and reproduces the design's counts (see `docs/IMPORTER.md`). I had overlooked it. The new `unconsciouspatient.zip` can be checked the same way | | Done |
| N5 | Which of the 14 documents with no match is "Other observations" (D66)? None of the 14 is named that. Is it a fifteenth, or linked under another name? | Dr. Suresh's Team | The design expects 14 placeholders |

## C2. New questions from the first screen
| # | Question | Owner | Note |
|---|---|---|---|
| S1 | Please try the screen at `/ui` as the author and as the clinical owner and tell me what is confusing, missing or in the wrong order. The wording, the order of items and the amount on one page are first guesses | Dr. Suresh's Team, authors | I checked it in a real browser against the accessibility checker, but only people who will use it can judge it |
| S2 | Hindi (D8 puts English and Hindi in scope): should this screen also be available in Hindi, and who reviews the translation? | Product owner | English only for now |
| S3 | ~~Uploading from the screen~~ **Built** (an "Add a ZIP" form on the list page). Please try it with your own ZIPs. The limit is 25 MB on the test tier (your corpus ZIP is 13.9 MB) | Authors | Tell me if it should accept something else or say more while it checks |
| S4 | The human-factors lead's name (D54, DQ-05) and an accessibility audit by an outside auditor (DQ-14) before this is used beyond testing | Dr. Suresh's Team, product owner | Automated checks pass; an audit with real assistive technology is a separate step |
| S5 | The test sign-in must be replaced by the real sign-in (passkeys, D70) before anyone but testers uses a screen | Security lead | Part of C7 |

## C3. New questions from candidate rules
| # | Question | Owner | Note |
|---|---|---|---|
| S6 | ~~Which "Yes" labels count as advice?~~ **Decided (D75):** whatever is written after Yes. The importer shows 49 option sets (43 use "Yes." exactly) | Clinical owner | Done |
| S7 | ~~Local anaesthetic: 3 ml/kg or 3 mg/kg?~~ **Decided (D76): 3 mg/kg.** **Action for the owner's team:** correct the unit in three places, then upload the ZIP again: (1) `Wound/Local anaesthetic medication for procedures.docx`, paragraph 4, "Dose 3ml/kg"; (2) `Wound/Dose of LA calculation.docx`, paragraph 0, "Dose: 3ml/kg"; (3) the same document, paragraph 2, the formula line that begins "Eg: 3 ml". The importer's blocker clears when the stated dose and the example use the same unit (checked in memory on your real text). Note that the first document has no worked example, so the importer would not have flagged it by itself | Dr. Suresh's Team | The rest of the method (maximum dose, alternatives such as adrenaline) is still I-01 / D49 |
| S8 | ~~Is `CRT<2 secs` with `Yes. Needs IV fluids` the capillary-refill conflict?~~ **Answered (D77):** `CRT<2` is a normal finding, so a Yes to it is the normal answer and `Yes. Needs IV fluids` contradicts it. It blocks release. See S9 for how the importer is told this | Dr. Suresh's Team | The document needs correcting by your team (for example, advice on the abnormal answer, or the question reworded) |

| S9 | ~~Where is "what Yes means" declared?~~ **Decided (D78):** the author writes a polarity line beside each Yes/No field in the document. Built and checked in a real browser. The manifest list is kept only as a stop-gap | Dr. Suresh, authors | Done |
| S10 | **The wording of the polarity line.** The design's example is "Yes means capillary refill under 2 seconds", which does not say normal or abnormal, yet the form must show Normal or Abnormal. I read "Yes means normal: ..." and "Yes means abnormal: ..." (and a trailing "(normal)"), and warn when a line says neither. Is that the convention you want in the template? Also: the line goes directly after the question | Dr. Suresh, authors | A one-page author guide is in `docs/AUTHOR_POLARITY_LINE.md`; the template (DP-06) needs the same wording |

## C4. Reviewing candidate rules (proposed, built, awaiting your confirmation)
| # | Question | Owner | Note |
|---|---|---|---|
| S11 | **The review's wording and choices.** The clinical owner chooses "needs to become a rule" (with a population: adult, child, pregnancy, mixed, not applicable) or "information only, not a rule", plus a note. For advice in an option label: "should become separate guidance the owner approves" or "leave it as it is: it is not guidance". Identical candidates are one item. The review does **not** decide whether an import is ready. Is this right? Should a second reviewer also confirm the owner's review, or only the finished rule and its tests? | Dr. Suresh | Built so it can be changed; nothing in it is ever run |
| S12 | **Which kind of rule should be built first** in the rules editor, with its golden cases: a **score** (for example the Glasgow Coma Scale), a **criteria list or threshold** (for example CT head after a head injury), or a **dose calculator**? The local anaesthetic calculation is blocked until the unit is corrected (D76) | Dr. Suresh | This decides the next build. I would start with a score, because its answer is a single number that can be checked against known cases |

## C5. Score rules (proposed and built as an API; the screen to edit them is the next increment)
| # | Question | Owner | Note |
|---|---|---|---|
| S13 | **The owner's part.** Only the clinical owner creates or changes a rule. The options and questions come from the document, so the owner sets only points, bands, population and golden cases; to change an option the document is corrected and uploaded again. Is that right, or should an author be able to prepare drafts? | Dr. Suresh | Built so it can be changed |
| S14 | **What "ready" requires.** At least 3 golden cases, including the lowest and highest possible totals and every band, and all must pass. Bands must cover the full range with no gap. Is 3 enough, or should it be higher? | Dr. Suresh | A constant in the code |
| S15 | **Who may review.** A second reviewer, the independent safety reviewer or a specialty reviewer, never the author of that version and never the owner. Review needs a fresh step-up. Should the independent safety reviewer be required for every rule, or only for doses? | Dr. Suresh, safety officer | The policy follows DP-03 for package approval |
| S16 | **A rule that is approved stays in use while a newer version waits for review.** Is that the behaviour you want, or should a new draft take a rule out of use until it is approved? | Dr. Suresh | The safer reading of the design is the first |

| S17 | **"Not an answer" and naming the questions.** In the real documents each Glasgow Coma Scale list starts with a prompt ("EYES", "MOTOR", "VERBAL") and all three questions are labelled "GCS:". The owner can mark such an entry "Not an answer" (kept, never counted) and can rename a question; the answers themselves cannot change. Is that the right division? | Dr. Suresh | Found by running the real documents through the screens |
| S18 | **Each save is a new version**, including adding or removing a golden case. It keeps a complete history but makes many versions (building one score gave six). Is that acceptable, or should the owner save a batch of changes at once? | Dr. Suresh | Easy to change |

## D. Hosting and sovereignty (ADR-028), all still open except D9
| # | Decision or input | Owner | Note |
|---|---|---|---|
| D1 | Production hosting region and provider (D5, D30, DQ-03), including residency and empanelment | Dr. Suresh's Team, Surendra Saxena, counsel | No default; decide with counsel. Gates staging and the pilot |
| D2 | The shortlist and a date for the provider evaluation (2 to 4 weeks, ten pass/fail checks) | Surendra Saxena | Candidate Indian operators are named in the memo; none is verified |
| D3 | Operator staff location and ownership chain | Counsel | Part of D1 |
| D4 | Formally confirm Voroa is the test tier only | Product owner | See N1: with storing enabled it also holds pathway documents |
| D5 | Does the team plan resource on-call, patching and restore drills (D60) | Product owner | The open half of D60 |
| D6 | The scope of D59 beyond code hosting and CI (container registry, package mirrors, DNS, AI coding assistants), and a date to move code hosting and CI to India | Counsel, product owner | Before the real-data gate |
| D7 | Production controls for the importer's sandbox: read-only root, disk quota, no network | Platform operations | Voroa gives no network isolation |
| D8 | Data processing agreement and service levels review | Counsel | Before any real data |
| D9 | ~~Second administrator~~ named (D72). Still open: the billing entity and the Cloudflare question (DQ-06) | Surendra Saxena | |

## E. GitHub housekeeping
The account is stated to be the company's (D73). Still to do: confirm whether to create an organisation (a user account cannot have teams or a second owner); create the teams core-maintainers, security and clinical-governance; replace the `@ORG/` placeholders in `.github/CODEOWNERS` only after the teams exist; require `ci` on `main` with a branch ruleset; deal with the two Dependabot pull requests; optionally add the Voroa deploy hook. Steps are in `docs/GITHUB_SETUP.md`.

## F. Legal and regulatory (Utkarsh Saxena)
Counsel's written opinions on D3, D4, D7, D11 and D18, and the engagement scope; the DPDP readiness package; the free AI tier terms (D32); the CDSCO classification outcome (unknown); trademark and domain clearance for "Care Pathway". These gate real data and clinical modules.

## G. Clinical content (Dr. Suresh's Team)
The local anaesthetic dose: **the unit is decided (3 mg/kg, D76)**; the rest of the method (I-01, D49; blocks any Wounds release); sources, versions and licences (D51; blocks any release); paediatric and pregnancy handling (D46); annotation drawings: ownership, redistribution, side conventions (D50); Lund and Browder and Böhler methods (D49); the capillary-refill label conflict, Circulation wording, scoring boundaries and antibiotic regimens (Appendix B and D); which version of the repeated primary-survey block is canonical (D48); whether to build the Glasgow Coma Scale computed total (D49).

## H. Safety, people and pilot
The independent safety reviewer's statement of independence and the second reviewer's coverage and capacity (HAZ-43, HAZ-44); reviewers' qualification records (O4); the human-factors lead's name (D54, DQ-05); the accessibility auditor and budget (DQ-14); the penetration-test supplier and timing (DQ-15); ABDM sandbox credentials; pilot site agreements, ethics route and clinical champion; signing accounts (DQ-16); whether any early customer needs Level 2 in year one (DQ-04); the reviewers' individual sign-offs on the design pack; the gating items K-01 to K-16 in Appendix G of draft v4.6.

## I. Documents owed (I can prepare these when you say)
The design pack update for the thirteen v4.6 deliverables and the preselection rule (D56); the cost model update; the prompt revision (DQ-17); a revision of DP-04 and DP-06 for D61, D62, D69 and the importer findings.
