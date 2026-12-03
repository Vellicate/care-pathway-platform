# ZIP importer: safe intake (stages 1 to 3 of DP-04)

**Status (2 Dec 2026):** stages 1 to 9 are built and tested: intake checks, safe extraction, the sandbox, a strict XML reader, reading each Word file into the canonical form with provenance and a content hash, hub detection, link resolution, the shared library with variants, and candidate rules (listed, never run). **Imports can be stored and decided on, and uploaded from the screen** (below). The dry-run check (`/v0/imports/check`) still stores nothing. The review workflow beyond the author's decisions, approval and release (stages 11 to 13) are later.

## What it does

An upload is checked **before anything is decompressed**, from the archive's directory. If every rule passes it is unpacked into a fresh scratch folder inside a sandboxed process, each Word file's structure is verified, and a report comes back. If any rule trips, **the whole ZIP is refused** and the report lists **every** problem at once, in plain language, so the author can fix them in one go.

## Limits (DP-04 section 3.1, accepted under DQ-08; to be confirmed by the security lead)

| Limit | Test tier | Production (proposal) |
|---|---|---|
| Compressed size | 25 MB | 100 MB |
| Uncompressed total | 60 MB | 400 MB |
| Entries | 400 | 2,000 |
| Single file | 10 MB | 50 MB |
| Compression ratio, any entry or the whole | 20 : 1 | 50 : 1 |
| Folder depth | 3 | 5 |
| Path length | 200 | 260 |
| Concurrent checks | 1 | per tenant |

Two implementation details for review: (1) the per-entry ratio rule ignores entries under 16 KB, which cannot harm anything (the whole-archive ratio and every size limit still apply in full); (2) inside a Word file the ratio limit is 100 : 1 and a part may be 30 MB, because XML compresses well. Both are in `packages/zip-intake/src/limits.ts`.

## Accepted and refused

- **Accepted:** `.docx` Word files, and an optional `manifest.json`, one in each package folder (decision D61; also accepted at the top of a flat ZIP). A manifest under any other name, or deeper than a package folder, is refused as an unknown file type.
- **Ignored with a report line:** operating-system clutter (`__MACOSX`, `.DS_Store`, `Thumbs.db`, `desktop.ini`, `._*`) and Word lock files (`~$...`).
- **Refused with a plain reason:** email files (`.eml`, `.msg`; they carry personal addresses), macro-enabled and old binary Office files, other archive types, links and device files, encrypted entries, ZIP64, unusual compression, any other file type.
- **A nested ZIP** (owner rule PTH-01) is opened under tightened limits only to prove it adds nothing: every file in it must be byte-for-byte identical to a file already in the upload, in which case it is dropped with a report line; otherwise it is refused. Two levels deep is always refused.

## Threats and where they are covered

| ID | Threat | Control | Covered by |
|---|---|---|---|
| H-01 | Path traversal ("zip slip"), absolute paths, drive letters, backslash tricks | Names normalised and refused before use; extraction re-checks every target stays inside the scratch folder; files created exclusively | Tests (7 hostile names, forged extraction list) |
| H-02 | Decompression bombs | Limits checked on the directory before extraction; every read capped; real size and checksum compared with the declared ones; overlapping entries refused | Tests, including an entry that lies about its size |
| H-03 | Nested archives | The rule above | Tests and the real corpus |
| H-04 | Symbolic links, devices, clutter | Refused or ignored | Tests |
| H-05 | Macros and active content in Word files | Structure checked (macro parts, embedded objects, ActiveX, macro content type, external templates) | Tests |
| H-07 | Mislabelled files and lock files | Structure judged, not the extension | Tests and the real corpus |
| H-09 | Dangerous names | Control and direction characters removed, reserved names prefixed, case and Unicode duplicates refused, every change reported; raw characters never appear in a message | Tests |
| H-11 | Email files | Refused with instructions | Tests and the real corpus |
| H-06 | XML attacks (entities, external entities, deep nesting) | A strict XML reader that **refuses any document type declaration and any custom entity**, so expansion and external entities are impossible; size, depth, node and attribute limits; namespaces resolved so prefixes cannot disguise parts | Tests (billion laughs, external entity, deep nesting, stray `&`, undeclared prefixes) |
| H-08 | Malformed or oversized images | Only PNG, JPEG and GIF; header sanity (a cut-short PNG is refused); size 10 MB, 10,000 pixels a side, 40 megapixels; SVG and metafiles refused; picture paths cannot leave the package | Tests |
| H-10 | External links and remote content | Links are classified and **recorded, never fetched**; web addresses become references; an externally linked picture is recorded and never fetched; an external attached template refuses the file | Tests and the real corpus |

## The sandbox, honestly

Enforced: a separate process; an **empty environment** (it cannot see database addresses or any setting of the service); a JavaScript heap ceiling (this does not limit off-heap buffers; those are bounded by the importer's own size caps, and the platform's memory limit is the outer wall); a wall-clock limit; a hard cap on what it can send back; a scratch folder deleted afterwards; a crash, timeout or odd answer counts as a **refusal**. Enforced only where the host allows it: **no network** (`unshare -n`; the report says whether it applied). **Not enforced here:** a read-only root file system and a disk quota; the production platform must supply them (container policy). DP-04 describes all of these; this is the gap.

## The canonical form (stages 4 and 5)

Each Word file becomes an ordered list of elements, every one with provenance (file, file hash, paragraph, run): **headings and paragraphs**; **dropdowns** (label from the nearest preceding text, options in order, default, the "Select:" placeholder stripped and noted); **laterality selectors** (a dropdown whose options are Right, Left and optionally Both); **text fields** and **checkboxes**; **links** (relative, absolute or local path, anchor with a check that the bookmark exists; the raw target and the percent-decoded one are both kept); **references** (web addresses); **tables**; **pictures** (hash, size, dimensions, type; an externally linked picture is recorded, not fetched). It reads the legacy form fields the corpus uses and, for later, content controls (not verified against real documents: the corpus has none). Formatting, comments and metadata are ignored. A **content hash** over the normalised content (not formatting, whitespace or file name) identifies sameness: same hash means same content.

One finding about the real files: in the annotation documents, the compatibility wrapper's preferred branch holds only ink strokes and the actual picture (a rendered PNG) is in its fallback branch, so the reader takes the picture from the fallback when the preferred branch has none.

## Hub detection and link resolution (stages 6 and 7)

**Packages.** Files are grouped by their top-level folder (files at the top of the ZIP form one package named after the ZIP). Material the owner has set aside (the presentations index, D52) is listed and never imported, and its own links are left out.

**Hub (DP-04 section 2).** Rule order: a manifest naming the hub; the document named like the package (case, punctuation and a trailing " copy" ignored; the part after the last hyphen counts too, so "Headache with high risk features- Glaucoma" is Glaucoma); the document with the most links. A single document is the hub. **A folder where no document links to another is a shared library and needs no hub** (decision D62), with no question asked. If the most-links rule decides, or the rules disagree, **the author must confirm**, and the report gives the winner, the runner-up and the margin. A manifest that names a missing file is reported, not trusted.

**Links (DP-04 section 5).** Nothing is ever followed. A relative link that resolves inside the upload is accepted (case, fragment and percent-encoding ignored). A relative link that does not resolve, and every absolute or local-path link, gets a **proposal** from the file name (exact name after normalisation; the same library breaks a tie; several candidates are all listed and none is chosen). No match is **unresolved** and blocks release unless the target is a **declared placeholder** (from the manifest, with a reason). A link to the presentations index is navigation to the app's pathway list. Web addresses are references. A document that links to its own file resolves to itself, noted as such.

**Checked against the design's own dry-run table** (a test reproduces it): Trauma, Pneumonia and Glaucoma need no question; Headache (Meningitis), the Headache hub folder, Carbon monoxide, Wound and Unconscious patient each ask the author to confirm, which is the design's five. The Carotid folder has one document, so it is the hub. 

**Real folders (the delivered ZIP).** Trauma, Pneumonia, Glaucoma, Generic, POCUS in ED and the main Radiology checklist need no question; Headache (Meningitis, 15 links, next 8), Carbon monoxide (18, next 9) and the Headache hub folder (16, next 7) ask for confirmation, as do the Annotation and Examinations library folders, whose index documents (`Annotations list`, `Examinations`) are proposed as hubs: whether a library with an index document needs a hub is an open question. The checklist folders with no links between documents need no hub (D62). Of 298 links in the imported files: **186 resolve inside the upload, 68 are proposed by name, 3 have several candidates (Face, Monitor, Nose), and 15 links to 13 distinct documents match nothing anywhere** (alcohol related liver disease, Bohler's angle, acute aortic dissection, adult neck injury, cervical spine, Elbow Lt and Elbow Rt, giant cell arteritis, hand Hx and Ex, pulmonary oedema management, quadrants of abdomen, radiological investigation in carotid artery dissection, spontaneous pneumothorax). The design expects 14 declared placeholders; the missing one is presumably in the Wound folders. 6 links go to the presentations index and 20 are web references. 

**Two findings.** (1) In the delivered layout only 186 of 211 relative links resolve by path: the authors wrote them in their own folder arrangement (`facial trauma/eye.docx` is now `Trauma/EYE.docx`), so the design's "all relative links resolve" describes the re-packaged corpus; the name-matching proposals cover the difference. (2) The design's hub link counts count only hyperlink elements; the reader also reads links written as field codes, so three counts are one higher (Headache hub 16 against 15, Carbon monoxide 18 against 17, a References document 8 against 7). Winners and margins are unchanged.

## Stored imports and decisions (decision D68)

Storing is **opt-in**: the service stores imports only when `ALLOW_PATHWAY_CONTENT_STORAGE=true`, because it keeps the owner's pathway documents (not patient data) in the database. PostgreSQL is the test tier's stand-in, behind an `ObjectStore` and an `ImportStore` port so the store can move to the production platform.

- **What is kept.** An **import job**: the checked upload's report, who uploaded it and when, the importer version and the limits used. The **original ZIP** is kept only for an **accepted** upload (content-addressed, per tenant); a **refused** upload keeps its report only, so a hostile file is never retained. A **failed check** (a sandbox timeout or crash) is never stored, so the same bytes can be tried again. Jobs, originals and decisions are **append-only** (no update, delete or truncate, even for a superuser), tenant-isolated by row-level security, with tenant-aware foreign keys.
- **Identical bytes give the same import** (AT-15): the same bytes, importer version and limits return the stored import and are not checked again. A new importer version, or different bytes, is a new import.
- **Decisions** are recorded append-only with who and when; the **latest decision on a subject stands** and earlier ones stay in the history. A decision is checked against the report: one about a package, link, section or duplicate that is not in it is refused. The kinds: **hub** (confirm a hub, or declare the folder a library), **link** (confirm or choose a target document, or declare a placeholder with a reason), **conflict** (adopt the proposal, choose a base, or keep the versions separate; extension names may be given), **duplicate** (the same section or not), **library** (declare a folder a library or a pathway).
- **Progress.** The report's open items (hubs to confirm, links proposed, ambiguous or unresolved, section conflicts, duplicates) minus what has been decided. An import is **ready** when none is left. Nothing can be decided on a refused import.
- **Who.** Upload: authors and the clinical owner. Read: authors, reviewers and the clinical owner. Decide hubs, links and library declarations: authors and the clinical owner. Decide section conflicts and duplicates: **only the clinical owner**. (Built on the existing roles; who may upload and approve is still an open question, C2 in the register.)
- **Audit.** Every upload, repeat upload and decision is audited with identifiers only; file names, subjects and choices never go into the audit log.

| Route | Purpose |
|---|---|
| `POST /v0/imports` | Check and store an upload (body: the ZIP; header `X-Upload-Name`) |
| `GET /v0/imports` | List stored imports with their progress |
| `GET /v0/imports/{id}` | The stored report, the progress, the open items and the current decisions |
| `POST /v0/imports/{id}/decisions` | Record a decision |
| `GET /v0/imports/{id}/decisions` | The full history of decisions |

Try it on the test environment with `powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-imports.ps1` (see `docs/HOSTING_VOROA.md`, section 2F), or review and decide in the browser (below).

### The review screen (`/ui`)

A first screen for the author and the clinical owner to review a stored import and make the decisions, without PowerShell. It shows what is left to decide (main pages to confirm, links proposed by name, links with several candidates, links to documents that are not in the upload, sections with several versions, sections with identical content), one form per item, a note field, the decisions that stand and the full history. Authors see the owner's items read-only and the other way round it is the clinical owner who decides conflicts and duplicates; reviewers can read only. Each form calls the same checks as the JSON route, so a decision about something not in the report is refused with a plain message.

How it is built and why it is safe:
- **No JavaScript at all.** Pages are plain forms; the content security policy (`default-src 'none'`, styles from the service only) allows no script, so a hostile file name cannot run anything. Every piece of text from an uploaded file is escaped and cleaned of control and direction characters.
- **Test sign-in only.** Real sign-in does not exist yet, so the screen exists only when `TEST_LOGIN_SECRET` is set and storing is on. You choose a synthetic person and enter the test secret. Sessions are cookies the page cannot read (HttpOnly, SameSite=Strict, Secure over HTTPS); the access token is renewed from the refresh token, which is rotated, so a reused refresh token ends the session. Signing out ends the session on the server.
- **Forged forms are refused.** Each form carries a token derived from the session and the server's secret, and a request from another site is refused (the Origin check falls back to the browser's `Sec-Fetch-Site` signal because some browsers send `Origin: null`).
- **Checked in a real browser.** Chromium with the axe-core auditor found no WCAG 2.2 AA violations on the sign-in, list, review (as owner with every form, and as author on a phone width), refused-import and history pages; keyboard order is skip link, navigation, then each item's controls in turn; a phone width and 200% text need no sideways scrolling (tables scroll in their own focusable region). Two real defects were found this way and fixed: forms were refused because of `Origin: null`, and the environment banner sat outside any landmark. Automated checks for labels, captions, legends, unique ids and form tokens now run on every build.
- **Uploading from the screen.** The list page has an "Add a ZIP" form (authors and the clinical owner; a reviewer sees a note instead). The browser's upload is read by a strict parser that refuses anything unexpected (a bad boundary, a missing or oversized header, too many parts, a cut-short body, data after the end, an unexpected field, more than one file). The form token is checked before anything is stored, the size is capped before the file is read, only one ZIP is checked at a time, and the file then goes through exactly the same check, storing and audit as the JSON route (the same function). The import is named from the file name with folders, control characters, direction marks and ".zip" removed. After an upload the person lands on the import: "Stored." with what is left to decide, "Already stored." for identical bytes, or "Refused." with the reasons (a refused ZIP keeps only its report). A check that fails (a timeout) stores nothing and says so. Verified in Chromium with the real corpus ZIPs (the Pneumonia ZIP stored in half a second; the 13.9 MB corpus ZIP refused in 1.4 seconds with the seven email reasons), a path-traversal ZIP and a text file pretending to be a ZIP.
- **Not done:** Hindi, a review by the human-factors lead, and an audit with real assistive technology.

## Candidate rules (stage 9)

The importer **finds, lists and classifies; it never interprets and never runs anything** (DP-04 section 7). Every candidate keeps its source text, file and place, the numbers and units found, a proposed structure for the owner to edit, an empty population tag, and the status **unapproved**. Eight kinds are looked for, deliberately a little broadly, because this is a list for a person to review:

| Kind | What it looks for |
|---|---|
| Scores and scoring structures | Options carrying points ("Yes. Score 1", a leading number such as "4 Open spontaneously", a total written "15/15"), and total or threshold statements |
| Criteria lists with an outcome | A titled list of short paragraphs ("Indications for ...", "Criteria for ..."); or a run of three or more Yes/No questions followed by an outcome sentence, or under a document title that names indications or criteria |
| Numbers and thresholds in questions | A number with a unit, or a comparator and a number, in a question or field label |
| Doses and regimens | A dose quantity with a route, frequency, duration, the word "dose" or a per-kilogram figure |
| Formulas and worked examples | An equation, or a worked example ("e.g." with an equals sign and numbers); a "Yes = finding" label is not a formula |
| Advice carried inside an option label | **Whatever is written after "Yes"** (decision D75): "Yes. Needs a scan", "Yes-Consider ...", "YES: ...", "Yes = ...", "Yes needs ...". A bare "Yes" or "Yes." is not advice. A **warning** |
| Yes/No meaning conflicts | A question declared in the manifest as "Yes means normal" whose Yes option gives advice: a **blocker** (see below) |
| Conditional instructions | "If X, then Y" and "X if Y" in prose or labels (a question is not an instruction) |

**Severity (DP-04 section 8).** Advice inside an option label is a **warning**. A dose or formula whose **units conflict with its own worked example** is a **blocker**: the rule is general, not tied to one document. When a dose is stated per kilogram as a volume (ml/kg) and a worked example in the same document divides by a drug concentration in percent, that division only works if the per-kilogram figure is a mass (mg/kg), so the document contradicts itself. A blocker cannot be decided on the screen: the document must be corrected and uploaded again. **An import with a blocker is never "ready"**, however many decisions are made. Everything else is information.

The screen shows blockers first ("Issues to fix before release"), then the candidates by type with their source text and numbers, marked "Listed only". Reports stored by older importer versions have no candidate list and are shown without that section; the importer version changed to `2026.12.4`, so uploading the same bytes again gives a new import that has it.

**On the real documents (236 files, 226 distinct by content):** 376 candidates in about 70 milliseconds: scoring 109 (in 17 documents, including the Glasgow Coma Scale components and total, the abbreviated mental test and the pneumonia risk score), criteria lists 16 (12 documents, including the CT-before-lumbar-puncture and the hyperbaric oxygen indications), numbers and thresholds 55 (26 documents, mostly the X-ray checklists), doses and regimens 16 (9 documents), formulas and worked examples 4 (the anion gap and the local anaesthetic calculation), advice inside an option label 167 places in 29 documents (49 different option sets, under decision D75), conditional instructions 9. **One blocker: the local anaesthetic calculation** (a dose of 3 ml/kg whose two worked examples only work as 3 mg/kg), as the design requires.

**Reproducing the design's corpus figures (AT-03 to AT-07).** With all the real documents: 235 files, **1,111 dropdowns**, **1,053 "Select:" placeholders stripped**, **46 laterality selectors**, **688 text fields** (documents merged by content), **122 distinct option sets** (compared exactly, case included) and 907 media files all match the design exactly. Not reproduced exactly: distinct documents (232 by bytes, 226 by content; the design says 230) and advice option sets (the design says 44, "indicative"). Under the owner's rule (D75, whatever is written after Yes) the count is **49**; 43 of them use "Yes." exactly. The screen shows both.

**Not done in this stage:** the rules editor and golden-case tests that turn a candidate into a rule (the owner's approval path), the population tags, drug-name recognition (a dose is recognised by its units with a route, frequency or duration), and the form's Normal/Abnormal display, which will use the polarity lines.

### What "Yes" means for a question: the polarity line (ZIP-10, decisions D76 to D78)

The importer cannot tell which way a threshold points: "CRT<2 secs" is a normal-range statement, while "GCS < 13" is an abnormal one. So **the author writes a polarity line beside each Yes/No question** (decision D78, the design's own route, DP-06):

```
CRT<2 secs                         [Yes / No]
Yes means normal: capillary refill time under 2 seconds
```

The line starts "Yes means normal:" or "Yes means abnormal:" (a trailing "(normal)" is read too). It may follow the question in the same paragraph, sit in the paragraph directly after it (the usual place), or directly before it. The importer **reads** it; it never decides what is normal. Polarity lines are kept out of the other detectors, so a line that mentions a number is not taken for a threshold or a dose.

| Finding | Severity |
|---|---|
| A question declared "Yes means **normal**" whose Yes option gives advice (a normal answer should not carry advice) | **Blocker** |
| The line and the manifest declare opposite meanings | **Blocker** |
| A line that says what Yes means but not normal or abnormal (the form could not show Normal or Abnormal) | Warning |
| A polarity line beside no Yes/No question | Warning |
| Yes/No questions with no line | Counted on the screen ("What Yes means"), not listed one by one |

The screen shows the counts: how many Yes/No questions, how many have a line (normal, abnormal, not stated), how many are declared only in the manifest, how many have none. **In the real documents there are 810 Yes/No questions and no polarity lines yet**; with the line "Yes means normal: ..." added in memory to the real `CRT<2 secs` question, the importer reports the blocker the owner described (D77), and with "Yes means abnormal" it does not. A one-page guide for authors is `docs/AUTHOR_POLARITY_LINE.md`, and `Polarity_line_demo.zip` (synthetic) shows each case on the screen.

**Stop-gap.** The package's `manifest.json` can carry the same facts for documents not yet edited: `{"polarity": [{"question": "CRT<2 secs", "yes": "normal", "note": "owner, 2 Dec 2026"}]}`. The question is matched ignoring case, spacing, the spaces around `<` and `>`, and a trailing question mark; a declaration that matches no question is reported as a likely typo. A line in the document and the manifest must agree.

**The local anaesthetic blocker (D76).** The owner states the dose is 3 mg/kg. The two Wound documents state it as 3 ml/kg in three places (the stated dose in each, and the formula line of the calculation document). Checked in memory on the real text: with the stated dose and the "3 ml" in the formula line both changed to mg, the blocker clears; changing only the stated dose leaves it, because the formula line still gives a volume per kilogram. The first document has no worked example, so the importer would not flag it by itself; a per-kilogram volume is legitimate for some fluids, so it is not flagged on its own.

### Reviewing candidate rules (the clinical owner)

The design's approval path is: the clinical owner converts a candidate into a structured rule in the rules editor, the rule gets golden-case tests, the second reviewer approves it, and only then does the runtime use it (HAZ-33). **This stage builds only the first step, the owner's review.** The rules editor, the golden cases and the runtime are not built, and nothing a review says is ever run.

- **Grouping.** Identical candidates (the same kind and the same text) are one item, so the same Glasgow Coma Scale block in seven documents is reviewed once. On all the real documents the 376 candidates (one of them a blocker) are **270** different items to review; the Wound and Unconscious ZIP has 28 candidates (one a blocker) and 26 items. Blockers and Yes/No meaning problems are not reviewed here: they are put right in the document.
- **The review** is a decision of kind `candidate`, **the clinical owner's alone**. The owner chooses *needs to become a rule* (and its **population**: adult, child, pregnancy, mixed or not applicable) or *information only, not a rule*, and may add a note. For advice carried in an option label the two choices read "should become separate guidance that the owner approves" and "leave it as it is: it is not guidance". The latest review of an item stands; earlier ones stay in the history.
- **It does not decide whether the import is ready.** The design makes no review of candidates a gate for release, and a rule only reaches the runtime after the later steps. The import page shows "Reviewed by the clinical owner: X of Y different items".
- **The review page** is `/ui/imports/<id>/candidates?type=<kind>`: 15 items to a page, an "only what is left" filter, the text found, where it is found and how often. Authors and reviewers read it but cannot review. A mistake (nothing chosen, a rule without a population) is explained at the item and keeps what the owner had chosen. The address to return to after saving is built only from known kinds, numbers and "all" or "open", so a form cannot send the browser elsewhere.
- **The JSON route** lists the grouped candidates (`candidateGroups`, with the ids a review names) in `GET /v0/imports/{id}`, and takes the same decision at `POST /v0/imports/{id}/decisions` (`{"kind":"candidate","subject":"<id>","choice":{"outcome":"rule","population":"adult"}}`). The database needs migration 0006.

## Shared library and variants (stage 8)

A section's identity is its package or library, its path and its **content hash**; a file name alone never identifies content. Across the upload (set-aside material left out) the report classifies:

- **Reuse:** the same name and the same content in several places. Shown with where it is used.
- **Conflict:** the same name and the same *kind* of document, but different content. The owner decides. For forms the report proposes a **base and named extensions**: the base is a version that every other version contains unchanged (a pure extension), otherwise the most widely used version (then the smaller one, then the first by file name); each other version is described as what it **adds**, **removes** or whose **options it changes**, with a similarity score and where it is used. Names are suggestions (a version that adds exactly one field is named after it). Text-only and drawing-only conflicts have no fields to compare; the owner compares them. Labels that carry guidance text (over 90 characters) are counted so the guidance can be separated.
- **Separate libraries:** the same name as a drawing (pictures only) and as a form. These are not conflicts.
- **Duplicate:** different names with identical content, to be confirmed.

On the real folders (the design's own example reproduced): **Monitor** has three versions, a base of six fields used in four packages, an extension **COHB** that adds one field, and a **bilateral** variant that replaces Pulse and BP with right and left versions. The other conflicts are Examination of the back (an extension adding two fields), Symptoms (two different symptom lists in the Headache and Glaucoma folders) and References (three text documents). **Four names are kept apart as drawing-versus-form** (Abdomen, Face, Nose, Oropharynx), exactly the design's four annotation-versus-form names. **Two names are reused unchanged** (Clinical exam, POCUS-eFAST). **Four duplicate groups** are the mirrored Elbow and Knee drawings (lateral right equals medial left, and so on). The design's 11 conflicting names (4 of them annotation-versus-form, so 7 real) are reproduced exactly once the Wound and Unconscious patient folders are added (see below); the main ZIP alone shows 4 real conflicts.

Not done in this stage: the warning for advice inside "Yes" labels (AT-06, 44 option sets in the design). A simple definition (a "Yes" option followed by more text) finds 31 distinct option sets here, but that also catches findings such as "Yes. Compression fracture", so the owner needs to say what counts as advice. The repeated primary-survey block (DP-05) is also not yet detected.

## Result with the Wound and Unconscious patient folders (2 Dec 2026)

The main ZIP held the Wound and Unconscious patient folders only as email files, but a separate small ZIP of 19 November holds them as Word files (17 documents). I overlooked it at first and wrongly wrote that those folders had arrived only as emails. With both ZIPs (236 Word files, 18 folders) the real documents reproduce the design's own counts:

| Design figure | Found |
|---|---|
| Hub confirmation asked in five pathway folders (AT-09) | **Five**: Unconscious patient (UNCONSCIOUS PATIENT, 13 links, next 6), Wound (WOUNDS, 2 links, next 1), Headache (Meningitis), the Headache hub folder and Carbon monoxide; Glaucoma, Pneumonia and Trauma need none (Carotid has one document) |
| 11 conflicting names: 7 real and 4 annotation-versus-form (AT-08) | **11**: 4 drawing-versus-form (Abdomen, Face, Nose, Oropharynx) and 7 real (Circulation, Examination, Examination of the back, History, Monitor, References, Symptoms) |
| Monitor shows 4 versions | **4**: the base (six fields, used in four packages), COHB, the bilateral variant, and the Unconscious patient version, which has the same fields and adds the text "BMG Correct hypoglycaemia." after the BMG field |
| 14 declared placeholder documents | **16** distinct unresolved documents, **14** once the two Elbow links are mapped (D66) |

The guidance text in the Unconscious patient Monitor sits in the same paragraph, after the BMG field, so it is reported as added text and not as a long label. The 14 unresolved names are Adult tachycardia stable, Alcohol related liver disease, Bohler's angle, Acute aortic dissection, Adult neck injury, CERVICAL SPINE, Chronic liver disease, Diabetic ketoacidosis, Giant cell arteritis, HAND Hx and Ex, Pulmonary oedema management, Quadrants of abdomen, Radiological investigation in carotid artery dissection and Spontaneous pneumothorax. None is named "Other observations", which the owner said is the 14th placeholder and will not be in the ZIP; which of these it is, or whether it is a fifteenth, needs confirming (N5).

## Result on the real corpus (2 Dec 2026)

`npm run corpus -- "path\to\files.zip"` reads every Word file and prints these numbers. On the delivered ZIP (216 distinct Word files, all read, none refused, no reader issues, 0.7 seconds):

| Measure | Found | Independent check |
|---|---|---|
| Dropdowns | 1,043 (46 laterality selectors) | 1,043 found by a separate survey of the XML; the design's 46 laterality selectors |
| "Select:" placeholders stripped | 989 | 989 by the separate survey |
| Text fields | 640 | 640 by the separate survey |
| Checkboxes | 0 | none in the corpus |
| Links | 281 relative, 73 absolute (local paths), 20 web references | about 372 links in the XML |
| Pictures | 1,118 occurrences in 58 documents (852 distinct) | all 907 media files are found; the design's 58 annotation documents |
| Fields without a label | 0 | |

The owner's decisions on shared sections are listed in the previous section (`npm run corpus` prints them).

### Earlier intake results (stages 1 to 3)

| Upload | Result |
|---|---|
| Full corpus ZIP (13.3 MB, 232 entries) | **Refused only for the 7 email files** in the "Wound" folder. The Word lock file is ignored; the nested `Trauma.zip` is recognised as repeating 13 files already present and dropped |
| Trauma ZIP | **Accepted**: 13 files (nested ZIP dropped) |
| Pneumonia ZIP | **Accepted**: 12 files (lock file ignored) |
| All 219 Word files in the full ZIP | Opened and checked: **none** wrongly refused |

To import the whole corpus, remove the seven `.eml` files (they are email wrappers; the attachments are the documents) or upload the pathway folders one at a time.

## Using it

- **Your own computer:** `npm run intake -- "C:\path\to\package.zip"` (builds first, then checks in the sandboxed process). Exit status tells success or refusal. `--limits production` uses the production limits.
- **The test environment:** `powershell -ExecutionPolicy Bypass -File .\scripts\voroa-test-import.ps1` (service address, test-login secret, ZIP path). It signs in as a synthetic author and calls `POST /v0/imports/check`. Only users with permission `package.upload` (author, clinical owner) may use it; each check is audited with a short hash only.

## Decisions and confirmations

Decisions already made are in `docs/DECISIONS.md` (D61 to D73); what is still open is in `docs/OPEN_DECISIONS.md`. The ones that touch the importer: who may upload and approve packages (C2); the definition of "advice inside a Yes label" (C5); the exact mapping of the Elbow Lt and Elbow Rt links (N2); whether earlier decisions carry over when a package is imported again with changes (N3); whether keeping pathway documents in the test database is acceptable (N1); and the production controls for the sandbox (D7: read-only root, disk quota, no network).
