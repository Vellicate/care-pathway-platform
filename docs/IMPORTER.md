# ZIP importer: safe intake (stages 1 to 3 of DP-04)

**Status (2 Dec 2026):** stages 1 to 8 are built and tested: intake checks, safe extraction, the sandbox, a strict XML reader, reading each Word file into the canonical form with provenance and a content hash, hub detection, link resolution, and the shared library with variants. Nothing is stored yet: an upload is checked, reported on, and discarded ("dry run"). Proposals are only proposals, because there is nowhere yet to record the author's decisions. Candidate rules, the review workflow and release (stages 9 to 13) are later.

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

**Real folders (the delivered ZIP).** Trauma, Pneumonia, Glaucoma, Generic, POCUS in ED and the main Radiology checklist need no question; Headache (Meningitis, 15 links, next 8), Carbon monoxide (18, next 9) and the Headache hub folder (16, next 7) ask for confirmation, as do the Annotation and Examinations library folders, whose index documents (`Annotations list`, `Examinations`) are proposed as hubs: whether a library with an index document needs a hub is an open question. The checklist folders with no links between documents need no hub (D62). The Wound and Unconscious patient folders arrived only as email files, so they could not be checked against real documents. Of 298 links in the imported files: **186 resolve inside the upload, 68 are proposed by name, 3 have several candidates (Face, Monitor, Nose), and 15 links to 13 distinct documents match nothing anywhere** (alcohol related liver disease, Bohler's angle, acute aortic dissection, adult neck injury, cervical spine, Elbow Lt and Elbow Rt, giant cell arteritis, hand Hx and Ex, pulmonary oedema management, quadrants of abdomen, radiological investigation in carotid artery dissection, spontaneous pneumothorax). The design expects 14 declared placeholders; the missing one is presumably in the Wound folders. 6 links go to the presentations index and 20 are web references. 

**Two findings.** (1) In the delivered layout only 186 of 211 relative links resolve by path: the authors wrote them in their own folder arrangement (`facial trauma/eye.docx` is now `Trauma/EYE.docx`), so the design's "all relative links resolve" describes the re-packaged corpus; the name-matching proposals cover the difference. (2) The design's hub link counts count only hyperlink elements; the reader also reads links written as field codes, so three counts are one higher (Headache hub 16 against 15, Carbon monoxide 18 against 17, a References document 8 against 7). Winners and margins are unchanged.

## Shared library and variants (stage 8)

A section's identity is its package or library, its path and its **content hash**; a file name alone never identifies content. Across the upload (set-aside material left out) the report classifies:

- **Reuse:** the same name and the same content in several places. Shown with where it is used.
- **Conflict:** the same name and the same *kind* of document, but different content. The owner decides. For forms the report proposes a **base and named extensions**: the base is a version that every other version contains unchanged (a pure extension), otherwise the most widely used version (then the smaller one, then the first by file name); each other version is described as what it **adds**, **removes** or whose **options it changes**, with a similarity score and where it is used. Names are suggestions (a version that adds exactly one field is named after it). Text-only and drawing-only conflicts have no fields to compare; the owner compares them. Labels that carry guidance text (over 90 characters) are counted so the guidance can be separated.
- **Separate libraries:** the same name as a drawing (pictures only) and as a form. These are not conflicts.
- **Duplicate:** different names with identical content, to be confirmed.

On the real folders (the design's own example reproduced): **Monitor** has three versions, a base of six fields used in four packages, an extension **COHB** that adds one field, and a **bilateral** variant that replaces Pulse and BP with right and left versions. The other conflicts are Examination of the back (an extension adding two fields), Symptoms (two different symptom lists in the Headache and Glaucoma folders) and References (three text documents). **Four names are kept apart as drawing-versus-form** (Abdomen, Face, Nose, Oropharynx), exactly the design's four annotation-versus-form names. **Two names are reused unchanged** (Clinical exam, POCUS-eFAST). **Four duplicate groups** are the mirrored Elbow and Knee drawings (lateral right equals medial left, and so on). The design's 11 conflicting names over the whole set of uploads (4 of them annotation-versus-form, so 7 real) cannot be checked from this one ZIP, which shows 4 real conflicts; Wound and Unconscious patient (where the Monitor with guidance text in its label lives) arrived only as email files.

Not done in this stage: the warning for advice inside "Yes" labels (AT-06, 44 option sets in the design). A simple definition (a "Yes" option followed by more text) finds 31 distinct option sets here, but that also catches findings such as "Yes. Compression fracture", so the owner needs to say what counts as advice. The repeated primary-survey block (DP-05) is also not yet detected.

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

## Decisions and confirmations needed

| # | Item | Owner |
|---|---|---|
| 1 | Confirm the production limits, the two implementation details above, and the XML and picture limits (10 MB and 10,000 pixels a side) | Security lead |
| 5 | Decide the four real conflicts (Monitor, Symptoms, Examination of the back, References), approve or change the proposed bases and extension names, confirm the four mirrored-drawing duplicates and the four drawing-versus-form names | Clinical owner |
| 8 | Say what counts as "advice inside a Yes label" (AT-06) so the warning can be built | Clinical owner |
| 6 | ~~Manifest file name and place~~ **Decided (D61): `manifest.json`, one in each package folder.** Still open: confirm which fields are read (DP-06 section 4 lists 13; the importer reads `hub`, `category`, `title` and `placeholders` so far) and whether a library with an index document may declare itself a library | Security lead |
| 7 | Declare the placeholder documents (the 13 listed above, plus the Wound folders' links) with reasons, and map Elbow Lt and Elbow Rt to the lateral and medial drawings | Dr. Suresh's Team |
| 2 | Confirm that email files are refused outright (the delivered corpus contains seven) and how authors should supply attachments | Product owner, Dr. Suresh's Team |
| 3 | Production sandbox: read-only root, disk quota and no-network policy come from the chosen platform (ADR-028) | Platform operations |
| 4 | Where the original upload is kept (object storage port, encryption, retention) before stage 4 | Architecture lead |
