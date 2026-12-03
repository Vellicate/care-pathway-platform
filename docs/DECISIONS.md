# Design pack v1: approval and decision record

**Date:** 22 November 2026. **Applies to:** `Care_Pathway_Design_Pack_v1_DRAFT` (DP-00 to DP-11), prepared under master prompt v4.5 (section 18, step 2).

## 1. Approval

| Item | Record |
|---|---|
| Design pack v1 | **Approved as written**, stated by the programme lead on 22 November 2026 |
| DP-11 recommended defaults | **Accepted** (see section 2) |
| Individual reviewer sign-offs | **Not attached.** The reviewers named in DP-00 (Dr. Suresh's Team including Dr. Sandeep, Dr. Somil, Surendra Saxena, Utkarsh Saxena) are not recorded as having signed individually; this record rests on the programme lead's statement |
| What approval allows | Step 3 of section 18: the test-environment foundation and the walking skeleton with **synthetic data only** |
| What approval does not allow | Real patient data, a pilot, AI with patient data, ordering, regulated diagnostic functions, use of free-tier services for real data, any compliance claim, and (under draft v4.6) production clinician-facing pathway screens before the design approval gate |
| Status of draft v4.6 | Still a draft. Design pack v1 does not yet include the thirteen deliverables in v4.6 section 20.14 or the preselection rule (D56); those updates are still owed |

## 2. Decisions recorded from this approval

| ID | Decision | Detail |
|---|---|---|
| DQ-01 | Language and framework | TypeScript end to end (web client, server and native shells), accepted as the default |
| DQ-06 | Accounts | **Render hosts the test tier only.** Account owner: **Surendra Saxena**; company-owned; a second named administrator (name pending). **Recommended 22 Nov 2026, awaiting confirmation:** use the existing login but a **new, separate Render workspace** and a **new, separate Cloudflare free account** for Care Pathway, not the workspace and account used by ReqDrive and Baseline (free limits are per workspace and per account; a one-seat Hobby workspace cannot take a second administrator until upgraded to Pro). Billing entity to be confirmed as Vellicate. Details: `docs/ACCOUNTS.md` in the repository |
| DQ-06 (update 25 Nov) | Test-tier hosting provider | **Voroa** (Mumbai) for hosting and PostgreSQL, replacing Render for the test tier. Use a **new, separate Voroa workspace** for Care Pathway; the second administrator needs the Growth plan (the free plan allows one member). Cloudflare becomes optional. Voroa's claims are from its own pages and are being checked (list S0-V in `docs/HOSTING_VOROA.md`). Production hosting (D5) is not decided by this |
| DQ-08 | Intake limits | As proposed in DP-04 section 3.1 |
| DQ-09 | PostgreSQL | Target 18; accept 17; 16 only for customer-managed Level 2 installs with conditions; security minor releases within 30 days |
| DQ-10 | Authentication | Device-bound passkeys for approvers and administrators; no SMS for them |
| DQ-11 | Word form fields | Keep legacy form fields; accept content controls |
| DQ-12 | Manifest | Optional manifest approved with the field list in DP-06 |
| DQ-13 | Test-tier region | Render Singapore; Cloudflare Access only if free-plan limits suit (to be checked in spike S0) |
| DQ-07 | Repository host | **GitHub**, under the existing Vellicate account (22 Nov 2026). To confirm: that account is an organisation owned by Vellicate on at least the Team plan, with two owners (checklist in `docs/GITHUB_SETUP.md` of the repository) |
| DQ-17 | Prompt corrections | Appendix E counts and the nested-archive wording to be corrected in the next prompt revision |
| DQ-05 | Human-factors lead | Drawn from Dr. Suresh's Team (D54); name still to be supplied |

## 3. Still open (needed for step 3 or soon after)

**Step 3 progress:** increment 1 delivered on 22 November 2026 (repository foundation; see the repository README). It needed none of the items below.

| ID | Item | Owner | Status |
|---|---|---|---|
| DQ-06 | Name of the second Render administrator; the Render workspace's company email address | Surendra Saxena | Pending |
| (new) | **Cloudflare:** stays in the test tier (answered 22 Nov: an existing account is available). Open: confirm a separate free account for Care Pathway, and choose the domain or subdomain for the access gate | Surendra Saxena | Pending confirmation |
| (new) | **Billing entity:** confirm the existing login and organisational email belong to Vellicate | Surendra Saxena | Pending |
| DQ-02 | Test hardware list | Surendra Saxena, Dr. Suresh's Team | Pending; blocks only the platform spike |
| DQ-14, DQ-15, DQ-16 | Accessibility audit supplier, penetration-test supplier, developer and signing accounts | Product owner, Vellicate | Not yet needed |
| D55 | Minimum OS and browser versions | Architecture lead | Open |
| K-01 to K-16 | Gating items in Appendix G of draft v4.6 | Per register | Open |

## Update 28 Nov 2026: Voroa capability check (S0-V)

PostgreSQL 18.6; pgcrypto, pg_trgm and pgvector 0.8.7 install on the free database; role creation and row-level security work for an ordinary role. The only supplied login is a **superuser that bypasses row-level security**, so the application uses a separate limited login and the service refuses to start otherwise. The database is **reachable from the internet** (password and TLS only): acceptable for synthetic data only. Max 20 connections. Details in `docs/HOSTING_VOROA.md` section 1A.

## Update 1 Dec 2026: test tier verified on Voroa

The synthetic-data test tier runs on Voroa with the limited application login (`APP_DATABASE_URL`), PostgreSQL 18.6, Node 22, and the service's database check reporting ok. The service refuses the administrator (`postgres`) login by design. Voroa remains **test tier only**; production hosting (D5) is undecided and is governed by ADR-028 (draft). Setup, lessons and the working configuration are in `docs/HOSTING_VOROA.md` sections 2A and 2B.

## Update 2 Dec 2026: sovereignty answers

| ID | Decision |
|---|---|
| D59 | "Jurisdiction and control in India" covers code hosting and CI. Interim rule and migration plan: `docs/CODE_HOSTING_INDIA.md`. The owner must accept the interim rule (development on GitHub with synthetic content only) |
| D60 | Surendra Saxena owns platform operations (on-call, patching, restore drills). Open: whether the team plan resources it |

## Update 2 Dec 2026: importer decisions

| ID | Decision |
|---|---|
| D61 | The package manifest is named **`manifest.json`**, with **one in each package folder** (security lead). DP-06 called it `package.json`; that name is not accepted. The manifest's field list is still to be confirmed |
| D62 | **Shared-library folders such as the checklists need no hub** (clinical owner). Implemented as: a folder where no document links to another is a shared library, with no hub and no question. Whether a library that has an index document (Annotation, Examinations) needs a hub is not yet decided |

The product owner also reported on 2 Dec 2026 that the other importer decision groups (the importer limits and email-file policy, the placeholder declarations and Elbow Lt and Elbow Rt mapping, and the carried-over items including the interim GitHub rule) are resolved. The outcomes have not been given and are not recorded here; see `docs/OPEN_DECISIONS.md`.

## Update 2 Dec 2026: decisions from the marked-up register

| ID | Decision | From |
|---|---|---|
| D63 | Importer limits **accepted as proposed** (DP-04 section 3.1), including the picture and XML limits: 10 MB a picture, 10,000 pixels a side, 40 megapixels | B1, DQ-08 |
| D64 | **Email files are refused** (`.eml`, `.msg`) | B2 |
| D65 | The interim GitHub rule of D59 is **accepted**: development stays on GitHub only while the repository holds nothing but code, documents and obviously synthetic fixtures; moving to India-controlled hosting is a condition of the real-data gate and any pilot | B3 |
| D66 | **Placeholders:** the 14th placeholder document is "Other observations"; it will not be in the uploaded ZIP. For the annotation list: "Lateral and Medial are applicable to both Elbow Lt, Elbow Rt". The importer does not yet map those two links; the exact side mapping of each drawing is to be confirmed before it does | B4 |
| D67 | The importer's **section proposals are approved**: Monitor (base of six fields, extension COHB, a bilateral variant), Symptoms, Examination of the back, References; the four mirrored-drawing duplicates; the four drawing-versus-form names kept apart | B5 |
| D68 | **Imports are stored in PostgreSQL** as the test tier's stand-in, behind a storage port so the store can move | C1 |
| D69 | The manifest gets a **`kind` field** (`pathway` or `library`; a library needs no hub even when it has an index document), and **every field of the DP-06 list is read** | C3, C4 |
| D70 | Authentication defaults confirmed (DQ-10): device-bound passkeys for approvers and administrators, no SMS for them. The other D35 details are still open | C7 |
| D71 | The **stand-in clinical scope** (the substitute for the scope-of-practice matrix) is **allowed in test mode**, which is how it is built; the configuration refuses it in production or with real data | C9 |
| D72 | The **second administrator** of the Voroa workspace is named; the address is kept in the company's account records, not in this repository | D9 |
| D73 | The owner states that the GitHub account belongs to the organisation Vellicate Technologies. A company-owned *user* account still has no teams and no second owner; whether an organisation is wanted for those is to be confirmed | E |

Items marked "Agree" in the register without an answer to the question (C2 who may upload and approve packages, C5 the definition of advice inside a Yes label, C8 platform and hardware) are **not** treated as decided. C6 (the Wound and Unconscious patient documents as a ZIP) turned out to be already supplied: a separate ZIP of 19 November holds them. See `docs/OPEN_DECISIONS.md`.

## Update 2 Dec 2026: stored imports switched on, and the first screen

| ID | Decision | From |
|---|---|---|
| D74 | **Storing imports is switched on in the Voroa test tier.** The owner enabled `ALLOW_PATHWAY_CONTENT_STORAGE`, ran the database setup and reported on 2 Dec 2026 that storing works. This settles question N1: the test database now also holds the owner's pathway documents (not patient data) | Owner's action |

The first review screen (`/ui`) was built in the same session: server-rendered pages with no JavaScript, the test sign-in only, checked in a real browser (axe-core: no violations on any page; keyboard order, a phone width and 200% text all checked). It is a first version for the author and the clinical owner to try, not a design that has been through the human-factors review.

## Update 2 Dec 2026: answers to S6, S7 and S8

| ID | Decision | From |
|---|---|---|
| D75 | **Advice inside an option label (S6): "follow whatever is written after Yes".** Any "Yes" option followed by text counts as advice carried in the label, whatever separates it ("Yes. ...", "Yes- ...", "YES: ...", "Yes = ...", "Yes needs ..."). A bare "Yes" or "Yes." does not. Each is a warning; in the real documents there are 49 such option sets (the design's 44 was indicative) | Clinical owner |
| D76 | **The local anaesthetic dose is 3 mg/kg** (S7), not 3 ml/kg. The stated dose in both Wound documents, and the "3 ml" in the formula line of the calculation document, are to be corrected by the owner's team and the ZIP uploaded again. The importer's blocker clears when the stated dose and its worked example use the same unit. The rest of the method (the worked examples, any maximum, an alternative with adrenaline) is still to be confirmed (I-01, D49) | Clinical owner |
| D77 | **Capillary refill (S8):** "CRT<2 secs" means a capillary refill time under 2 seconds, which is generally normal. A Yes to it is therefore the normal answer, and the option "Yes. Needs IV fluids" contradicts it. This conflict blocks release, as the owner said earlier. How the document is corrected is for the owner's team | Clinical owner |

To make D77 checkable, the manifest got an optional **`polarity`** list declaring what Yes means for named questions (a proposal at the time; see D78).

## Update 2 Dec 2026: where Yes is declared (S9)

| ID | Decision | From |
|---|---|---|
| D78 | **The author writes a polarity line beside each Yes/No field in the document** (S9; the design's own route, DP-06 and ZIP-10). The importer reads it: "Yes means normal: ..." or "Yes means abnormal: ...", directly after the question (a line directly before it, or in the same paragraph, is read too). A normal Yes that gives advice is a blocker. The manifest `polarity` list stays only as an optional stop-gap for documents not yet edited; if a line and the manifest disagree the import is blocked | Owner |

Not yet decided: the exact wording convention (question S10).

