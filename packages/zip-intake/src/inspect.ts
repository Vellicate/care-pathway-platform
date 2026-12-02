import { createHash } from 'node:crypto';
import type { AnalysisReport } from './analysis/analyse.js';
import { isManifestName } from './analysis/manifest.js';
import type { DocumentSummary } from './canonical/types.js';
import { RATIO_FLOOR_BYTES, nestedLimits, type IntakeLimits } from './limits.js';
import { checkName, duplicateKey, printable } from './names.js';
import { ZipFormatError, readCentralDirectory, readEntryData, type ZipEntry } from './zip.js';

export type IssueCode =
  | 'NOT_A_ZIP' | 'ZIP64' | 'CORRUPT' | 'ENCRYPTED' | 'UNSUPPORTED_METHOD' | 'OVERLAP' | 'SIZE_MISMATCH' | 'TOO_MANY_ENTRIES'
  | 'TOO_LARGE_COMPRESSED' | 'TOO_LARGE_UNCOMPRESSED' | 'FILE_TOO_LARGE' | 'RATIO_TOO_HIGH' | 'TOO_DEEP' | 'PATH_TOO_LONG' | 'PATH_ESCAPE' | 'BAD_NAME'
  | 'SPECIAL_FILE' | 'EMAIL_FILE' | 'NESTED_ARCHIVE' | 'NESTED_DIFFERENT' | 'ARCHIVE_TYPE' | 'FILE_TYPE' | 'MACRO_FORMAT' | 'LEGACY_FORMAT' | 'DUPLICATE_NAME'
  | 'NOT_A_DOCX' | 'DOCX_ACTIVE_CONTENT' | 'DOCX_CORRUPT' | 'XML_REFUSED' | 'IMAGE_REFUSED' | 'MANIFEST_INVALID' | 'SANDBOX_FAILED'
  | 'IGNORED_JUNK' | 'IGNORED_LOCK_FILE' | 'RENAMED' | 'NESTED_DROPPED';

export interface Issue { readonly code: IssueCode; readonly entry?: string; readonly message: string }
export interface AcceptedFile { original: string; safe: string; size: number; compressedSize: number; sha256?: string }
export interface IntakeReport {
  accepted: boolean;
  sha256: string;
  sizeBytes: number;
  counts: { entries: number; files: number; accepted: number; ignored: number };
  refusals: Issue[];
  ignored: Issue[];
  notes: Issue[];
  files: AcceptedFile[];
  /** Per Word file: content hash and counts, once the files have been read (stage 4). Absent until then. */
  documents?: DocumentSummary[];
  /** Stages 6 and 7: proposed hubs and link resolution. Absent until the files have been read. */
  analysis?: AnalysisReport;
}
export interface AcceptedEntry { readonly entry: ZipEntry; readonly safe: string }

const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const ext = (name: string) => { const b = name.split('/').pop() ?? ''; const i = b.lastIndexOf('.'); return i > 0 ? b.slice(i).toLowerCase() : ''; };
const base = (name: string) => name.split('/').pop() ?? name;

const EMAIL = new Set(['.eml', '.msg']);
const ARCHIVES = new Set(['.7z', '.rar', '.tar', '.gz', '.tgz', '.bz2', '.xz', '.cab', '.iso', '.jar', '.war', '.lz', '.zst']);
const MACRO = new Set(['.docm', '.dotm', '.xlsm', '.xltm', '.pptm', '.potm', '.ppam', '.xlam', '.sldm']);
const LEGACY = new Set(['.doc', '.dot', '.xls', '.xlt', '.ppt', '.pps', '.pot']);
const isJunk = (n: string) => /(^|\/)__macosx(\/|$)/i.test(n) || /^(\.ds_store|thumbs\.db|desktop\.ini)$/i.test(base(n)) || /^\._/.test(base(n));
const isLock = (n: string) => base(n).startsWith('~$');

const REFUSAL_FROM_ZIP: Record<string, IssueCode> = { NOT_A_ZIP: 'NOT_A_ZIP', ZIP64: 'ZIP64', CORRUPT: 'CORRUPT', TOO_MANY_ENTRIES: 'TOO_MANY_ENTRIES', ENCRYPTED: 'ENCRYPTED', UNSUPPORTED_METHOD: 'UNSUPPORTED_METHOD', OVERLAP: 'OVERLAP', SIZE_MISMATCH: 'SIZE_MISMATCH' };

function emptyReport(buf: Buffer): IntakeReport {
  return { accepted: false, sha256: sha256(buf), sizeBytes: buf.length, counts: { entries: 0, files: 0, accepted: 0, ignored: 0 }, refusals: [], ignored: [], notes: [], files: [] };
}

/** Stage 2 of the importer: decide, from the archive's directory alone (plus a bounded look inside a nested ZIP), whether to accept. */
export function inspectZip(buf: Buffer, limits: IntakeLimits, depth = 0): { report: IntakeReport; accepted: AcceptedEntry[] } {
  const report = emptyReport(buf);
  const refuse = (code: IssueCode, message: string, entry?: string) => { report.refusals.push({ code, message, ...(entry !== undefined ? { entry } : {}) }); };
  const mb = (n: number) => `${Math.round(n / (1024 * 1024))} MB`;

  if (buf.length > limits.maxCompressedBytes) {
    refuse('TOO_LARGE_COMPRESSED', `The upload is ${(buf.length / 1048576).toFixed(1)} MB; the limit is ${mb(limits.maxCompressedBytes)}. Split it into smaller packages.`);
    return { report, accepted: [] };
  }
  let entries: ZipEntry[];
  try {
    entries = readCentralDirectory(buf, limits.maxFiles);
  } catch (e) {
    if (e instanceof ZipFormatError) {
      const code = REFUSAL_FROM_ZIP[e.code] ?? 'CORRUPT';
      refuse(code, code === 'TOO_MANY_ENTRIES' ? `${e.message} Split it into smaller packages.` : e.message);
    } else refuse('CORRUPT', 'The archive could not be read.');
    return { report, accepted: [] };
  }
  report.counts.entries = entries.length;

  type Candidate = { entry: ZipEntry; safe: string };
  const candidates: Candidate[] = [];
  const nested: Candidate[] = [];
  const siblings: Candidate[] = []; // every non-archive file, for comparing a nested archive against
  let totalUncompressed = 0;

  for (const e of entries) {
    const shown = printable(e.name);
    const nm = checkName(e.name, limits);
    if (!nm.ok) {
      const messages: Record<string, string> = {
        PATH_ESCAPE: `"${shown}" tries to write outside the upload folder (an absolute path, a drive letter or ".."). The whole ZIP is refused for safety.`,
        PATH_TOO_LONG: `"${shown}" has a path longer than the ${limits.maxPathLength} characters allowed.`,
        TOO_DEEP: `"${shown}" is nested in more than ${limits.maxDepth} folders.`,
        BAD_NAME: `"${shown}" has an unusable name.`,
      };
      refuse(nm.refusal as IssueCode, messages[nm.refusal!]!, e.name);
      continue;
    }
    if (e.unixType === 0o120000 || (e.unixType !== 0 && e.unixType !== 0o100000 && e.unixType !== 0o040000)) {
      refuse('SPECIAL_FILE', `"${shown}" is a link or special file (symbolic link, device or similar), which is never accepted.`, e.name);
      continue;
    }
    if (e.isDirectory) continue;
    report.counts.files++;
    totalUncompressed += e.uncompressedSize;
    if (nm.changed) report.notes.push({ code: 'RENAMED', entry: e.name, message: `"${shown}" was renamed to "${printable(nm.safe)}" (${nm.changes.join('; ')}).` });

    const safe = nm.safe;
    if (isJunk(safe)) { report.ignored.push({ code: 'IGNORED_JUNK', entry: e.name, message: `"${shown}" is operating-system clutter and was ignored.` }); continue; }
    if (isLock(safe)) { report.ignored.push({ code: 'IGNORED_LOCK_FILE', entry: e.name, message: `"${shown}" is a Word lock file (left behind while a document is open) and was ignored.` }); continue; }

    if (e.uncompressedSize > limits.maxSingleFileBytes) { refuse('FILE_TOO_LARGE', `"${shown}" is ${mb(e.uncompressedSize)} uncompressed; the limit for one file is ${mb(limits.maxSingleFileBytes)}.`, e.name); continue; }
    if (e.uncompressedSize >= RATIO_FLOOR_BYTES && (e.compressedSize === 0 || e.uncompressedSize / e.compressedSize > limits.maxRatio)) {
      refuse('RATIO_TOO_HIGH', `"${shown}" expands by more than ${limits.maxRatio} times, which looks like a decompression bomb.`, e.name);
      continue;
    }

    const x = ext(safe);
    if (EMAIL.has(x)) { refuse('EMAIL_FILE', `"${shown}" is an email file. Email files are not accepted because they carry personal addresses. Save the attachments from the email as .docx files and upload those instead.`, e.name); continue; }
    if (x === '.zip') {
      if (depth > 0) refuse('NESTED_ARCHIVE', `"${shown}" is an archive inside an archive inside an archive; only one level is ever opened.`, e.name);
      else nested.push({ entry: e, safe });
      continue;
    }
    siblings.push({ entry: e, safe });
    if (ARCHIVES.has(x)) { refuse('ARCHIVE_TYPE', `"${shown}" is an archive of a type that is not accepted. Upload the files themselves.`, e.name); continue; }
    if (MACRO.has(x)) { refuse('MACRO_FORMAT', `"${shown}" is a macro-enabled Office file, which is never accepted. Save it as a normal .docx without macros.`, e.name); continue; }
    if (LEGACY.has(x)) { refuse('LEGACY_FORMAT', `"${shown}" is an old binary Office format. Open it in Word and save it as .docx.`, e.name); continue; }
    if (x === '.docx' || (isManifestName(base(safe)) && safe.split('/').length <= 2)) { candidates.push({ entry: e, safe }); continue; }
    refuse('FILE_TYPE', `"${shown}" is not a file type the importer accepts (only .docx Word files and an optional manifest.json or package.json at the top or inside a package folder).`, e.name);
  }

  if (totalUncompressed > limits.maxUncompressedBytes) refuse('TOO_LARGE_UNCOMPRESSED', `Unpacked, the upload would be ${mb(totalUncompressed)}; the limit is ${mb(limits.maxUncompressedBytes)}.`);
  if (buf.length > 0 && totalUncompressed / buf.length > limits.maxRatio && totalUncompressed >= RATIO_FLOOR_BYTES) refuse('RATIO_TOO_HIGH', `The whole upload expands by more than ${limits.maxRatio} times, which looks like a decompression bomb.`);

  // Names that collide once made safe (case, Unicode form) would overwrite each other.
  const seen = new Map<string, string>();
  for (const c of [...candidates, ...nested]) {
    const key = duplicateKey(c.safe);
    const first = seen.get(key);
    if (first !== undefined) refuse('DUPLICATE_NAME', `"${printable(c.entry.name)}" and "${printable(first)}" have the same name once case and Unicode form are ignored. Rename one of them.`, c.entry.name);
    else seen.set(key, c.entry.name);
  }

  // A nested ZIP is opened only to prove that it adds nothing: every file in it must equal a file already in the upload (PTH-01).
  const dropped = new Set<ZipEntry>();
  for (const n of nested) {
    const shown = printable(n.entry.name);
    const nl = nestedLimits(limits);
    try {
      const inner = readEntryData(buf, n.entry, nl.maxCompressedBytes);
      const sub = inspectZip(inner, nl, depth + 1);
      const subProblems = sub.report.refusals.filter((r) => r.code !== 'EMAIL_FILE');
      if (subProblems.length > 0) { refuse('NESTED_DIFFERENT', `"${shown}" is a ZIP inside the ZIP and cannot be accepted: ${subProblems[0]!.message}`, n.entry.name); continue; }
      // Read every inner file (including those the outer rules would refuse, such as emails) and compare with siblings.
      const innerEntries = readCentralDirectory(inner, nl.maxFiles).filter((x) => !x.isDirectory && !isJunk(x.name.replace(/\\/g, '/')) && !isLock(x.name.replace(/\\/g, '/')));
      const outerByBase = new Map<string, Candidate[]>();
      for (const s of siblings) { const k = duplicateKey(base(s.safe)); outerByBase.set(k, [...(outerByBase.get(k) ?? []), s]); }
      let different: string | null = null;
      for (const ie of innerEntries) {
        const innerHash = sha256(readEntryData(inner, ie, nl.maxSingleFileBytes));
        const matches = outerByBase.get(duplicateKey(base(ie.name.replace(/\\/g, '/')))) ?? [];
        const same = matches.some((m) => { try { return sha256(readEntryData(buf, m.entry, limits.maxSingleFileBytes)) === innerHash; } catch { return false; } });
        if (!same) { different = ie.name; break; }
      }
      if (different !== null) refuse('NESTED_DIFFERENT', `"${shown}" is a ZIP inside the ZIP, and "${printable(different)}" in it is not identical to any file already uploaded. Upload the files directly, not inside another ZIP.`, n.entry.name);
      else { dropped.add(n.entry); report.notes.push({ code: 'NESTED_DROPPED', entry: n.entry.name, message: `The ZIP inside the ZIP, "${shown}", only repeats ${innerEntries.length} file(s) already in the upload, so it was dropped.` }); }
    } catch (e) {
      refuse('NESTED_DIFFERENT', `"${shown}" is a ZIP inside the ZIP and could not be checked safely (${e instanceof ZipFormatError ? e.message : 'unreadable'}).`, n.entry.name);
    }
  }

  const accepted: AcceptedEntry[] = candidates.map((c) => ({ entry: c.entry, safe: c.safe }));
  report.counts.ignored = report.ignored.length + dropped.size;
  report.accepted = report.refusals.length === 0;
  if (report.accepted) {
    report.counts.accepted = accepted.length;
    report.files = accepted.map((a) => ({ original: a.entry.name, safe: a.safe, size: a.entry.uncompressedSize, compressedSize: a.entry.compressedSize }));
  }
  return { report, accepted: report.accepted ? accepted : [] };
}
