import { parseDocx } from './canonical/ooxml.js';
import type { DocumentSummary } from './canonical/types.js';
import { inspectDocx } from './docx.js';
import { extractAccepted } from './extract.js';
import { inspectZip, type IntakeReport, type Issue } from './inspect.js';
import type { IntakeLimits } from './limits.js';
import { printable } from './names.js';
import { ZipFormatError } from './zip.js';

/**
 * Stages 2 and 3 together: inspect the archive, and if it is acceptable extract it into `scratchDir` (when given),
 * checking every Word file's structure on the way. Returns the report either way. The caller owns the scratch folder
 * and must delete it, especially when the report is not accepted.
 */
export function runIntake(zip: Buffer, limits: IntakeLimits, scratchDir?: string): IntakeReport {
  const { report, accepted } = inspectZip(zip, limits);
  if (!report.accepted || !scratchDir) return report;
  const problems: Issue[] = [];
  const documents: DocumentSummary[] = [];
  try {
    const result = extractAccepted(zip, accepted, limits, scratchDir, (safe, data) => {
      if (!safe.toLowerCase().endsWith('.docx')) return;
      const structural = inspectDocx(data);
      for (const p of structural) problems.push({ code: p.code, entry: safe, message: `"${printable(safe)}": ${p.message}` });
      if (structural.length > 0) return;
      // Stages 4 and 5: read the Word file into its canonical form. Only a summary goes into the report.
      const parsed = parseDocx(data, safe);
      for (const p of parsed.problems) problems.push({ code: p.code, entry: safe, message: `"${printable(safe)}": ${p.message}` });
      if (parsed.document) documents.push({ path: safe, sha256: parsed.document.sha256, contentHash: parsed.document.contentHash, stats: parsed.document.stats, issues: parsed.document.issues });
    });
    const hashes = new Map(result.files.map((f) => [f.safe, f.sha256]));
    report.files = report.files.map((f) => ({ ...f, ...(hashes.has(f.safe) ? { sha256: hashes.get(f.safe)! } : {}) }));
    report.documents = documents;
  } catch (e) {
    problems.push({ code: e instanceof ZipFormatError && e.code === 'SIZE_MISMATCH' ? 'SIZE_MISMATCH' : 'CORRUPT', message: e instanceof ZipFormatError ? e.message : 'The files could not be unpacked safely.' });
  }
  if (problems.length > 0) {
    report.refusals.push(...problems);
    report.accepted = false;
    report.counts.accepted = 0;
    report.files = [];
    delete report.documents;
  }
  return report;
}
