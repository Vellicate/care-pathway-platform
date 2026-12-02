import { crc32, inflateRawSync } from 'node:zlib';

/**
 * A strict ZIP reader. It reads only the central directory first, validates every field against the file, and
 * decompresses nothing until asked, always with a hard cap on output. Refuses ZIP64, encryption and unusual methods.
 */
export interface ZipEntry {
  /** Name as stored (decoded), before any normalisation. */
  readonly name: string;
  readonly nameBytes: Buffer;
  readonly flags: number;
  readonly method: number;
  readonly crc32: number;
  readonly compressedSize: number;
  readonly uncompressedSize: number;
  readonly localOffset: number;
  readonly dataStart: number;
  readonly isDirectory: boolean;
  /** Unix file type bits when the archive was made on Unix; 0 otherwise. */
  readonly unixType: number;
}

export type ZipErrorCode = 'NOT_A_ZIP' | 'ZIP64' | 'CORRUPT' | 'TOO_MANY_ENTRIES' | 'ENCRYPTED' | 'UNSUPPORTED_METHOD' | 'OVERLAP' | 'SIZE_MISMATCH';
export class ZipFormatError extends Error {
  constructor(readonly code: ZipErrorCode, message: string) {
    super(message);
    this.name = 'ZipFormatError';
  }
}

const EOCD_SIG = 0x06054b50, CD_SIG = 0x02014b50, LOCAL_SIG = 0x04034b50;
const bad = (code: ZipErrorCode, m: string) => new ZipFormatError(code, m);

export function readCentralDirectory(buf: Buffer, maxEntries: number): ZipEntry[] {
  if (buf.length < 22) throw bad('NOT_A_ZIP', 'The file is too small to be a ZIP archive.');
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 65535); i--) {
    if (buf.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
  }
  if (eocd < 0) throw bad('NOT_A_ZIP', 'The file is not a ZIP archive (no end-of-archive record).');
  const total = buf.readUInt16LE(eocd + 10), cdSize = buf.readUInt32LE(eocd + 12), cdOffset = buf.readUInt32LE(eocd + 16);
  if (total === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw bad('ZIP64', 'ZIP64 archives are not accepted.');
  if (total > maxEntries) throw bad('TOO_MANY_ENTRIES', `The archive declares ${total} entries; the limit is ${maxEntries}.`);
  if (cdOffset + cdSize > eocd || cdOffset > buf.length) throw bad('CORRUPT', 'The archive directory points outside the file.');

  const entries: ZipEntry[] = [];
  let p = cdOffset;
  for (let n = 0; n < total; n++) {
    if (p + 46 > cdOffset + cdSize || buf.readUInt32LE(p) !== CD_SIG) throw bad('CORRUPT', 'The archive directory is damaged.');
    const madeBy = buf.readUInt16LE(p + 4), flags = buf.readUInt16LE(p + 8), method = buf.readUInt16LE(p + 10);
    const crc = buf.readUInt32LE(p + 16), comp = buf.readUInt32LE(p + 20), uncomp = buf.readUInt32LE(p + 24);
    const nameLen = buf.readUInt16LE(p + 28), extraLen = buf.readUInt16LE(p + 30), commentLen = buf.readUInt16LE(p + 32);
    const external = buf.readUInt32LE(p + 38), localOffset = buf.readUInt32LE(p + 42);
    if (comp === 0xffffffff || uncomp === 0xffffffff || localOffset === 0xffffffff) throw bad('ZIP64', 'ZIP64 archives are not accepted.');
    const nameStart = p + 46;
    if (nameStart + nameLen + extraLen + commentLen > cdOffset + cdSize) throw bad('CORRUPT', 'The archive directory is damaged.');
    const nameBytes = Buffer.from(buf.subarray(nameStart, nameStart + nameLen));
    const name = nameBytes.toString(flags & 0x800 ? 'utf8' : 'latin1');
    const isDirectory = name.endsWith('/') || name.endsWith('\\');
    const host = madeBy >> 8;
    const unixType = host === 3 ? ((external >>> 16) & 0o170000) : 0;
    if (flags & 1) throw bad('ENCRYPTED', `"${name}" is encrypted; encrypted entries are not accepted.`);
    if (!isDirectory && method !== 0 && method !== 8) throw bad('UNSUPPORTED_METHOD', `"${name}" uses an unsupported compression method (${method}).`);

    // The local header must agree with the directory, and the data must lie wholly before the directory.
    if (localOffset + 30 > cdOffset || buf.readUInt32LE(localOffset) !== LOCAL_SIG) throw bad('CORRUPT', `The data for "${name}" is missing or damaged.`);
    const lNameLen = buf.readUInt16LE(localOffset + 26), lExtraLen = buf.readUInt16LE(localOffset + 28);
    if (lNameLen !== nameLen || !buf.subarray(localOffset + 30, localOffset + 30 + lNameLen).equals(nameBytes)) throw bad('CORRUPT', `The archive is inconsistent about the name "${name}".`);
    const dataStart = localOffset + 30 + lNameLen + lExtraLen;
    if (dataStart + comp > cdOffset) throw bad('CORRUPT', `The data for "${name}" runs past the end of the archive.`);
    entries.push({ name, nameBytes, flags, method, crc32: crc, compressedSize: comp, uncompressedSize: uncomp, localOffset, dataStart, isDirectory, unixType });
    p = nameStart + nameLen + extraLen + commentLen;
  }

  // Overlapping data ranges are the signature of "quine" zip bombs: refuse any overlap.
  const ranges = entries.filter((e) => !e.isDirectory).map((e) => [e.localOffset, e.dataStart + e.compressedSize] as const).sort((a, b) => a[0] - b[0]);
  for (let i = 1; i < ranges.length; i++) if (ranges[i]![0] < ranges[i - 1]![1]) throw bad('OVERLAP', 'The archive has overlapping entries, which is a known trick to hide very large content.');
  return entries;
}

/**
 * Read one entry with a hard cap on output, then check the real size and CRC against what the directory declared.
 * Declared sizes can lie; this is what catches it (and stops memory use at `maxBytes` regardless).
 */
export function readEntryData(buf: Buffer, e: ZipEntry, maxBytes: number): Buffer {
  const raw = buf.subarray(e.dataStart, e.dataStart + e.compressedSize);
  let out: Buffer;
  if (e.method === 0) {
    if (raw.length > maxBytes) throw bad('SIZE_MISMATCH', `"${e.name}" is larger than allowed.`);
    out = Buffer.from(raw);
  } else {
    try {
      out = inflateRawSync(raw, { maxOutputLength: Math.min(maxBytes, e.uncompressedSize) + 1 });
    } catch (err) {
      const code = (err as { code?: string }).code;
      throw bad(code === 'ERR_BUFFER_TOO_LARGE' ? 'SIZE_MISMATCH' : 'CORRUPT', code === 'ERR_BUFFER_TOO_LARGE' ? `"${e.name}" expands to more than it declared (a decompression bomb or a damaged file).` : `"${e.name}" cannot be decompressed (it is damaged).`);
    }
  }
  if (out.length !== e.uncompressedSize) throw bad('SIZE_MISMATCH', `"${e.name}" is not the size the archive declared.`);
  if (crc32(out) !== e.crc32) throw bad('CORRUPT', `"${e.name}" is damaged (checksum mismatch).`);
  return out;
}
