import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEST_TIER_LIMITS, findCandidates, parsePolarityLine, readPolarity, runIntake, splitPolarity, type CandidateDoc, type CanonicalElement } from '../src/index.js';
import { dd as wDd, docx as wDocx, p as wP, t as wT } from './docxmaker.js';
import { makeZip } from './zipmaker.js';

// All wording is invented for these tests.
const prov = (n: number) => ({ file: 'x', fileSha256: 'h', paragraph: n, run: 0 });
let n = 0;
const para = (text: string): CanonicalElement => ({ type: 'paragraph', text, style: '', prov: prov(n++) });
const dd = (label: string, options: string[]): CanonicalElement => ({ type: 'dropdown', label, options, defaultIndex: null, placeholderStripped: true, kind: 'form_field', prov: prov(n++) });
/** A Yes/No question as the parser produces it: the label paragraph, then the dropdown. */
const q = (label: string, options = ['Yes', 'No']): CanonicalElement[] => [para(label), dd(label, options)];
const doc = (path: string, ...els: (CanonicalElement | CanonicalElement[])[]): CandidateDoc => ({ path, elements: els.flat() });
const pol = (r: ReturnType<typeof findCandidates>) => r.candidates.filter((c) => c.type === 'polarity_conflict');

describe('reading a polarity line', () => {
  it('reads "Yes means normal: ..." and "Yes means abnormal: ..."', () => {
    expect(parsePolarityLine('Yes means normal: capillary refill under 2 seconds')).toMatchObject({ polarity: 'normal', meaning: 'capillary refill under 2 seconds' });
    expect(parsePolarityLine('YES MEANS ABNORMAL - a seizure within a week')).toMatchObject({ polarity: 'abnormal', meaning: 'a seizure within a week' });
    expect(parsePolarityLine('Yes means normal')).toMatchObject({ polarity: 'normal', meaning: '' });
  });
  it('reads a trailing (normal) or (abnormal)', () => {
    expect(parsePolarityLine('Yes means capillary refill under 2 seconds (normal)')).toMatchObject({ polarity: 'normal', meaning: 'capillary refill under 2 seconds' });
    expect(parsePolarityLine('Yes means a seizure [abnormal].')).toMatchObject({ polarity: 'abnormal', meaning: 'a seizure' });
  });
  it('reads plain words as "unstated", and reads nothing else', () => {
    expect(parsePolarityLine('Yes means capillary refill under 2 seconds')).toMatchObject({ polarity: 'unstated', meaning: 'capillary refill under 2 seconds' });
    for (const t of ['Oblique view', 'Yes', 'Yes.', 'No means normal', 'Does yes mean normal?', 'Yes means', 'Yes means  .', 'The answer Yes means nothing here']) expect(parsePolarityLine(t), t).toBeNull();
  });
  it('splits a question from a line written after it in the same paragraph', () => {
    expect(splitPolarity('CRT<2 secs  Yes means normal: refill under 2 seconds')).toMatchObject({ question: 'CRT<2 secs', line: { polarity: 'normal' } });
    expect(splitPolarity('Seizure? Yes means abnormal.')).toMatchObject({ question: 'Seizure?', line: { polarity: 'abnormal' } });
    expect(splitPolarity('Seizure?')).toEqual({ question: 'Seizure?', line: null });
  });
});

describe('finding the line beside its question', () => {
  it('finds it in the paragraph after, before, or in the same paragraph, and attaches each to one question only', () => {
    const els = [...q('A'), para('Yes means normal: a'), ...q('B'), para('Yes means abnormal: b'), ...q('C Yes means abnormal: c')].flat();
    const r = readPolarity(els);
    expect(r.fields.map((f) => [f.question, f.where, f.effective])).toEqual([['A', 'next', 'normal'], ['B', 'next', 'abnormal'], ['C', 'same', 'abnormal']]);
    const before = readPolarity([para('Yes means abnormal: d'), ...q('D')].flat());
    expect(before.fields[0]).toMatchObject({ where: 'previous', effective: 'abnormal' });
  });
  it('does not take a line that already belongs to the question above it', () => {
    const r = readPolarity([...q('A'), para('Yes means normal: a'), ...q('B')].flat());
    expect(r.fields.map((f) => [f.question, f.where])).toEqual([['A', 'next'], ['B', null]]);
  });
  it('does not mistake an ordinary paragraph for a line', () => {
    const r = readPolarity([...q('A'), para('Oblique view'), ...q('B')].flat());
    expect(r.fields.every((f) => f.line === null && f.effective === 'none')).toBe(true);
    expect(r.orphans).toEqual([]);
  });
  it('finds a line that sits beside no Yes/No question', () => {
    const r = readPolarity([para('Some heading'), para('Yes means normal: nothing'), ...q('A', ['Mild', 'Severe'])].flat());
    expect(r.orphans.map((o) => o.text)).toEqual(['Yes means normal: nothing']);
  });
});

describe('what the importer does with it', () => {
  it('blocks a Yes that is normal but gives advice, naming the line it read', () => {
    const r = findCandidates([doc('Trauma/Survey.docx', q('CRT<2 secs', ['Yes. Needs IV fluids', 'No']), para('Yes means normal: capillary refill under 2 seconds'))]);
    expect(r.blockers).toBe(1);
    const b = pol(r)[0]!;
    expect(b).toMatchObject({ severity: 'blocker' });
    expect(b.issues[0]).toMatch(/declared as meaning that Yes is NORMAL in its polarity line \("Yes means normal: capillary refill under 2 seconds"\)/);
    expect(b.issues[0]).toMatch(/Needs IV fluids/);
  });
  it('is quiet when Yes is abnormal and gives advice (the usual case)', () => {
    const r = findCandidates([doc('a.docx', q('Seizure', ['Yes. Needs a scan', 'No']), para('Yes means abnormal: a seizure'))]);
    expect(r.blockers).toBe(0);
    expect(pol(r)).toEqual([]);
  });
  it('is quiet when Yes is normal and carries no advice', () => {
    expect(findCandidates([doc('a.docx', q('CRT<2 secs'), para('Yes means normal: refill under 2 seconds'))]).blockers).toBe(0);
  });
  it('warns when a line says what Yes means but not normal or abnormal', () => {
    const r = findCandidates([doc('a.docx', q('CRT<2 secs'), para('Yes means capillary refill under 2 seconds'))]);
    const w = pol(r);
    expect(w).toHaveLength(1);
    expect(w[0]).toMatchObject({ severity: 'warning' });
    expect(w[0]!.issues[0]).toMatch(/not whether it is normal or abnormal/);
    expect(r.blockers).toBe(0);
  });
  it('warns about a line beside no question', () => {
    const r = findCandidates([doc('a.docx', para('Heading'), para('Yes means normal: nothing'))]);
    expect(pol(r)[0]).toMatchObject({ severity: 'warning' });
    expect(pol(r)[0]!.issues[0]).toMatch(/not beside any Yes\/No question/);
  });
  it('keeps polarity lines out of the other detectors', () => {
    const r = findCandidates([doc('a.docx', q('Gap', ['Yes', 'No']), para('Yes means abnormal: a gap of more than 2 mm if seen, give 500 mg IV daily'))]);
    expect(r.candidates.filter((c) => c.type !== 'polarity_conflict')).toEqual([]);
  });
  it('does not let a clause in the same paragraph confuse the question text', () => {
    const r = findCandidates([doc('a.docx', q('CRT<2 secs Yes means normal: refill under 2 seconds', ['Yes. Needs IV fluids', 'No']))]);
    expect(r.blockers).toBe(1);
    expect(pol(r)[0]!.issues[0]).toMatch(/The question "CRT<2 secs"/);
  });
  it('lets the line and the manifest agree, and blocks when they disagree', () => {
    const agree = findCandidates([doc('a.docx', q('Seizure', ['Yes. Needs a scan', 'No']), para('Yes means abnormal: a seizure'))], { polarity: () => [{ question: 'Seizure', yes: 'abnormal' }] });
    expect(agree.blockers).toBe(0);
    const clash = findCandidates([doc('a.docx', q('Seizure'), para('Yes means abnormal: a seizure'))], { polarity: () => [{ question: 'Seizure', yes: 'normal' }] });
    expect(clash.blockers).toBe(1);
    expect(pol(clash)[0]!.issues[0]).toMatch(/says in its polarity line that Yes means abnormal, but the manifest declares that Yes means normal/);
  });
  it('still sees a run of Yes/No criteria as one list when each question has a polarity line', () => {
    const r = findCandidates([doc('a.docx', para('Head injury'), q('Vomited twice'), para('Yes means abnormal: vomited twice'), q('Seizure'), para('Yes means abnormal: a seizure'), q('Drowsy'), para('Yes means abnormal: drowsy'), para('If any answer is Yes, request a scan.'))]);
    expect(r.candidates.filter((c) => c.type === 'criteria_list')).toHaveLength(1);
    expect((r.candidates.find((c) => c.type === 'criteria_list')!.proposed['criteria'] as unknown[]).length).toBe(3);
  });
  it('counts the Yes/No questions and what has been declared', () => {
    const r = findCandidates([doc('a.docx', q('A'), para('Yes means normal: a'), q('B'), para('Yes means abnormal: b'), q('C'), para('Yes means c'), q('D'), q('E'), para('Yes means normal: e'))], { polarity: () => [{ question: 'D', yes: 'abnormal' }] });
    expect(r.polarity).toMatchObject({ yesNo: 5, withLine: 4, normal: 2, abnormal: 1, unstated: 1, viaManifest: 1, undeclared: 0, orphans: 0 });
    const none = findCandidates([doc('a.docx', q('A'), q('B'))]).polarity;
    expect(none).toMatchObject({ yesNo: 2, withLine: 0, undeclared: 2 });
  });
});

describe('through the whole pipeline, with a polarity line in the Word document', () => {
  const survey = (line: string) => wDocx(wP(wT('CRT<2 secs ') + wDd(['Select:', 'Yes. Needs IV fluids', 'No'])) + wP(wT(line)) + wP(wT('Pulse ') + wDd(['Select:', 'Yes', 'No'])));
  const analysisOf = (zip: Buffer) => { const dir = mkdtempSync(join(tmpdir(), 'pol-test-')); try { return runIntake(zip, TEST_TIER_LIMITS, dir).analysis!; } finally { rmSync(dir, { recursive: true, force: true }); } };
  it('blocks the import when the line says Yes is normal and the Yes option gives advice', () => {
    const a = analysisOf(makeZip([{ name: 'Trauma/Primary survey.docx', data: survey('Yes means normal: capillary refill under 2 seconds') }]));
    expect(a.candidates.blockers).toBe(1);
    expect(a.candidates.polarity).toMatchObject({ yesNo: 2, withLine: 1, normal: 1, undeclared: 1 });
  });
  it('has no blocker for the same document with Yes declared abnormal', () => {
    expect(analysisOf(makeZip([{ name: 'Trauma/Primary survey.docx', data: survey('Yes means abnormal: slow capillary refill') }])).candidates.blockers).toBe(0);
  });
});
