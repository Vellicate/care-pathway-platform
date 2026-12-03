import { createHash } from 'node:crypto';
import { POPULATIONS, RuleError, type GoldenCase, type Population, type ScoreBand, type ScoreComponent, type ScoreDefinition, type ScoreOption } from './types.js';

const ID = /^[a-z][a-z0-9_-]{0,47}$/;
const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const bad = (m: string) => new RuleError('INVALID', m);
const text = (v: unknown, what: string, min: number, max: number): string => {
  if (typeof v !== 'string') throw bad(`${what} must be text.`);
  const t = v.replace(/\s+/g, ' ').trim();
  if (t.length < min || t.length > max) throw bad(`${what} must be ${min === 0 ? `at most ${max}` : `between ${min} and ${max}`} characters.`);
  if (/[\u0000-\u001f\u007f]/.test(t)) throw bad(`${what} has control characters.`);
  return t;
};
const onlyKeys = (o: Record<string, unknown>, allowed: readonly string[], what: string) => { for (const k of Object.keys(o)) if (!allowed.includes(k)) throw bad(`Unknown field "${k.slice(0, 40)}" in ${what}.`); };
const id = (v: unknown, what: string): string => { if (typeof v !== 'string' || !ID.test(v)) throw bad(`${what} must be a short id of lower-case letters, digits, "-" or "_".`); return v; };
const int = (v: unknown, what: string, lo: number, hi: number): number => { if (typeof v !== 'number' || !Number.isInteger(v) || v < lo || v > hi) throw bad(`${what} must be a whole number from ${lo} to ${hi}.`); return v; };

/** Read a definition from untrusted input, strictly. Points may be null (a draft); everything else is checked. */
export function parseDefinition(input: unknown): ScoreDefinition {
  if (!isObj(input)) throw bad('The rule must be an object.');
  onlyKeys(input, ['kind', 'name', 'population', 'components', 'bands', 'source'], 'the rule');
  if (input['kind'] !== 'score') throw bad('"kind" must be "score".');
  const population = input['population'];
  if (typeof population !== 'string' || !(POPULATIONS as readonly string[]).includes(population)) throw bad(`"population" must be one of ${POPULATIONS.join(', ')}.`);
  if (!Array.isArray(input['components']) || input['components'].length < 1 || input['components'].length > 12) throw bad('A score needs 1 to 12 components.');
  const seen = new Set<string>();
  const components: ScoreComponent[] = input['components'].map((c, i) => {
    if (!isObj(c)) throw bad(`Component ${i + 1} must be an object.`);
    onlyKeys(c, ['id', 'label', 'options'], `component ${i + 1}`);
    const cid = id(c['id'], `Component ${i + 1} "id"`);
    if (seen.has(cid)) throw bad(`Two components have the id "${cid}".`);
    seen.add(cid);
    if (!Array.isArray(c['options']) || c['options'].length < 2 || c['options'].length > 20) throw bad(`Component ${i + 1} needs 2 to 20 options.`);
    const oseen = new Set<string>();
    const options: ScoreOption[] = c['options'].map((o, j) => {
      if (!isObj(o)) throw bad(`Option ${j + 1} of component ${i + 1} must be an object.`);
      onlyKeys(o, ['id', 'label', 'points', 'excluded'], `option ${j + 1} of component ${i + 1}`);
      const oid = id(o['id'], `Option ${j + 1} of component ${i + 1} "id"`);
      if (oseen.has(oid)) throw bad(`Two options of component ${i + 1} have the id "${oid}".`);
      oseen.add(oid);
      if (o['excluded'] !== undefined && typeof o['excluded'] !== 'boolean') throw bad(`"excluded" of option ${j + 1} of component ${i + 1} must be true or false.`);
      const excluded = o['excluded'] === true;
      if (excluded && o['points'] !== null) throw bad(`Option ${j + 1} of component ${i + 1} is marked "not an answer", so it cannot have points.`);
      const label = text(o['label'], `Option ${j + 1} of component ${i + 1} "label"`, 1, 200);
      return excluded ? { id: oid, label, points: null, excluded: true as const } : { id: oid, label, points: o['points'] === null ? null : int(o['points'], `Points for option ${j + 1} of component ${i + 1}`, -50, 50) };
    });
    return { id: cid, label: text(c['label'], `Component ${i + 1} "label"`, 1, 200), options };
  });
  if (!Array.isArray(input['bands']) || input['bands'].length > 12) throw bad('"bands" must be a list of at most 12.');
  const bseen = new Set<string>();
  const bands: ScoreBand[] = input['bands'].map((b, i) => {
    if (!isObj(b)) throw bad(`Band ${i + 1} must be an object.`);
    onlyKeys(b, ['id', 'from', 'to', 'label'], `band ${i + 1}`);
    const bid = id(b['id'], `Band ${i + 1} "id"`);
    if (bseen.has(bid)) throw bad(`Two bands have the id "${bid}".`);
    bseen.add(bid);
    const from = int(b['from'], `Band ${i + 1} "from"`, -1000, 1000); const to = int(b['to'], `Band ${i + 1} "to"`, -1000, 1000);
    if (from > to) throw bad(`Band ${i + 1} starts above where it ends.`);
    return { id: bid, from, to, label: text(b['label'], `Band ${i + 1} "label"`, 1, 200) };
  });
  let source: ScoreDefinition['source'];
  if (input['source'] !== undefined) {
    const s = input['source'];
    if (!isObj(s)) throw bad('"source" must be an object.');
    onlyKeys(s, ['importId', 'candidateIds'], '"source"');
    if (typeof s['importId'] !== 'string' || s['importId'].length > 64 || !Array.isArray(s['candidateIds']) || s['candidateIds'].length > 12 || s['candidateIds'].some((x) => typeof x !== 'string' || x.length > 64)) throw bad('"source" is not valid.');
    source = { importId: s['importId'], candidateIds: s['candidateIds'] as string[] };
  }
  return { kind: 'score', name: text(input['name'], '"name"', 1, 120), population: population as Population, components, bands, ...(source ? { source } : {}) };
}

/** The lowest and highest total the options allow, or null while any points are missing. */
export function totalRange(def: ScoreDefinition): { min: number; max: number } | null {
  let min = 0; let max = 0;
  for (const c of def.components) {
    const pts = c.options.filter((o) => !o.excluded).map((o) => o.points);
    if (pts.length === 0 || pts.some((p) => p === null)) return null;
    min += Math.min(...(pts as number[])); max += Math.max(...(pts as number[]));
  }
  return { min, max };
}

/** What stops a definition from being ready, in plain words. Empty means complete. */
export function definitionProblems(def: ScoreDefinition): string[] {
  const out: string[] = [];
  for (const c of def.components) {
    for (const o of c.options) if (!o.excluded && o.points === null) out.push(`"${o.label}" in "${c.label}" has no points yet: give it points, or tick "Not an answer" if it is only a prompt.`);
    const answers = c.options.filter((o) => !o.excluded).length;
    if (answers < 2) out.push(`"${c.label}" needs at least two answers; ${answers === 0 ? 'none is left' : 'only one is left'}.`);
  }
  const range = totalRange(def);
  if (range && def.bands.length > 0) {
    const sorted = [...def.bands].sort((a, b) => a.from - b.from);
    if (sorted[0]!.from !== range.min) out.push(`The first band starts at ${sorted[0]!.from}, but the lowest possible total is ${range.min}.`);
    for (let i = 1; i < sorted.length; i++) {
      const prev = sorted[i - 1]!; const cur = sorted[i]!;
      if (cur.from <= prev.to) out.push(`The bands "${prev.label}" and "${cur.label}" overlap.`);
      else if (cur.from !== prev.to + 1) out.push(`No band covers the totals from ${prev.to + 1} to ${cur.from - 1}.`);
    }
    if (sorted[sorted.length - 1]!.to !== range.max) out.push(`The last band ends at ${sorted[sorted.length - 1]!.to}, but the highest possible total is ${range.max}.`);
  }
  return out;
}

/** Score a set of answers. Every component must be answered with one of its options; there is no partial answer. */
export function evaluate(def: ScoreDefinition, answers: unknown): { total: number; band: ScoreBand | null } {
  if (!isObj(answers)) throw new RuleError('BAD_ANSWERS', 'The answers must be an object of component to option.');
  for (const k of Object.keys(answers)) if (!def.components.some((c) => c.id === k)) throw new RuleError('BAD_ANSWERS', `"${k.slice(0, 40)}" is not a component of this score.`);
  let total = 0;
  for (const c of def.components) {
    const chosen = answers[c.id];
    if (typeof chosen !== 'string') throw new RuleError('BAD_ANSWERS', `"${c.label}" has not been answered.`);
    const o = c.options.find((x) => x.id === chosen);
    if (!o) throw new RuleError('BAD_ANSWERS', `"${chosen.slice(0, 40)}" is not an option of "${c.label}".`);
    if (o.excluded) throw new RuleError('BAD_ANSWERS', `"${o.label}" is not an answer to "${c.label}".`);
    if (o.points === null) throw new RuleError('BAD_ANSWERS', `"${o.label}" has no points, so this score cannot be worked out.`);
    total += o.points;
  }
  const band = def.bands.find((b) => total >= b.from && total <= b.to) ?? null;
  return { total, band };
}

export function parseGolden(input: unknown, def: ScoreDefinition): GoldenCase[] {
  if (!Array.isArray(input) || input.length > 60) throw bad('"golden" must be a list of at most 60 cases.');
  const seen = new Set<string>();
  return input.map((g, i) => {
    if (!isObj(g)) throw bad(`Golden case ${i + 1} must be an object.`);
    onlyKeys(g, ['id', 'label', 'answers', 'expectedTotal', 'expectedBand'], `golden case ${i + 1}`);
    const gid = id(g['id'], `Golden case ${i + 1} "id"`);
    if (seen.has(gid)) throw bad(`Two golden cases have the id "${gid}".`);
    seen.add(gid);
    if (!isObj(g['answers'])) throw bad(`Golden case ${i + 1} "answers" must be an object.`);
    const answers: Record<string, string> = {};
    for (const [k, v] of Object.entries(g['answers'])) {
      const c = def.components.find((x) => x.id === k);
      if (!c) throw bad(`Golden case ${i + 1} answers a component that is not in the score.`);
      if (typeof v !== 'string' || !c.options.some((o) => o.id === v && !o.excluded)) throw bad(`Golden case ${i + 1} chooses something that is not an option of "${c.label}".`);
      answers[k] = v;
    }
    const band = g['expectedBand'];
    if (band !== null && (typeof band !== 'string' || !def.bands.some((b) => b.id === band))) throw bad(`Golden case ${i + 1} expects a band that does not exist.`);
    return { id: gid, label: text(g['label'], `Golden case ${i + 1} "label"`, 1, 120), answers, expectedTotal: int(g['expectedTotal'], `Golden case ${i + 1} "expectedTotal"`, -1000, 1000), expectedBand: band as string | null };
  });
}

export interface GoldenResult { readonly case: GoldenCase; readonly actualTotal: number | null; readonly actualBand: string | null; readonly pass: boolean; readonly reason: string }
/** Run every golden case against the definition. A case that cannot be worked out fails. */
export function runGolden(def: ScoreDefinition, golden: readonly GoldenCase[]): GoldenResult[] {
  return golden.map((g) => {
    try {
      const r = evaluate(def, g.answers);
      const band = r.band?.id ?? null;
      const reasons: string[] = [];
      if (r.total !== g.expectedTotal) reasons.push(`the total is ${r.total}, not ${g.expectedTotal}`);
      if (band !== g.expectedBand) reasons.push(`the band is ${r.band?.label ?? 'none'}, not ${g.expectedBand ? (def.bands.find((b) => b.id === g.expectedBand)?.label ?? 'unknown') : 'none'}`);
      return { case: g, actualTotal: r.total, actualBand: band, pass: reasons.length === 0, reason: reasons.join('; ') };
    } catch (e) {
      return { case: g, actualTotal: null, actualBand: null, pass: false, reason: e instanceof RuleError ? e.message : 'could not be worked out' };
    }
  });
}

export const MIN_GOLDEN_CASES = 3;
/** The golden cases must reach the lowest and highest possible totals and every band: the edges are where scores go wrong. */
export function coverageProblems(def: ScoreDefinition, golden: readonly GoldenCase[]): string[] {
  const out: string[] = [];
  if (golden.length < MIN_GOLDEN_CASES) out.push(`At least ${MIN_GOLDEN_CASES} golden cases are needed; there ${golden.length === 1 ? 'is' : 'are'} ${golden.length}.`);
  const range = totalRange(def);
  if (!range) return out;
  const expected = golden.map((g) => g.expectedTotal);
  if (!expected.includes(range.min)) out.push(`No golden case expects the lowest possible total, ${range.min}.`);
  if (!expected.includes(range.max)) out.push(`No golden case expects the highest possible total, ${range.max}.`);
  for (const b of def.bands) if (!golden.some((g) => g.expectedBand === b.id)) out.push(`No golden case expects the band "${b.label}".`);
  return out;
}

const canon = (v: unknown): string => (Array.isArray(v) ? `[${v.map(canon).join(',')}]` : isObj(v) ? `{${Object.keys(v).sort().map((k) => `${JSON.stringify(k)}:${canon(v[k])}`).join(',')}}` : JSON.stringify(v));
/** The identity of a version's content. An approval belongs to one hash, so any edit voids it. */
export const hashOf = (def: ScoreDefinition, golden: readonly GoldenCase[]): string => createHash('sha256').update(canon({ definition: def, golden })).digest('hex');
