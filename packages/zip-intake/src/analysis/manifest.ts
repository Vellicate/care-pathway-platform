/**
 * Reads the optional package manifest (DP-06 section 4; file name and place decided in D61: manifest.json, one in each package folder).
 * Only the fields this stage needs are read; unknown fields are ignored; nothing in it is ever executed or followed.
 */
export interface Manifest {
  readonly hub?: string;
  readonly category?: string;
  readonly title?: string;
  readonly placeholders: readonly { target: string; reason: string }[];
  readonly issues: readonly string[];
}
/** Decision D61: the manifest is named manifest.json and there is one in each package folder. */
export const MANIFEST_NAMES = ['manifest.json'] as const;
export const isManifestName = (base: string): boolean => (MANIFEST_NAMES as readonly string[]).includes(base.toLowerCase());

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() !== '' && v.length <= max ? v.trim() : undefined);

export function readManifest(data: Buffer): { manifest: Manifest | null; problem?: string } {
  if (data.length > 256 * 1024) return { manifest: null, problem: 'The manifest file is larger than allowed.' };
  let raw: unknown;
  try { raw = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, '')); } catch { return { manifest: null, problem: 'The manifest file is not valid JSON.' }; }
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return { manifest: null, problem: 'The manifest file must contain one JSON object.' };
  const o = raw as Record<string, unknown>;
  const issues: string[] = [];
  const placeholders: { target: string; reason: string }[] = [];
  const list = Object.hasOwn(o, 'placeholders') ? o['placeholders'] : [];
  if (list !== undefined && !Array.isArray(list)) issues.push('"placeholders" should be a list.');
  else for (const item of (list as unknown[] | undefined ?? []).slice(0, 500)) {
    const target = typeof item === 'string' ? str(item, 260) : item && typeof item === 'object' ? str((item as Record<string, unknown>)['target'] ?? (item as Record<string, unknown>)['name'], 260) : undefined;
    const reason = item && typeof item === 'object' ? str((item as Record<string, unknown>)['reason'], 500) : undefined;
    if (!target) { issues.push('A placeholder entry has no target name.'); continue; }
    if (!reason) issues.push(`The placeholder "${target.slice(0, 80)}" has no reason; each declared placeholder needs one.`);
    placeholders.push({ target, reason: reason ?? '' });
  }
  const hub = str(o['hub'], 260), category = str(o['category'], 120), title = str(o['title'], 200);
  return { manifest: { ...(hub ? { hub } : {}), ...(category ? { category } : {}), ...(title ? { title } : {}), placeholders, issues } };
}
