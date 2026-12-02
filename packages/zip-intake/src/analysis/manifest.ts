/**
 * Reads the optional package manifest (DP-06 section 4). Decision D61: the file is manifest.json and there is one in each
 * package folder. Decision D69: every field of the DP-06 list is read, and `kind` may declare a folder a shared library
 * (no hub needed) or a pathway. Types and lengths are checked; a bad value is reported as an issue and ignored. Unknown
 * fields are ignored. Nothing in it is ever executed, followed or fetched.
 */
/** What "Yes" means for one question, declared by the author or owner (ZIP-10). "normal": a Yes is the normal finding; "abnormal": a Yes is the abnormal finding. */
export interface PolarityDeclaration { readonly question: string; readonly yes: 'normal' | 'abnormal'; readonly note?: string }
export interface Manifest {
  readonly kind?: 'pathway' | 'library';
  readonly category?: string;
  readonly title?: string;
  readonly hub?: string;
  readonly owner?: string;
  readonly secondReviewer?: string;
  readonly version?: string;
  readonly effectiveDate?: string;
  readonly population: readonly string[];
  readonly languages: readonly string[];
  readonly sections: readonly string[];
  readonly shared: readonly { section: string; variation?: string }[];
  readonly placeholders: readonly { target: string; reason: string }[];
  readonly sources: readonly { source: string; version: string; licence: string }[];
  readonly polarity: readonly PolarityDeclaration[];
  readonly issues: readonly string[];
}
export const MANIFEST_NAMES = ['manifest.json'] as const;
export const isManifestName = (base: string): boolean => (MANIFEST_NAMES as readonly string[]).includes(base.toLowerCase());

const str = (v: unknown, max: number): string | undefined => (typeof v === 'string' && v.trim() !== '' && v.length <= max ? v.trim() : undefined);
const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);

export function readManifest(data: Buffer): { manifest: Manifest | null; problem?: string } {
  if (data.length > 256 * 1024) return { manifest: null, problem: 'The manifest file is larger than allowed.' };
  let raw: unknown;
  try { raw = JSON.parse(data.toString('utf8').replace(/^\uFEFF/, '')); } catch { return { manifest: null, problem: 'The manifest file is not valid JSON.' }; }
  if (!isObj(raw)) return { manifest: null, problem: 'The manifest file must contain one JSON object.' };
  const o = raw;
  const issues: string[] = [];
  const get = (k: string): unknown => (Object.hasOwn(o, k) ? o[k] : undefined);

  const text = (k: string, max: number): string | undefined => {
    const v = get(k);
    if (v === undefined) return undefined;
    const s = str(v, max);
    if (s === undefined) issues.push(`"${k}" should be text of up to ${max} characters.`);
    return s;
  };
  const list = (k: string, max = 200, itemMax = 200): string[] => {
    const v = get(k);
    if (v === undefined) return [];
    if (!Array.isArray(v)) { issues.push(`"${k}" should be a list.`); return []; }
    const out: string[] = [];
    for (const item of v.slice(0, max)) { const s = str(item, itemMax); if (s) out.push(s); else issues.push(`An entry in "${k}" is not usable text.`); }
    return out;
  };

  const kindRaw = get('kind');
  let kind: Manifest['kind'];
  if (kindRaw !== undefined) { if (kindRaw === 'pathway' || kindRaw === 'library') kind = kindRaw; else issues.push('"kind" should be "pathway" or "library".'); }

  let effectiveDate = text('effective_date', 10);
  if (effectiveDate !== undefined && (!/^\d{4}-\d{2}-\d{2}$/.test(effectiveDate) || Number.isNaN(Date.parse(effectiveDate)))) { issues.push('"effective_date" should be a real date written YYYY-MM-DD.'); effectiveDate = undefined; }

  const placeholders: { target: string; reason: string }[] = [];
  const ph = get('placeholders');
  if (ph !== undefined && !Array.isArray(ph)) issues.push('"placeholders" should be a list.');
  else for (const item of (ph as unknown[] | undefined ?? []).slice(0, 500)) {
    const target = typeof item === 'string' ? str(item, 260) : isObj(item) ? str(item['target'] ?? item['name'], 260) : undefined;
    const reason = isObj(item) ? str(item['reason'], 500) : undefined;
    if (!target) { issues.push('A placeholder entry has no target name.'); continue; }
    if (!reason) issues.push(`The placeholder "${target.slice(0, 80)}" has no reason; each declared placeholder needs one.`);
    placeholders.push({ target, reason: reason ?? '' });
  }

  const shared: { section: string; variation?: string }[] = [];
  const sh = get('shared');
  if (sh !== undefined && !Array.isArray(sh)) issues.push('"shared" should be a list.');
  else for (const item of (sh as unknown[] | undefined ?? []).slice(0, 200)) {
    const section = typeof item === 'string' ? str(item, 260) : isObj(item) ? str(item['section'], 260) : undefined;
    const variation = isObj(item) ? str(item['variation'], 120) : undefined;
    if (section) shared.push({ section, ...(variation ? { variation } : {}) }); else issues.push('An entry in "shared" has no section name.');
  }

  const sources: { source: string; version: string; licence: string }[] = [];
  const so = get('sources');
  if (so !== undefined && !Array.isArray(so)) issues.push('"sources" should be a list.');
  else for (const item of (so as unknown[] | undefined ?? []).slice(0, 200)) {
    if (!isObj(item)) { issues.push('An entry in "sources" should be an object with source, version and licence.'); continue; }
    const source = str(item['source'], 300), version = str(item['version'], 120), licence = str(item['licence'], 300);
    if (!source) { issues.push('A source entry has no source name.'); continue; }
    if (!version || !licence) issues.push(`The source "${source.slice(0, 80)}" needs both a version and a licence.`);
    sources.push({ source, version: version ?? '', licence: licence ?? '' });
  }

  const polarity: PolarityDeclaration[] = [];
  const po = get('polarity');
  if (po !== undefined && !Array.isArray(po)) issues.push('"polarity" should be a list.');
  else for (const item of (po as unknown[] | undefined ?? []).slice(0, 500)) {
    if (!isObj(item)) { issues.push('An entry in "polarity" should be an object with question and yes.'); continue; }
    const question = str(item['question'], 300);
    const yesRaw = typeof item['yes'] === 'string' ? item['yes'].trim().toLowerCase() : '';
    const note = str(item['note'], 300);
    if (!question) { issues.push('A polarity entry has no question.'); continue; }
    if (yesRaw !== 'normal' && yesRaw !== 'abnormal') { issues.push(`The polarity entry for "${question.slice(0, 80)}" should say whether Yes means "normal" or "abnormal".`); continue; }
    polarity.push({ question, yes: yesRaw, ...(note ? { note } : {}) });
  }

  const category = text('category', 120), title = text('title', 200), hub = text('hub', 260), owner = text('owner', 200), secondReviewer = text('second_reviewer', 200), version = text('version', 60);
  return {
    manifest: {
      ...(kind ? { kind } : {}), ...(category ? { category } : {}), ...(title ? { title } : {}), ...(hub ? { hub } : {}), ...(owner ? { owner } : {}),
      ...(secondReviewer ? { secondReviewer } : {}), ...(version ? { version } : {}), ...(effectiveDate ? { effectiveDate } : {}),
      population: list('population'), languages: list('languages', 40, 60), sections: list('sections', 500, 260), shared, placeholders, sources, polarity, issues,
    },
  };
}
