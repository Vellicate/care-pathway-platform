import { DOCX_LIMITS, type DocxLimits } from './limits.js';
import { ZipFormatError, readCentralDirectory, readEntryData } from './zip.js';

/** Word files are ZIP archives. This checks the structure (not the extension) and refuses active content. */
export interface DocxProblem { readonly code: 'NOT_A_DOCX' | 'DOCX_CORRUPT' | 'DOCX_ACTIVE_CONTENT'; readonly message: string }

const FORBIDDEN_PREFIXES = ['word/embeddings/', 'word/activex/', 'word/vbaproject', 'word/vbadata', 'word/macrosheets/', 'customui/'];

export function inspectDocx(buf: Buffer, limits: DocxLimits = DOCX_LIMITS): DocxProblem[] {
  if (buf.length < 4 || buf.readUInt32LE(0) !== 0x04034b50) return [{ code: 'NOT_A_DOCX', message: 'This file is named like a Word file but is not one (it is not a ZIP-based document).' }];
  const problems: DocxProblem[] = [];
  let entries;
  try {
    entries = readCentralDirectory(buf, limits.maxEntries);
  } catch (e) {
    return [{ code: 'DOCX_CORRUPT', message: `The Word file is damaged or not valid: ${e instanceof ZipFormatError ? e.message : 'unreadable'}` }];
  }
  const lower = new Map(entries.map((e) => [e.name.replace(/\\/g, '/').toLowerCase(), e]));
  if (!lower.has('[content_types].xml') || !lower.has('word/document.xml')) problems.push({ code: 'DOCX_CORRUPT', message: 'The Word file is missing its main parts, so it cannot be a normal Word document.' });

  let total = 0;
  for (const e of entries) {
    if (e.isDirectory) continue;
    total += e.uncompressedSize;
    if (e.uncompressedSize > limits.maxEntryBytes) problems.push({ code: 'DOCX_CORRUPT', message: 'The Word file contains a part that is far too large.' });
    if (e.compressedSize > 0 && e.uncompressedSize > 16 * 1024 && e.uncompressedSize / e.compressedSize > limits.maxRatio) problems.push({ code: 'DOCX_CORRUPT', message: 'The Word file contains a part that expands suspiciously (possible decompression bomb).' });
    const n = e.name.replace(/\\/g, '/').toLowerCase();
    if (FORBIDDEN_PREFIXES.some((f) => n.startsWith(f))) problems.push({ code: 'DOCX_ACTIVE_CONTENT', message: 'The Word file contains macros or embedded objects, which are not accepted. Save a copy without them.' });
  }
  if (total > limits.maxTotalBytes) problems.push({ code: 'DOCX_CORRUPT', message: 'The Word file expands to far more than expected.' });
  if (problems.length > 0) return dedupe(problems);

  const read = (name: string): string => {
    const e = lower.get(name);
    return e ? readEntryData(buf, e, 2 * 1024 * 1024).toString('utf8') : '';
  };
  try {
    const types = read('[content_types].xml');
    if (/macroEnabled|vbaProject/i.test(types)) problems.push({ code: 'DOCX_ACTIVE_CONTENT', message: 'The Word file is macro-enabled, which is not accepted. Save it as a normal .docx.' });
    const settingsRels = read('word/_rels/settings.xml.rels');
    if (/attachedTemplate/i.test(settingsRels) && /TargetMode\s*=\s*"External"/i.test(settingsRels)) problems.push({ code: 'DOCX_ACTIVE_CONTENT', message: 'The Word file points at an external template, which is never fetched and not accepted. Remove the attached template.' });
  } catch (e) {
    problems.push({ code: 'DOCX_CORRUPT', message: `The Word file is damaged: ${e instanceof ZipFormatError ? e.message : 'unreadable'}` });
  }
  return dedupe(problems);
}

function dedupe(p: DocxProblem[]): DocxProblem[] {
  const seen = new Set<string>();
  return p.filter((x) => (seen.has(x.message) ? false : (seen.add(x.message), true)));
}
