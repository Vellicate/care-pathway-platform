/**
 * Name matching (DP-04 sections 2 and 5). Two keys, so the same input always gives the same answer:
 *  - fileKey: case, spacing, apostrophes and ampersands mapped, a trailing " copy" removed (used to match link targets);
 *  - looseKey: fileKey with all punctuation also ignored (used to match a hub to its package name).
 */
export function fileKey(name: string): string {
  const base = name.replace(/\\/g, '/').split('/').pop() ?? name;
  return base
    .replace(/\.docx$/i, '')
    .normalize('NFC')
    .toLowerCase()
    .replace(/[\u2018\u2019\u02bc`\u00b4]/g, "'")
    .replace(/&/g, ' and ')
    .replace(/[_]+/g, ' ')
    .replace(/\s+/g, ' ')
    .replace(/\s+copy(\s+\d+)?$/, '')
    .trim();
}
export const looseKey = (name: string): string => fileKey(name).replace(/[^\p{L}\p{N}]+/gu, '');

/** The names a package might go by: its folder name, and the part after its last hyphen ("Headache ...-Glaucoma"). */
export function packageNameCandidates(folder: string): string[] {
  const out = new Set<string>([folder]);
  const i = folder.lastIndexOf('-');
  if (i > 0 && i < folder.length - 1) out.add(folder.slice(i + 1));
  return [...out].map((n) => n.trim()).filter((n) => n !== '');
}

export function safeDecode(s: string): string { try { return decodeURIComponent(s); } catch { return s; } }
