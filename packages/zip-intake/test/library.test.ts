import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEST_TIER_LIMITS, analyseLibrary, analyseUpload, runIntake, type CanonicalElement, type LibraryDoc } from '../src/index.js';
import { makeZip } from './zipmaker.js';
import { dd, docx, p, t, tf } from './docxmaker.js';

const prov = { file: 'x', fileSha256: 'h', paragraph: 0, run: 0 };
const text = (labels: string[]): CanonicalElement[] => labels.map((label) => ({ type: 'text_field', label, defaultText: '', prov }));
const drop = (label: string, options: string[]): CanonicalElement => ({ type: 'dropdown', label, options, defaultIndex: null, placeholderStripped: true, kind: 'form_field', prov });
const img = (): CanonicalElement => ({ type: 'image', hash: 'abc', size: 1, width: 1, height: 1, format: 'png', external: false, prov });
const para = (s: string): CanonicalElement => ({ type: 'paragraph', text: s, style: '', prov });
const ld = (path: string, elements: CanonicalElement[]): LibraryDoc => ({ path, group: path.split('/')[0]!, elements });

const BASE = ['Pulse', 'BP', 'BMG', 'RR', 'SPo2', 'Temp'];

describe('reuse, separate libraries and duplicates', () => {
  it('reports the same section used unchanged in several places as reuse, ignoring case and " copy"', () => {
    const r = analyseLibrary([ld('Trauma/POCUS-eFAST.docx', text(['a', 'b'])), ld('POCUS in ED/pocus-efast copy.docx', text(['a', 'b'])), ld('Trauma/Other.docx', text(['z']))]);
    expect(r.reuse).toHaveLength(1);
    expect(r.reuse[0]).toMatchObject({ classification: 'reuse', kind: 'form' });
    expect(r.reuse[0]!.versions[0]!.packages).toEqual(['POCUS in ED', 'Trauma']);
    expect(r.conflicts).toEqual([]);
  });
  it('classes an annotation drawing and a form of the same name as separate libraries, not a conflict', () => {
    const r = analyseLibrary([ld('Annotation/Nose.docx', [img(), img()]), ld('Trauma/Nose.docx', text(['Deformity']))]);
    expect(r.conflicts).toEqual([]);
    expect(r.separateLibraries).toEqual([{ name: 'Nose', kinds: [{ kind: 'annotation', files: ['Annotation/Nose.docx'] }, { kind: 'form', files: ['Trauma/Nose.docx'] }] }]);
  });
  it('reports different names with identical content as duplicates, and not the same name', () => {
    const r = analyseLibrary([ld('Annotation/Elbow lateral Rt.docx', [img()]), ld('Annotation/Elbow medial Lt.docx', [img()]), ld('A/Same.docx', text(['q'])), ld('B/Same.docx', text(['q']))]);
    expect(r.duplicates).toHaveLength(1);
    expect(r.duplicates[0]).toMatchObject({ names: ['elbow lateral rt', 'elbow medial lt'], kind: 'annotation' });
    expect(r.reuse.map((x) => x.name)).toEqual(['Same']);
  });
  it('identifies content by its hash: provenance and file position do not matter', () => {
    const a: CanonicalElement = { ...text(['q'])[0]!, prov: { ...prov, paragraph: 7, run: 3 } } as CanonicalElement;
    expect(analyseLibrary([ld('A/S.docx', [a]), ld('B/S.docx', text(['q']))]).reuse).toHaveLength(1);
  });
});

describe('conflicts and the base-plus-extension proposal (the Monitor example)', () => {
  const monitor = analyseLibrary([
    ld('Pneumonia/Monitor.docx', text(BASE)), ld('Trauma/Monitor.docx', text(BASE)), ld('Generic/Monitor.docx', text(BASE)), ld('Headache with high risk features- Glaucoma/Monitor.docx', text(BASE)),
    ld('Headache with high risk features-CO poisoning/Monitor.docx', text([...BASE, 'COHB'])),
    ld('Headache with high risk features-meningitis/Monitor.docx', text(['Pulse on both sides : Rt', 'Lt', 'BP in both arms Rt', 'Lt', 'BMG', 'RR', 'SPo2', 'Temp'])),
  ]);
  const c = monitor.conflicts[0]!;
  it('reports one conflict with three versions, the widest used first', () => {
    expect(monitor.conflicts).toHaveLength(1);
    expect(c).toMatchObject({ name: 'Monitor', kind: 'form', classification: 'conflict' });
    expect(c.versions.map((v) => [v.fields, v.packages.length])).toEqual([[6, 4], [7, 1], [8, 1]]);
  });
  it('proposes the version used in four places as the base, and says why', () => {
    expect(c.variants!.baseUsedIn).toEqual(['Generic', 'Headache with high risk features- Glaucoma', 'Pneumonia', 'Trauma']);
    expect(c.variants!.basis).toMatch(/most widely used/);
  });
  it('proposes COHB as a pure extension that adds one field', () => {
    const e = c.variants!.extensions.find((x) => x.suggestedName === 'COHB')!;
    expect(e).toMatchObject({ containsBase: true, similarity: 0.857 }); // six of the seven fields are shared
    expect(e.adds.map((f) => f.label)).toEqual(['COHB']);
    expect(e.removes).toEqual([]);
    expect(e.description).toBe('adds COHB');
  });
  it('proposes the bilateral version as a variant that replaces fields, not a pure extension', () => {
    const e = c.variants!.extensions.find((x) => x.suggestedName.startsWith('variant'))!;
    expect(e.containsBase).toBe(false);
    expect(e.removes.map((f) => f.label)).toEqual(['Pulse', 'BP']);
    expect(e.adds.map((f) => f.label)).toEqual(['Pulse on both sides : Rt', 'Lt', 'BP in both arms Rt', 'Lt']);
    expect(e.description).toMatch(/adds Pulse on both sides : Rt, Lt, BP in both arms Rt, Lt; removes Pulse, BP/);
    expect(e.similarity).toBeLessThan(1);
  });
  it('prefers a version contained in all the others as the base, even when used less', () => {
    const r = analyseLibrary([ld('A/S.docx', text(['x', 'y'])), ld('B/S.docx', text(['x', 'y', 'z'])), ld('C/S.docx', text(['x', 'y', 'z'])), ld('D/S.docx', text(['x', 'y', 'z']))]);
    const v = r.conflicts[0]!.variants!;
    expect(v.basis).toMatch(/every other version contains all of its fields/);
    expect(v.baseUsedIn).toEqual(['A']);
    expect(v.extensions[0]).toMatchObject({ containsBase: true, suggestedName: 'z' });
  });
  it('sees a changed option list as a change, not an addition', () => {
    const r = analyseLibrary([ld('A/S.docx', [drop('Fracture', ['Yes', 'No'])]), ld('B/S.docx', [drop('Fracture', ['Yes', 'No', 'Unsure'])])]);
    const e = r.conflicts[0]!.variants!.extensions[0]!;
    expect(e.changed).toEqual([{ label: 'Fracture', from: ['Yes', 'No'], to: ['Yes', 'No', 'Unsure'] }]);
    expect(e.containsBase).toBe(false);
    expect(e.description).toBe('changes the options of Fracture');
  });
  it('breaks a tie between equally used versions by file name, so the report is predictable', () => {
    const r = analyseLibrary([ld('B/S.docx', [drop('Fracture', ['Yes', 'No', 'Unsure'])]), ld('A/S.docx', [drop('Fracture', ['Yes', 'No'])])]);
    expect(r.conflicts[0]!.variants!.baseUsedIn).toEqual(['A']);
  });
  it('keeps repeated labels apart', () => {
    const r = analyseLibrary([ld('A/S.docx', text(['Dose', 'Dose'])), ld('B/S.docx', text(['Dose']))]);
    const v = r.conflicts[0]!.variants!;
    expect(v.extensions[0]!.removes.length + v.extensions[0]!.adds.length).toBe(1);
  });
  it('shows text a version adds, such as guidance after a field, but not text that is only the fields\' own labels', () => {
    const r = analyseLibrary([
      ld('A/Monitor.docx', [...text(['Pulse', 'BMG']), para('Pulse'), para('BMG')]),
      ld('B/Monitor.docx', [...text(['Pulse', 'BMG']), para('Pulse'), para('BMG Correct hypoglycaemia.')]),
    ]);
    const e = r.conflicts[0]!.variants!.extensions[0]!;
    expect(e.textAdds).toEqual(['BMG Correct hypoglycaemia.']);
    expect(e.description).toBe('adds the text "BMG Correct hypoglycaemia."');
    expect(e.containsBase).toBe(true);
    // a paragraph made only of label words is not reported as extra text
    const labels = analyseLibrary([ld('A/S.docx', [...text(['Pulse on both sides : Rt', 'Lt']), para('Pulse on both sides : Rt Lt')]), ld('B/S.docx', text(['Pulse on both sides : Rt', 'Lt']))]);
    expect(labels.conflicts[0]!.variants!.extensions[0]!.textAdds).toEqual([]);
  });
  it('says so plainly when only formatting differs', () => {
    const r = analyseLibrary([ld('A/S.docx', [...text(['x']), para('one'), para('two')]), ld('B/S.docx', [...text(['x']), para('two'), para('one')])]);
    expect(r.conflicts[0]!.variants!.extensions[0]!.description).toBe('the fields are the same; only formatting or the order of the text differs');
  });
  it('counts labels that carry guidance text (to be separated)', () => {
    const long = 'BMG (if below 4 mmol give glucose and recheck in fifteen minutes and tell the senior doctor immediately)';
    const r = analyseLibrary([ld('A/S.docx', text([long])), ld('B/S.docx', text(['BMG']))]);
    expect(r.conflicts[0]!.versions.map((v) => v.longLabels).sort()).toEqual([0, 1]);
  });
  it('gives text-only and drawing-only conflicts no field comparison, with a plain note', () => {
    const t1 = analyseLibrary([ld('A/References.docx', [para('one')]), ld('B/References.docx', [para('two')])]).conflicts[0]!;
    expect(t1.kind).toBe('text');
    expect(t1.variants).toBeUndefined();
    expect(t1.note).toMatch(/compares the text/);
    const a1 = analyseLibrary([ld('A/Pic.docx', [img()]), ld('B/Pic.docx', [img(), img()])]).conflicts[0]!;
    expect(a1.note).toMatch(/compares the pictures/);
  });
});

describe('determinism', () => {
  it('gives the same answer whatever the input order', () => {
    const docs = [ld('Pneumonia/Monitor.docx', text(BASE)), ld('Trauma/Monitor.docx', text(BASE)), ld('CO/Monitor.docx', text([...BASE, 'COHB'])), ld('X/Nose.docx', [img()]), ld('Y/Nose.docx', text(['a'])), ld('A/One.docx', [img()]), ld('B/Two.docx', [img()])];
    expect(JSON.stringify(analyseLibrary([...docs].reverse()))).toBe(JSON.stringify(analyseLibrary(docs)));
  });
});

describe('inside the analysis and the pipeline', () => {
  it('leaves set-aside material out of the library', () => {
    const r = analyseUpload([{ path: 'Presentations/Presentations copy.docx', elements: text(['a']) }, { path: 'A/Presentations copy.docx', elements: text(['a']) }]);
    expect(r.library.reuse).toEqual([]);
  });
  it('is part of the report for an upload, with no document text in it', () => {
    const form = (label: string, extra = '') => docx(p(t(`${label} `) + dd(['Select:', 'Yes', 'No'])) + (extra ? p(t(extra) + tf()) : ''));
    const files: Record<string, Buffer> = { 'Pneumonia/Monitor.docx': form('Pulse'), 'Trauma/Monitor.docx': form('Pulse'), 'CO/Monitor.docx': form('Pulse', 'COHB value'), 'Pneumonia/PNEUMONIA.docx': docx(p(t('hub'))) };
    const r = runIntake(makeZip(Object.entries(files).map(([name, data]) => ({ name, data }))), TEST_TIER_LIMITS, mkdtempSync(join(tmpdir(), 'lib-')));
    expect(r.accepted).toBe(true);
    const lib = r.analysis!.library;
    expect(lib.conflicts).toHaveLength(1);
    expect(lib.conflicts[0]!.variants!.extensions[0]!.suggestedName).toBe('COHB value');
    expect(lib.conflicts[0]!.variants!.baseUsedIn).toEqual(['Pneumonia', 'Trauma']);
    expect(JSON.stringify(lib)).not.toContain('"hub"');
  });
});
