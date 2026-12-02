import { describe, expect, it } from 'vitest';
import { CANDIDATE_TYPES, analyseUpload, findCandidates, type CanonicalElement, type CandidateDoc, type CandidateType } from '../src/index.js';

// All wording here is invented for these tests: the real pathway text has unknown licence terms and stays out of the repository.
const prov = (n: number) => ({ file: 'x', fileSha256: 'h', paragraph: n, run: 0 });
let n = 0;
const para = (text: string): CanonicalElement => ({ type: 'paragraph', text, style: '', prov: prov(n++) });
const head = (text: string): CanonicalElement => ({ type: 'heading', level: 1, text, style: 'Heading1', prov: prov(n++) });
const dd = (label: string, options: string[]): CanonicalElement => ({ type: 'dropdown', label, options, defaultIndex: null, placeholderStripped: true, kind: 'form_field', prov: prov(n++) });
const tf = (label: string): CanonicalElement => ({ type: 'text_field', label, defaultText: '', prov: prov(n++) });
const doc = (path: string, ...els: CanonicalElement[]): CandidateDoc => ({ path, elements: els });
const of = (r: ReturnType<typeof findCandidates>, t: CandidateType) => r.candidates.filter((c) => c.type === t);
const YN = ['Yes', 'No'];

describe('advice carried inside an option label (a warning)', () => {
  it('finds a "Yes." label followed by text, and also other separators', () => {
    const r = findCandidates([doc('a.docx', dd('Fracture seen?', ['Yes. Needs a scan', 'No']), dd('Low potassium?', ['Yes-Consider replacing it', 'No']), dd('Open wound?', ['YES: Wash it first', 'No']))]);
    const a = of(r, 'advice_in_option');
    expect(a).toHaveLength(3);
    for (const c of a) { expect(c.severity).toBe('warning'); expect(c.issues[0]).toMatch(/carries advice/); }
    expect(r.warnings).toBe(3);
  });
  it('leaves a plain Yes, a bare "Yes.", and a finding written with "=" alone', () => {
    const r = findCandidates([doc('a.docx', dd('A?', YN), dd('B?', ['Yes.', 'No']), dd('C?', ['Yes = the ligament is torn', 'No']))]);
    expect(of(r, 'advice_in_option')).toEqual([]);
  });
  it('counts distinct option sets, and how many use "Yes." exactly', () => {
    const same = ['Yes. Needs a scan', 'No'];
    const r = findCandidates([doc('a.docx', dd('One?', same), dd('Two?', same), dd('Three?', ['Yes- do it', 'No']))]);
    expect(of(r, 'advice_in_option')).toHaveLength(3); // each place is a candidate
    expect(r.adviceOptionSets).toEqual({ total: 2, yesPeriod: 1 }); // two distinct sets, one of them with "Yes."
  });
  it('proposes splitting the guidance from the answer, as a starting point only', () => {
    const c = of(findCandidates([doc('a.docx', dd('Q?', ['Yes. Needs a scan', 'No']))]), 'advice_in_option')[0]!;
    expect(c.proposed).toMatchObject({ options: [{ label: 'Yes', guidance: 'Needs a scan' }] });
    expect(c.status).toBe('unapproved');
    expect(c.population).toBeNull();
  });
});

describe('scoring structures', () => {
  it('finds options that carry points, in words or as a leading number', () => {
    const r = findCandidates([doc('a.docx',
      dd('Confused?', ['Yes. Score 1', 'No. Score 0']),
      dd('Eyes', ['4 Open spontaneously', '3 To voice', '2 To pain', '1 None']),
      dd('Total', ['15/15', '14/15', '13/15', '12/15']))]);
    const s = of(r, 'scoring');
    expect(s).toHaveLength(3);
    expect(s[0]!.severity).toBe('information');
    expect((s.find((c) => c.proposed['kind'] === 'total'))!.proposed['kind']).toBe('total');
  });
  it('finds total and threshold statements in prose, and ignores plain Yes and No', () => {
    const r = findCandidates([doc('a.docx', para('Total score of 3 or more suggests a higher risk'), para('Complete the form'), dd('Fever?', YN))]);
    expect(of(r, 'scoring')).toHaveLength(1);
  });
});

describe('criteria lists with an outcome', () => {
  it('finds a titled list of short paragraphs', () => {
    const r = findCandidates([doc('a.docx', para('Indications for scanning'), para('Age over sixty'), para('Recent seizure'), para('Focal signs'), para('Papilloedema'))]);
    const c = of(r, 'criteria_list');
    expect(c).toHaveLength(1);
    expect(c[0]!.proposed['criteria']).toEqual(['Age over sixty', 'Recent seizure', 'Focal signs', 'Papilloedema']);
  });
  it('finds a run of Yes/No questions, each with its label paragraph, followed by an outcome sentence', () => {
    const q = (t: string) => [para(t), dd(t, YN)];
    const r = findCandidates([doc('a.docx', para('Head injury'), ...q('Vomited twice'), ...q('Seizure'), ...q('Drowsy'), para('If any answer is Yes, request a scan.'))]);
    const c = of(r, 'criteria_list');
    expect(c).toHaveLength(1);
    expect(c[0]!.proposed['outcome']).toBe('If any answer is Yes, request a scan.');
    expect((c[0]!.proposed['criteria'] as unknown[]).length).toBe(3);
  });
  it('lets the document title carry the outcome when no sentence does', () => {
    const q = (t: string) => [para(t), dd(t, YN)];
    const r = findCandidates([doc('a.docx', para('Indications for oxygen therapy'), ...q('Unconscious'), ...q('Pregnant'), ...q('Chest pain'))]);
    expect(of(r, 'criteria_list')).toHaveLength(1);
    expect(of(r, 'criteria_list')[0]!.proposed['outcome']).toBe('Indications for oxygen therapy');
  });
  it('does not call two questions, an untitled run with no outcome, or a heading-split run a list', () => {
    const q = (t: string) => [para(t), dd(t, YN)];
    expect(of(findCandidates([doc('a.docx', para('Head injury'), ...q('A'), ...q('B'), para('If any answer is Yes, request a scan.'))]), 'criteria_list')).toEqual([]);
    expect(of(findCandidates([doc('a.docx', para('Notes'), ...q('A'), ...q('B'), ...q('C'))]), 'criteria_list')).toEqual([]);
    expect(of(findCandidates([doc('a.docx', ...q('A'), ...q('B'), head('Next part'), ...q('C'), para('Then consider a scan.'))]), 'criteria_list')).toEqual([]);
  });
});

describe('thresholds, doses, formulas and conditions', () => {
  it('finds numbers with units, and comparators, in a question', () => {
    const r = findCandidates([doc('a.docx', dd('Is the gap more than 2 mm?', YN), tf('Heart rate above 100 bpm?'), dd('Age>60', YN), dd('How many days?', YN))]);
    const t = of(r, 'threshold');
    expect(t).toHaveLength(3);
    expect(t[0]!.numbers.length).toBeGreaterThan(0);
  });
  it('finds a dose with its route, frequency and duration, and a per-kilogram dose', () => {
    const r = findCandidates([doc('a.docx', para('Drug X 500 mg IV twice daily for 7 days'), para('Dose 5 mg/kg'), para('Add 500 mg of salt'), para('Take 2 tablets'))]);
    const d = of(r, 'dose_regimen');
    expect(d).toHaveLength(2);
    expect(d[0]!.proposed).toMatchObject({ route: expect.stringMatching(/IV/i), duration: expect.stringMatching(/7 days/) });
    expect(d[0]!.numbers.map((x) => x.unit)).toContain('mg');
  });
  it('finds a formula and a worked example, and not a "Yes = finding" label', () => {
    const r = findCandidates([doc('a.docx', para('Gap = (A + B) - (C + D)'), para('e.g. 70 x 3 = 210'), dd('Q?', ['Yes = the ligament is torn', 'No']))]);
    expect(of(r, 'formula')).toHaveLength(2);
  });
  it('finds a conditional instruction, and not a question', () => {
    const r = findCandidates([doc('a.docx', para('Give fluids if systolic pressure is below 90'), para('If severe, refer urgently'), para('If YES, are any of these present?'))]);
    expect(of(r, 'conditional')).toHaveLength(2);
  });
});

describe('the unit conflict (a blocker)', () => {
  const stated = para('Dose: 3 ml/kg');
  it('flags a dose per kilogram as a volume whose worked example divides by a concentration in percent, once for the document', () => {
    const r = findCandidates([doc('Wound/Calc.docx', stated, para('Eg: 3 ml ✖️kg➗% (70 kg adult = 3✖️70➗1% = 210➗10 = 21 ml)'), para('(70 kg adult = 3✖️70➗2% = 210/20 = 10.5 ml)'))]);
    expect(r.blockers).toBe(1);
    const b = r.candidates[0]!;
    expect(b).toMatchObject({ type: 'formula', severity: 'blocker', file: 'Wound/Calc.docx' });
    expect(b.issues[0]).toMatch(/3 ml\/kg/);
    expect(b.issues[0]).toMatch(/2 worked examples divide/);
    expect(b.issues[0]).toMatch(/mass \(mg\/kg\)/);
  });
  it('puts blockers first', () => {
    const r = findCandidates([doc('a.docx', dd('Q?', ['Yes. Needs a scan', 'No'])), doc('b.docx', stated, para('e.g. 3×70÷1% = 210÷10 = 21 ml'))]);
    expect(r.candidates[0]!.severity).toBe('blocker');
  });
  it('does not flag consistent units, or an example that does not use a concentration', () => {
    expect(findCandidates([doc('a.docx', para('Dose: 3 mg/kg'), para('e.g. 3×70÷1% = 210÷10 = 21 ml'))]).blockers).toBe(0);
    expect(findCandidates([doc('a.docx', stated, para('e.g. 3 ml × 70 kg = 210 ml'))]).blockers).toBe(0);
    expect(findCandidates([doc('a.docx', stated)]).blockers).toBe(0);
  });
});

describe('what a candidate is, and is not', () => {
  it('is always unapproved, carries an empty population tag, and holds only data', () => {
    const r = findCandidates([doc('a.docx', dd('Q?', ['Yes. Needs a scan', 'No']), para('Drug X 500 mg IV daily'), para('If severe, refer'))]);
    expect(r.candidates.length).toBeGreaterThan(2);
    for (const c of r.candidates) {
      expect(c.status).toBe('unapproved'); expect(c.population).toBeNull(); expect(c.id).toMatch(/^[0-9a-f]{16}$/);
      expect(JSON.stringify(c)).not.toMatch(/function|=>|eval\(/);
    }
  });
  it('gives the same answer and the same ids every time', () => {
    const docs = [doc('a.docx', dd('Q?', ['Yes. Needs a scan', 'No']), para('Drug X 500 mg IV daily')), doc('b.docx', para('Indications for X'), para('One'), para('Two'), para('Three'))];
    expect(JSON.stringify(findCandidates(docs))).toBe(JSON.stringify(findCandidates(docs)));
  });
  it('stops at a cap and says so', () => {
    const many = Array.from({ length: 2100 }, (_, i) => doc(`f${i}.docx`, dd('Q?', ['Yes. Needs a scan', 'No'])));
    const r = findCandidates(many);
    expect(r.candidates).toHaveLength(2000);
    expect(r.truncated).toBe(true);
  });
  it('reports a count for every type, including those with none', () => {
    const r = findCandidates([doc('a.docx', para('Nothing here'))]);
    expect(Object.keys(r.counts).sort()).toEqual([...CANDIDATE_TYPES].sort());
    expect(Object.values(r.counts).every((x) => x === 0)).toBe(true);
  });
  it('is part of the analysis of an upload', () => {
    const a = analyseUpload([{ path: 'P/A.docx', elements: [dd('Q?', ['Yes. Needs a scan', 'No'])] }]);
    expect(a.candidates.counts.advice_in_option).toBe(1);
  });
});
