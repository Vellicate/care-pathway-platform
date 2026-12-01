import { createHash } from 'node:crypto';
import { mkdirSync, writeFileSync } from 'node:fs';
import { dirname, resolve, sep } from 'node:path';
import type { IntakeLimits } from './limits.js';
import type { AcceptedEntry } from './inspect.js';
import { ZipFormatError, readEntryData } from './zip.js';

export interface ExtractedFile { safe: string; sha256: string; size: number }

/**
 * Stage 3: write the accepted files into a fresh scratch folder. Defence in depth: every target path is checked to
 * stay inside the folder even though names were already vetted; files are created exclusively (never overwritten, never
 * through an existing link); every file is read with a hard cap and checked against its declared size and checksum;
 * the running total is capped. `verify` can refuse a file's content before it is written.
 */
export function extractAccepted(
  buf: Buffer, accepted: readonly AcceptedEntry[], limits: IntakeLimits, destDir: string,
  verify?: (safe: string, data: Buffer) => void,
): { files: ExtractedFile[]; totalBytes: number } {
  const root = resolve(destDir);
  const files: ExtractedFile[] = [];
  let totalBytes = 0;
  for (const a of accepted) {
    const target = resolve(root, a.safe);
    if (target !== root && !target.startsWith(root + sep)) throw new ZipFormatError('CORRUPT', 'An entry would be written outside the scratch folder.');
    const data = readEntryData(buf, a.entry, limits.maxSingleFileBytes);
    totalBytes += data.length;
    if (totalBytes > limits.maxUncompressedBytes) throw new ZipFormatError('SIZE_MISMATCH', 'The files unpack to more than the total limit.');
    verify?.(a.safe, data);
    mkdirSync(dirname(target), { recursive: true, mode: 0o700 });
    writeFileSync(target, data, { flag: 'wx', mode: 0o600 });
    files.push({ safe: a.safe, sha256: createHash('sha256').update(data).digest('hex'), size: data.length });
  }
  return { files, totalBytes };
}
