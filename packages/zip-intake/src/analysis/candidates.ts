import { createHash } from 'node:crypto';
import type { CanonicalElement } from '../canonical/types.js';
import type { PolarityDeclaration } from './manifest.js';
import { isYesNo, questionKey, readPolarity, type PolarityRead } from './polarity.js';
export { questionKey } from './polarity.js';

/**
 * Candidate rules (DP-04 section 7, stage 9). The importer FINDS, LISTS and CLASSIFIES; it never interprets and never runs
 * anything. Each candidate keeps its source text, file and place, the numbers and units found, a proposed structure for the
 * owner to edit, an empty population tag, and the status "unapproved". Detection is deliberately a little broad: it is a list
 * for a person to review, so a false positive costs a glance and a miss could hide a rule.
 *
 * Severity (DP-04 section 8): advice carried inside an option label is a WARNING; a dose or formula whose units conflict with its
 * own worked example is a BLOCKER (the document must be corrected and uploaded again); everything else is INFORMATION.
 */
export type CandidateType = 'scoring' | 'criteria_list' | 'threshold' | 'dose_regimen' | 'formula' | 'advice_in_option' | 'conditional' | 'polarity_conflict';
export const CANDIDATE_TYPES: readonly CandidateType[] = ['scoring', 'criteria_list', 'threshold', 'dose_regimen', 'formula', 'advice_in_option', 'conditional', 'polarity_conflict'];
export type Severity = 'blocker' | 'warning' | 'information';

export interface NumberUnit { readonly value: string; readonly unit: string; readonly comparator?: string }
export interface RuleCandidate {
  readonly id: string;
  readonly type: CandidateType;
  readonly severity: Severity;
  readonly file: string;
  readonly paragraph: number;
  readonly source: string;
  readonly numbers: readonly NumberUnit[];
  /** A starting point for the owner to edit. Never executed. */
  readonly proposed: Readonly<Record<string, unknown>>;
  readonly population: null;
  readonly status: 'unapproved';
  /** Plain-language reasons, for a blocker or warning. */
  readonly issues: readonly string[];
}
export interface CandidateReport {
  candidates: RuleCandidate[];
  counts: Record<CandidateType, number>;
  blockers: number;
  warnings: number;
  /** Distinct option sets with advice inside a "Yes" label, and how many of them use "Yes." exactly (the design's wording). */
  adviceOptionSets: { total: number; yesPeriod: number };
  truncated: boolean;
  /** Yes/No questions and what the authors have said Yes means. Absent in reports stored by older importer versions. */
  polarity: PolarityReport;
}
export interface PolarityReport {
  /** Yes/No questions in the upload. */
  yesNo: number;
  /** With a polarity line beside them, and what it says. */
  withLine: number; normal: number; abnormal: number; unstated: number;
  /** Declared only in the manifest; and with no declaration at all. */
  viaManifest: number; undeclared: number;
  /** Polarity lines beside no Yes/No question. */
  orphans: number;
}
export interface CandidateDoc { readonly path: string; readonly elements: readonly CanonicalElement[] }

const CAP = 2000;
const clean = (s: string) => s.replace(/\s+/g, ' ').trim();
const cut = (s: string, n = 400) => (s.length > n ? `${s.slice(0, n)}...` : s);
// Operators are folded to plain ones so a worked example written with symbols can be read: ✖️ and * to ×, ➗ to ÷.
const ops = (s: string) => s.replace(/\u2716\ufe0f?|\*/g, '×').replace(/\u2797/g, '÷');

const UNIT = '(mg|mcg|µg|ug|g|kg|ml|mL|l|L|mmol|mEq|meq|units?|IU|mm|cm|m|%|bpm|mmHg|°C|hours?|hrs?|h|minutes?|mins?|days?|weeks?|months?|years?|/min|/kg)';
const NUM_UNIT = new RegExp(`(\\d+(?:[.,]\\d+)?)\\s*${UNIT}(?![A-Za-z])`, 'g');
const COMPARE = /(≥|≤|>=|<=|&gt;|&lt;|>|<)\s*(\d+(?:[.,]\d+)?)\s*(mg|mcg|µg|g|kg|ml|mL|mmol|mm|cm|%|bpm|mmHg|°C|hours?|minutes?|days?|weeks?|months?|years?|-?year-old)?/gi;

function numbersIn(text: string): NumberUnit[] {
  const out: NumberUnit[] = []; const t = ops(text);
  for (const m of t.matchAll(NUM_UNIT)) out.push({ value: m[1]!.replace(',', '.'), unit: m[2]! });
  for (const m of t.matchAll(COMPARE)) out.push({ value: m[2]!.replace(',', '.'), unit: m[3] ?? '', comparator: m[1]!.replace('&gt;', '>').replace('&lt;', '<') });
  return out.slice(0, 20);
}
const idOf = (file: string, para: number, type: string, text: string) => createHash('sha256').update(`${file}|${para}|${type}|${text}`).digest('hex').slice(0, 16);

/**
 * Decision S6 (the clinical owner): "follow whatever is written after Yes". Any "Yes" option followed by text is advice carried in
 * the label, whatever separates it ("Yes. ...", "Yes- ...", "YES: ...", "Yes = ...", "Yes needs ..."). A bare "Yes" or "Yes." is not.
 * Returns the text after "Yes", or null.
 */
export function adviceAfterYes(option: string): string | null {
  const m = /^yes(?=[\s.:;,=\u2013\u2014(\[-])\s*[.:;,=\u2013\u2014-]?\s*(\S.*)$/i.exec(clean(option));
  if (!m) return null;
  const rest = m[1]!.trim();
  return /[\p{L}\p{N}]/u.test(rest) ? rest : null;
}
const SCORE_OPT = /\b(score|points?|pts)\b\s*[:=]?\s*[-+]?\d|[-+]?\d+\s*points?\b/i;
const SCORE_TEXT = /\bscor(e|ing)\b[^.]{0,80}\d|\d[^.]{0,40}\b(points?|score)\b|\b(total|maximum|max)\s+score\b/i;
const DOSE = new RegExp(`\\d+(?:[.,]\\d+)?\\s*(mg|mcg|µg|ug|g|ml|mL|mmol|mEq|units?|IU)\\b(\\s*/\\s*(kg|h|hr|day|min))?`, 'i');
const ROUTE = /\b(iv|ivi|im|po|sc|s\/c|sub-?cut|oral(ly)?|intravenous(ly)?|intramuscular(ly)?|nebuli[sz]ed|topical(ly)?|sublingual|subcutaneous(ly)?)\b/i;
const FREQ = /\b(od|bd|tds|qds|qid|tid|bid|stat|daily|once|twice|\d+-?hourly|every\s+\d+\s*(h|hrs?|hours?)|q\d+h|q\.d\.s\.|per day)\b/i;
const DURATION = /\bfor\s+(\d+(?:\s*-\s*\d+)?|one|two|three|four|five|six|seven)\s*(days?|weeks?|months?|hours?)\b/i;
const CONDITIONAL = /\bif\b[^.;?]{2,140}(,|\bthen\b|\bgive\b|\bconsider\b|\bperform\b|\brefer\b|\badmit\b|\bstart\b|\brequest\b|\bavoid\b|\bstop\b)|^[^.;?]{3,80}\s+if\s+[^.;?]{2,80}$/i;
const OUTCOME = /\b(if|then|indicat\w*|consider|request|perform|refer|admit|discharge|ct|mri|imaging|scan|urgent\w*)\b/i;
const FORMULA = /(?<![A-Za-z])([A-Za-z][A-Za-z +]{1,40})\s*=\s*[^=]{0,80}[-+–×÷/(]\s*\(?[A-Za-z0-9]/;
const CRITERIA_TITLE = /\b(indications?|criteria|risk factors?|red flags?|contra-?indications?)\b/i;
const EXAMPLE = /\b(eg|for example|example|worked)\b|\be\.g\./i;


export interface CandidateOptions {
  /** The polarity declarations that apply to a document (those in its package's manifest). */
  readonly polarity?: (path: string) => readonly PolarityDeclaration[];
}
export function findCandidates(docs: readonly CandidateDoc[], opts: CandidateOptions = {}): CandidateReport {
  const out: RuleCandidate[] = []; let truncated = false;
  const adviceSets = new Set<string>(); const adviceYesPeriod = new Set<string>();
  const polarityTotals: PolarityReport = { yesNo: 0, withLine: 0, normal: 0, abnormal: 0, unstated: 0, viaManifest: 0, undeclared: 0, orphans: 0 };
  const byId = new Map<string, number>();
  const rank: Record<Severity, number> = { information: 0, warning: 1, blocker: 2 };
  const add = (c: Omit<RuleCandidate, 'id' | 'population' | 'status'>) => {
    const id = idOf(c.file, c.paragraph, c.type, c.source);
    const at = byId.get(id);
    if (at !== undefined) { if (rank[c.severity] > rank[out[at]!.severity]) out[at] = { ...c, id, population: null, status: 'unapproved' }; return; } // the same text found again: keep the more serious reading
    if (out.length >= CAP) { truncated = true; return; }
    byId.set(id, out.length);
    out.push({ ...c, id, population: null, status: 'unapproved' });
  };

  for (const d of docs) {
    const file = d.path;
    const pol = readPolarity(d.elements, opts.polarity?.(file) ?? []);
    const fieldAt = new Map(pol.fields.map((f) => [f.at, f]));
    for (const f of pol.fields) {
      polarityTotals.yesNo++;
      if (f.line) { polarityTotals.withLine++; polarityTotals[f.line.polarity]++; } else if (f.manifest) polarityTotals.viaManifest++; else polarityTotals.undeclared++;
    }
    polarityTotals.orphans += pol.orphans.length;
    const texts: { text: string; para: number; kind: 'paragraph' | 'label' }[] = [];
    let run: { label: string; para: number }[] = [];
    const first = d.elements.find((e) => e.type === 'paragraph' || e.type === 'heading');
    const docTitle = first && (first.type === 'paragraph' || first.type === 'heading') ? clean(first.text) : '';
    const flushRun = (next?: { text: string; para: number }) => {
      // A run of Yes/No criteria is a criteria list when a sentence after it states an outcome, or when the document's title does ("Indications for ...").
      const outcome = next && OUTCOME.test(next.text) ? clean(next.text) : CRITERIA_TITLE.test(docTitle) ? docTitle : null;
      if (run.length >= 3 && outcome) {
        add({ type: 'criteria_list', severity: 'information', file, paragraph: run[0]!.para, source: cut(`${run.map((r) => r.label).join(' | ')} -> ${outcome}`), numbers: [], proposed: { criteria: run.map((r) => ({ label: r.label, answer: 'Yes or No' })), outcome, note: 'The owner defines how the criteria combine into the outcome.' }, issues: [] });
      }
      run = [];
    };
    const els = d.elements;
    for (let i = 0; i < els.length; i++) {
      const el = els[i]!;
      if (pol.lineElements.has(i)) continue; // a polarity line is not a rule, a score or a dose
      if (el.type === 'heading') { flushRun(); continue; }
      if (el.type === 'paragraph') {
        const ptxt = pol.stripped.get(i) ?? el.text;
        texts.push({ text: ptxt, para: el.prov.paragraph, kind: 'paragraph' });
        const nxt = els[i + 1];
        const isLabelOfNext = nxt !== undefined && (nxt.type === 'dropdown' || nxt.type === 'text_field') && clean(nxt.label) === clean(el.text);
        if (!isLabelOfNext) flushRun({ text: ptxt, para: el.prov.paragraph }); // a label paragraph belongs to the question after it and does not end the run
        // a titled list of short paragraphs: "Indications for ...", "Criteria for ...", "Risk factors"
        if (CRITERIA_TITLE.test(ptxt) && clean(ptxt).length <= 150 && !isLabelOfNext) {
          const items: string[] = [];
          for (let j = i + 1; j < els.length; j++) {
            const e2 = els[j]!;
            if (e2.type !== 'paragraph') break;
            const t2 = clean(e2.text);
            if (t2.length > 160 || t2.endsWith('?')) break;
            if (t2 !== '') items.push(t2);
          }
          if (items.length >= 3) add({ type: 'criteria_list', severity: 'information', file, paragraph: el.prov.paragraph, source: cut(`${clean(el.text)}: ${items.join(' | ')}`), numbers: numbersIn(items.join(' ')), proposed: { title: clean(el.text), criteria: items, note: 'The owner defines whether any or all criteria apply and what follows.' }, issues: [] });
        }
        continue;
      }
      if (el.type === 'dropdown' || el.type === 'laterality') {
        const label = pol.stripped.get(i) ?? el.label;
        texts.push({ text: label, para: el.prov.paragraph, kind: 'label' });
        if (el.type === 'dropdown' && isYesNo(el.options)) run.push({ label: clean(label), para: el.prov.paragraph });
        const key = JSON.stringify(el.options);
        const advice = el.options.filter((o) => adviceAfterYes(o) !== null);
        if (advice.length > 0) {
          adviceSets.add(key);
          if (advice.some((o) => /^yes\./i.test(o.trim()))) adviceYesPeriod.add(key);
          add({ type: 'advice_in_option', severity: 'warning', file, paragraph: el.prov.paragraph, source: cut(`${clean(label)}: ${advice.map(clean).join(' | ')}`), numbers: numbersIn(advice.join(' ')), proposed: { options: advice.map((o) => ({ label: o.match(/^yes/i)![0], guidance: adviceAfterYes(o)! })), note: 'Guidance should be a separate, owner-approved callout and never an option label (PTH-13).' }, issues: ['This option label carries advice. Advice must be separate from the answer; the owner decides what to do with the text after "Yes".'] });
        }
        // What Yes means (ZIP-10): from the polarity line beside the question, or the manifest. A normal Yes must not carry advice.
        const pf = fieldAt.get(i);
        if (pf) {
          const said = advice.map((o) => adviceAfterYes(o)!).join(' | ');
          const q = cut(clean(label), 120);
          const sourceText = pf.line && pf.line.polarity !== 'unstated' ? `in its polarity line ("${cut(pf.line.text, 120)}")` : `in the manifest${pf.manifest?.note ? ` (${pf.manifest.note})` : ''}`;
          if (pf.disagree) {
            add({ type: 'polarity_conflict', severity: 'blocker', file, paragraph: el.prov.paragraph, source: cut(`${clean(label)}: ${pf.line!.text} / manifest: Yes means ${pf.manifest!.yes}`), numbers: [], proposed: { question: clean(label), line: pf.line!.text, manifest: pf.manifest!.yes, note: 'The document and the manifest must say the same. Correct whichever is wrong, then upload again.' }, issues: [`The question "${q}" says in its polarity line that Yes means ${pf.line!.polarity}, but the manifest declares that Yes means ${pf.manifest!.yes}. They must agree. This blocks release until they do.`] });
          } else if (pf.effective === 'normal' && advice.length > 0) {
            add({ type: 'polarity_conflict', severity: 'blocker', file, paragraph: el.prov.paragraph, source: cut(`${clean(label)}: ${advice.map(clean).join(' | ')}`), numbers: numbersIn(`${label} ${advice.join(' ')}`), proposed: { question: clean(label), declared: 'Yes means normal', yesOptionSays: said, note: 'Advice belongs on the abnormal answer, not on the normal one. Correct the document, or correct the polarity line if that is what is wrong, then upload again.' }, issues: [`The question "${q}" is declared as meaning that Yes is NORMAL ${sourceText}, but its Yes option gives advice ("${cut(said, 120)}"). A normal answer should not carry advice; advice belongs on the abnormal answer. This blocks release until the document is corrected.`] });
          }
          if (pf.line && pf.line.polarity === 'unstated' && !pf.manifest) {
            add({ type: 'polarity_conflict', severity: 'warning', file, paragraph: el.prov.paragraph, source: cut(`${clean(label)}: ${pf.line.text}`), numbers: [], proposed: { question: clean(label), line: pf.line.text, note: 'Start the line with "Yes means normal:" or "Yes means abnormal:" so the form can show Normal or Abnormal.' }, issues: [`The polarity line for "${q}" says what Yes means but not whether it is normal or abnormal, so the form cannot show Normal or Abnormal. Start the line with "Yes means normal:" or "Yes means abnormal:".`] });
          }
        }
        const scored = el.options.filter((o) => SCORE_OPT.test(o));
        // Points written as a leading number ("4 Open spontaneously"), and a total written as "15/15", as in a coma scale.
        const leading = el.options.filter((o) => /^\s*\d{1,2}\s+\S/.test(o));
        const totals = el.options.filter((o) => /^\s*\d{1,3}\s*\/\s*\d{1,3}\s*$/.test(o));
        if (scored.length > 0 || (leading.length >= 3 && new Set(leading.map((o) => /^\s*(\d{1,2})/.exec(o)![1])).size === leading.length) || totals.length >= 3) {
          const pts = scored.length > 0 ? scored : leading.length >= 3 ? leading : totals;
          add({ type: 'scoring', severity: 'information', file, paragraph: el.prov.paragraph, source: cut(`${clean(label)}: ${pts.slice(0, 8).map(clean).join(' | ')}`), numbers: numbersIn(pts.join(' ')), proposed: { question: clean(label), points: el.options.map((o) => ({ option: clean(o), points: /^\s*(\d{1,3})/.exec(o)?.[1] ?? /(-?\d+)\s*$/.exec(clean(o))?.[1] ?? null })), kind: totals.length >= 3 ? 'total' : 'component', note: 'The owner defines the components, the total, the maximum and the thresholds.' }, issues: [] });
        }
        for (const o of el.options) texts.push({ text: o, para: el.prov.paragraph, kind: 'label' });
        continue;
      }
      if (el.type === 'text_field') { texts.push({ text: el.label, para: el.prov.paragraph, kind: 'label' }); continue; }
    }
    flushRun();
    for (const o of pol.orphans) {
      const el = els[o.at]!;
      add({ type: 'polarity_conflict', severity: 'warning', file, paragraph: el.type === 'paragraph' ? el.prov.paragraph : 0, source: cut(o.text), numbers: [], proposed: { line: o.text, note: 'Put the polarity line directly after the Yes/No question it describes.' }, issues: ['This polarity line is not beside any Yes/No question, so it describes nothing. Put it directly after the question it describes.'] });
    }

    for (const t of texts) {
      const text = clean(t.text); if (text.length < 4) continue;
      if (/^(yes|no)\b\s*[.:;,=\u2013\u2014-]/i.test(text) && !SCORE_TEXT.test(text) && !DOSE.test(text)) continue; // a finding or advice label: covered above
      if (SCORE_TEXT.test(text) && t.kind === 'paragraph') add({ type: 'scoring', severity: 'information', file, paragraph: t.para, source: cut(text), numbers: numbersIn(text), proposed: { statement: text, note: 'The owner defines the score, its total and its thresholds.' }, issues: [] });
      const nums = numbersIn(text);
      if (DOSE.test(text) && (ROUTE.test(text) || FREQ.test(text) || DURATION.test(text) || /\bdose\b/i.test(text) || /\/\s*kg/i.test(text))) {
        add({ type: 'dose_regimen', severity: 'information', file, paragraph: t.para, source: cut(text), numbers: nums.filter((n) => !n.comparator), proposed: { text, route: ROUTE.exec(text)?.[0] ?? null, frequency: FREQ.exec(text)?.[0] ?? null, duration: DURATION.exec(text)?.[0] ?? null, note: 'Drug, dose, route, frequency and duration are for the owner to structure; nothing here is a recommendation.' }, issues: [] });
      }
      if (nums.length > 0 && (t.kind === 'label' || /\?\s*$/.test(text)) && (/\?/.test(text) || t.kind === 'label') && nums.some((n) => n.comparator || /^(mm|cm|%|mmHg|bpm|ml|mg|kg|mmol)/i.test(n.unit))) {
        add({ type: 'threshold', severity: 'information', file, paragraph: t.para, source: cut(text), numbers: nums, proposed: { question: text, thresholds: nums, note: 'The owner confirms each number, its unit and which side counts as abnormal.' }, issues: [] });
      }
      const f = FORMULA.exec(ops(text));
      if (f && !/^(yes|no)\b/i.test(text)) add({ type: 'formula', severity: 'information', file, paragraph: t.para, source: cut(text), numbers: nums, proposed: { expression: text, note: 'The owner defines the quantities, units and the calculation; it is never run from this text.' }, issues: [] });
      else if (EXAMPLE.test(text) && /=/.test(ops(text)) && /\d/.test(text)) add({ type: 'formula', severity: 'information', file, paragraph: t.para, source: cut(text), numbers: nums, proposed: { workedExample: text, note: 'A worked example. The owner turns it into a tested calculation.' }, issues: [] });
      if (CONDITIONAL.test(text) && text.length <= 400 && !text.endsWith('?')) add({ type: 'conditional', severity: 'information', file, paragraph: t.para, source: cut(text), numbers: nums, proposed: { statement: text, note: 'The owner states the condition and the action as a rule.' }, issues: [] });
    }

    // Unit conflict: a dose stated per kilogram as a VOLUME, with a worked example that divides by a concentration in percent.
    // That division only works if the per-kilogram figure is a MASS (mg/kg), so the units contradict each other.
    const all = ops(d.elements.flatMap((e) => (e.type === 'paragraph' || e.type === 'heading' ? [e.text] : 'label' in e ? [e.label] : [])).join(' \n '));
    const perKgVolume = /(\d+(?:[.,]\d+)?)\s*ml\s*(?:\/|per\s+|×)\s*kg/i.exec(all);
    if (perKgVolume) {
      const examples = texts.filter((t) => { const x = ops(clean(t.text)); return /[÷/]\s*\d*(?:[.,]\d+)?\s*%/.test(x) && /=/.test(x) && /\d/.test(x); });
      if (examples.length > 0) {
        const n = examples.length;
        add({ type: 'formula', severity: 'blocker', file, paragraph: examples[0]!.para, source: cut(examples.map((e) => clean(e.text)).join(' || ')), numbers: numbersIn(examples.map((e) => ops(e.text)).join(' ')), proposed: { statedDose: `${perKgVolume[1]} ml/kg`, workedExamples: examples.map((e) => clean(e.text)), note: 'Correct the text so the dose and its worked example use the same units, then upload the ZIP again.' }, issues: [`The dose is stated per kilogram as a volume (${perKgVolume[1]} ml/kg), but ${n === 1 ? 'the worked example divides' : `${n} worked examples divide`} by the drug concentration in percent. That only works if the per-kilogram figure is a mass (mg/kg), so the units conflict. This blocks release until the text is corrected.`] });
      }
    }
  }

  const counts = Object.fromEntries(CANDIDATE_TYPES.map((t) => [t, 0])) as Record<CandidateType, number>;
  for (const c of out) counts[c.type]++;
  out.sort((a, b) => (a.severity === b.severity ? a.file.localeCompare(b.file) || a.paragraph - b.paragraph : a.severity === 'blocker' ? -1 : b.severity === 'blocker' ? 1 : a.severity === 'warning' ? -1 : 1));
  return { candidates: out, counts, blockers: out.filter((c) => c.severity === 'blocker').length, warnings: out.filter((c) => c.severity === 'warning').length, adviceOptionSets: { total: adviceSets.size, yesPeriod: adviceYesPeriod.size }, truncated, polarity: polarityTotals };
}

// ---- reviewing candidates (the clinical owner's step before any rule is built)

/** The kinds the clinical owner reviews. A blocker, and a Yes/No meaning problem, are fixed in the document instead. */
export const TRIAGE_TYPES: readonly CandidateType[] = ['scoring', 'criteria_list', 'threshold', 'dose_regimen', 'formula', 'advice_in_option', 'conditional'];
export const POPULATIONS = ['adult', 'child', 'pregnancy', 'mixed', 'not_applicable'] as const;
export type Population = (typeof POPULATIONS)[number];

export interface CandidateGroup {
  /** Stable for the same kind and the same text, so the owner decides it once however often it appears. */
  readonly id: string;
  readonly type: CandidateType;
  readonly source: string;
  readonly numbers: readonly NumberUnit[];
  readonly occurrences: readonly { file: string; paragraph: number }[];
  readonly proposed: Readonly<Record<string, unknown>>;
}
const groupText = (s: string) => s.toLowerCase().replace(/\s+/g, ' ').replace(/[^\p{L}\p{N}<>=\u2265\u2264%./ -]/gu, '').trim();

/** The candidates the owner reviews, identical ones together (the same Glasgow Coma Scale block in seven documents is one item). */
export function groupCandidates(c: CandidateReport | undefined): CandidateGroup[] {
  if (!c) return [];
  const map = new Map<string, { type: CandidateType; source: string; numbers: readonly NumberUnit[]; occurrences: { file: string; paragraph: number }[]; proposed: Readonly<Record<string, unknown>> }>();
  for (const x of c.candidates) {
    if (x.severity === 'blocker' || !TRIAGE_TYPES.includes(x.type)) continue;
    const id = createHash('sha256').update(`${x.type}|${groupText(x.source)}`).digest('hex').slice(0, 16);
    const g = map.get(id);
    if (g) g.occurrences.push({ file: x.file, paragraph: x.paragraph });
    else map.set(id, { type: x.type, source: x.source, numbers: x.numbers, occurrences: [{ file: x.file, paragraph: x.paragraph }], proposed: x.proposed });
  }
  return [...map.entries()].map(([id, g]) => ({ id, ...g })).sort((a, b) => TRIAGE_TYPES.indexOf(a.type) - TRIAGE_TYPES.indexOf(b.type));
}
