# ZIP importer: safe intake (stages 1 to 3 of DP-04)

**Status (2 Dec 2026):** stages 1 to 5 are built and tested: intake checks, safe extraction, the sandbox, a strict XML reader, and reading each Word file into the canonical form with provenance and a content hash. Nothing is stored yet: an upload is checked, reported on, and discarded ("dry run"). Hub detection, link resolution, the shared library, candidate rules and the review workflow (stages 6 to 13) are later.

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

- **Accepted:** `.docx` Word files, and a top-level `manifest.json`.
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

For the owner to decide (also printed by the tool): 5 groups of files with **identical content** under different names (for example the annotation pairs such as "Elbow lateral Rt" and "Elbow medial Lt", and the same `Monitor.docx` in three folders), and 8 names that exist with **different content** (`Monitor`, `References`, `Symptoms`, `Nose`, `Face`, `Abdomen`, `Examination of the back`, `Oropharynx`). The design counted 11 conflicting names over the whole set of uploads; this one ZIP shows 8 (the difference is not formatting: the same 8 differ by bytes). Which of the conflicts is intended needs the clinical owner's decision.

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
| 5 | Decide the eight same-name, different-content conflicts and confirm the five identical-content groups listed by `npm run corpus` | Clinical owner |
| 2 | Confirm that email files are refused outright (the delivered corpus contains seven) and how authors should supply attachments | Product owner, Dr. Suresh's Team |
| 3 | Production sandbox: read-only root, disk quota and no-network policy come from the chosen platform (ADR-028) | Platform operations |
| 4 | Where the original upload is kept (object storage port, encryption, retention) before stage 4 | Architecture lead |
