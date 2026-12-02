import { DocxParseError } from './types.js';

/**
 * Images inside Word files (DP-04 H-08): a header check, not a pixel decode. Only PNG, JPEG and GIF are accepted (never
 * SVG or metafiles, which can carry scripts), with size and dimension limits and a sanity check of the file's own header.
 */
export interface ImageInfo { readonly format: 'png' | 'jpeg' | 'gif'; readonly width: number; readonly height: number }
export const IMAGE_LIMITS = { maxBytes: 10 * 1024 * 1024, maxSide: 10_000, maxPixels: 40_000_000 } as const;

const refuse = (m: string) => new DocxParseError('IMAGE_REFUSED', m);

export function inspectImage(b: Buffer): ImageInfo {
  if (b.length > IMAGE_LIMITS.maxBytes) throw refuse('A picture in the Word file is larger than allowed.');
  let info: ImageInfo | null = null;
  if (b.length >= 24 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) {
    if (b.readUInt32BE(8) !== 13 || b.toString('latin1', 12, 16) !== 'IHDR') throw refuse('A PNG picture in the Word file is damaged (its header is wrong).');
    if (b.subarray(Math.max(0, b.length - 32)).indexOf('IEND', 0, 'latin1') === -1) throw refuse('A PNG picture in the Word file is damaged (it is cut short).');
    info = { format: 'png', width: b.readUInt32BE(16), height: b.readUInt32BE(20) };
  } else if (b.length >= 10 && (b.toString('latin1', 0, 6) === 'GIF87a' || b.toString('latin1', 0, 6) === 'GIF89a')) {
    info = { format: 'gif', width: b.readUInt16LE(6), height: b.readUInt16LE(8) };
  } else if (b.length >= 4 && b[0] === 0xff && b[1] === 0xd8) {
    let i = 2;
    while (i + 9 < b.length) {
      if (b[i] !== 0xff) { i++; continue; }
      const marker = b[i + 1]!;
      if (marker === 0xd8 || marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7) || marker === 0xff) { i += marker === 0xff ? 1 : 2; continue; }
      const len = b.readUInt16BE(i + 2);
      if (marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) { info = { format: 'jpeg', height: b.readUInt16BE(i + 5), width: b.readUInt16BE(i + 7) }; break; }
      if (len < 2) break;
      i += 2 + len;
    }
    if (!info) throw refuse('A JPEG picture in the Word file is damaged (no size found).');
  }
  if (!info) throw refuse('A picture in the Word file is not a PNG, JPEG or GIF, which are the only picture types accepted.');
  if (info.width < 1 || info.height < 1 || info.width > IMAGE_LIMITS.maxSide || info.height > IMAGE_LIMITS.maxSide || info.width * info.height > IMAGE_LIMITS.maxPixels) {
    throw refuse(`A picture in the Word file has unreasonable dimensions (${info.width} by ${info.height}).`);
  }
  return info;
}
