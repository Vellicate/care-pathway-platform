import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { TEST_TIER_LIMITS, analyseUpload, detectHub, fileKey, looseKey, packageNameCandidates, readManifest, runIntake, type AnalysedDocument, type CanonicalElement, type Manifest } from '../src/index.js';
import { makeZip } from './zipmaker.js';
import { docx, link, p, t } from './docxmaker.js';

type L = { kind: 'rel' | 'abs' | 'web' | 'anchor'; target: string; text?: string; anchorExists?: boolean };
const prov = { file: 'x', fileSha256: 'h', paragraph: 0, run: 0 };
const els = (links: L[]): CanonicalElement[] => links.map((l): CanonicalElement => l.kind === 'web'
  ? { type: 'reference', text: l.text ?? 'ref', target: l.target, prov }
  : { type: 'link', text: l.text ?? 'link', target: l.target, targetDecoded: decodeURIComponent(l.target), class: l.kind === 'rel' ? 'relative' : l.kind === 'abs' ? 'absolute' : 'anchor', ...(l.kind === 'anchor' ? { anchorExists: l.anchorExists ?? true } : {}), prov });
const doc = (path: string, links: L[] = []): AnalysedDocument => ({ path, elements: els(links) });
const many = (n: number, f: (i: number) => L): L[] => Array.from({ length: n }, (_, i) => f(i));
const rel = (i: number): L => ({ kind: 'rel', target: `Sub document ${i}.docx` });

describe('name keys', () => {
  it('ignore case, spacing, apostrophe styles, ampersands and a trailing " copy"', () => {
    expect(fileKey('CAROTID ARTERY DISSECTION copy.docx')).toBe('carotid artery dissection');
    expect(fileKey('Folder/Bohler\u2019s   angle.docx')).toBe(fileKey("bohler's angle"));
    expect(fileKey('A & B.docx')).toBe(fileKey('a and b.docx'));
    expect(fileKey('Name copy 2.docx')).toBe('name');
    expect(fileKey('Hand_and_palm.docx')).toBe('hand and palm');
    expect(looseKey('Right-heart: failure!.docx')).toBe('rightheartfailure');
  });
  it('offers the folder name and the part after the last hyphen as the package name', () => {
    expect(packageNameCandidates('Headache with high risk features- Glaucoma')).toEqual(['Headache with high risk features- Glaucoma', 'Glaucoma']);
    expect(packageNameCandidates('Trauma')).toEqual(['Trauma']);
  });
});

describe('hub detection reproduces the design dry run (DP-04 section 2)', () => {
  const upload: AnalysedDocument[] = [
    doc('Trauma/TRAUMA.docx', many(12, rel)), doc('Trauma/Trauma-Primary survey.docx', many(1, rel)), doc('Trauma/Head.docx'),
    doc('Pneumonia/PNEUMONIA.docx', many(11, rel)), doc('Pneumonia/Generic history.docx', many(8, rel)), doc('Pneumonia/Monitor.docx'),
    doc('Headache with high risk features- Glaucoma/GLAUCOMA.docx', many(9, rel)), doc('Headache with high risk features- Glaucoma/Examination.docx'),
    doc('Headache with high risk features-carotid artery dissection/CAROTID ARTERY DISSECTION copy.docx', many(1, rel)),
    doc('Headache/MENINGITIS.docx', many(15, rel)), doc('Headache/References.docx', many(7, (i) => ({ kind: 'web', target: `https://example.org/${i}` }))),
    doc('Headache with high risk features-meningitis/HEADACHE copy.docx', many(15, rel)), doc('Headache with high risk features-meningitis/Headache with high-risk features.docx', many(7, rel)),
    doc('Headache with high risk features-CO poisoning/CARBON MONOXIDE POISONING.docx', many(17, rel)), doc('Headache with high risk features-CO poisoning/References.docx', many(9, (i) => ({ kind: 'web', target: `https://example.org/${i}` }))),
    doc('Wound/WOUNDS.docx', many(2, rel)), doc('Wound/Other.docx', many(1, rel)),
    doc('Conconcious patient/UNCONSCIOUS PATIENT.docx', many(13, rel)), doc('Conconcious patient/Examination.docx', many(6, rel)),
  ];
  const a = analyseUpload(upload);
  const hub = (pkg: string) => a.packages.find((x) => x.name === pkg)!.hub;

  it('proposes the right hub in every one of the nine pathway folders', () => {
    expect(Object.fromEntries(a.packages.map((x) => [x.name, x.hub.hub?.split('/').pop()]))).toEqual({
      'Conconcious patient': 'UNCONSCIOUS PATIENT.docx', 'Headache': 'MENINGITIS.docx', 'Headache with high risk features- Glaucoma': 'GLAUCOMA.docx',
      'Headache with high risk features-CO poisoning': 'CARBON MONOXIDE POISONING.docx', 'Headache with high risk features-carotid artery dissection': 'CAROTID ARTERY DISSECTION copy.docx',
      'Headache with high risk features-meningitis': 'HEADACHE copy.docx', 'Pneumonia': 'PNEUMONIA.docx', 'Trauma': 'TRAUMA.docx', 'Wound': 'WOUNDS.docx',
    });
    expect(a.packages).toHaveLength(9);
  });
  it('asks the author to confirm in exactly five (AT-09), and not in the four that agree', () => {
    expect(a.hubsNeedingConfirmation).toBe(5);
    expect(a.packages.filter((x) => x.hub.needsConfirmation).map((x) => x.name).sort()).toEqual(['Conconcious patient', 'Headache', 'Headache with high risk features-CO poisoning', 'Headache with high risk features-meningitis', 'Wound']);
    for (const agreeing of ['Trauma', 'Pneumonia', 'Headache with high risk features- Glaucoma', 'Headache with high risk features-carotid artery dissection']) expect(hub(agreeing).needsConfirmation).toBe(false);
  });
  it('explains the winner, the runner-up and the margin, never silently', () => {
    expect(hub('Headache')).toMatchObject({ rule: 'most_links', margin: 8 });
    expect(hub('Headache').runnerUp!.path).toMatch(/References/);
    expect(hub('Headache').reason).toMatch(/No document is named like the package; "MENINGITIS.docx" has the most links \(15; the next has 7\)/);
    expect(hub('Wound')).toMatchObject({ margin: 1, needsConfirmation: true });
    expect(hub('Pneumonia')).toMatchObject({ rule: 'name', margin: 3 });
    expect(hub('Pneumonia').runnerUp!.path).toMatch(/Generic history/);
    expect(hub('Headache with high risk features-carotid artery dissection').rule).toBe('only_document');
  });
});

describe('other hub rules', () => {
  const d = (path: string, links: number) => ({ path, links });
  it('prefers a manifest that names the hub, without a question', () => {
    expect(detectHub({ name: 'X', manifestHub: 'beta.docx', documents: [d('X/alpha.docx', 9), d('X/Beta.docx', 1)] })).toMatchObject({ hub: 'X/Beta.docx', rule: 'manifest', needsConfirmation: false });
  });
  it('surfaces a manifest that names a missing hub, and falls back with a question', () => {
    const r = detectHub({ name: 'X', manifestHub: 'gone.docx', documents: [d('X/alpha.docx', 9), d('X/b.docx', 1)] });
    expect(r.needsConfirmation).toBe(true);
    expect(r.reason).toMatch(/names "gone.docx" as the hub, but no such file is in the package/);
  });
  it('asks when the name rule and the link count disagree', () => {
    const r = detectHub({ name: 'Asthma', documents: [d('Asthma/ASTHMA.docx', 2), d('Asthma/Treatment.docx', 9)] });
    expect(r).toMatchObject({ hub: 'Asthma/ASTHMA.docx', rule: 'name', needsConfirmation: true });
    expect(r.reason).toMatch(/but "Treatment.docx" has the most links/);
  });
  it('asks on a tie', () => {
    expect(detectHub({ name: 'P', documents: [d('P/a.docx', 3), d('P/b.docx', 3)] })).toMatchObject({ needsConfirmation: true, rule: 'most_links' });
  });
  it('treats a folder where no document links to another as a shared library: no hub, no question (D62)', () => {
    const r = detectHub({ name: 'Radiology checklist-Elbow', documents: [d('Radiology checklist-Elbow/Elbow X ray checklist-adult.docx', 0), d('Radiology checklist-Elbow/Elbow X ray checklist-paediatric.docx', 0)] });
    expect(r).toMatchObject({ hub: null, rule: 'library', needsConfirmation: false });
    expect(r.reason).toMatch(/shared library/);
    expect(analyseUpload([doc('Checklists/A.docx'), doc('Checklists/B.docx')]).hubsNeedingConfirmation).toBe(0);
  });
  it('lets a manifest declare a folder a shared library, even when a document links to others (D69)', () => {
    const r = detectHub({ name: 'Annotation', kind: 'library', documents: [d('Annotation/Annotations list.docx', 56), d('Annotation/Nose.docx', 0)] });
    expect(r).toMatchObject({ hub: null, rule: 'library', needsConfirmation: false });
    expect(detectHub({ name: 'Annotation', kind: 'pathway', documents: [d('Annotation/Annotations list.docx', 56), d('Annotation/Nose.docx', 0)] })).toMatchObject({ rule: 'most_links', needsConfirmation: true });
  });
  it('handles an empty package and several name matches', () => {
    expect(detectHub({ name: 'P', documents: [] })).toMatchObject({ rule: 'none', hub: null });
    const r = detectHub({ name: 'Pneumonia', documents: [d('Pneumonia/PNEUMONIA.docx', 5), d('Pneumonia/sub/Pneumonia copy.docx', 2)] });
    expect(r.needsConfirmation).toBe(true);
    expect(r.reason).toMatch(/Several documents are named like the package/);
  });
  it('gives the same answer every time (ties broken by name)', () => {
    const docs = [d('P/b.docx', 3), d('P/a.docx', 3)];
    expect(detectHub({ name: 'P', documents: docs }).hub).toBe(detectHub({ name: 'P', documents: [...docs].reverse() }).hub);
  });
});

describe('link resolution (nothing is ever followed)', () => {
  const base = (): AnalysedDocument[] => [
    doc('Trauma/TRAUMA.docx', [
      { kind: 'rel', target: 'Treatment.docx' }, { kind: 'rel', target: 'treatment%20.docx'.replace('%20', '') }, { kind: 'rel', target: 'Treatment.docx#section' },
      { kind: 'rel', target: '../Annotation/Elbow%20lateral%20Rt.docx' }, { kind: 'rel', target: 'Missing.docx', text: 'gone' },
      { kind: 'abs', target: 'file:///Users/vs/Desktop/Care%20pathways/Trauma/Head.docx' }, { kind: 'abs', target: '/Users/x/Nonexistent.docx' },
      { kind: 'rel', target: 'Presentations.docx' }, { kind: 'web', target: 'https://example.org/guide' },
      { kind: 'anchor', target: '#ok' }, { kind: 'anchor', target: '#broken', anchorExists: false }, { kind: 'rel', target: '../../../escape.docx' },
    ]),
    doc('Trauma/Treatment.docx'), doc('Trauma/Head.docx'), doc('Annotation/Elbow lateral Rt.docx'),
    doc('Presentations/Presentations copy.docx', many(76, (i) => ({ kind: 'abs' as const, target: `/x/Pathway ${i}.docx` }))),
  ];
  const findings = (r: ReturnType<typeof analyseUpload>) => [...r.links.toConfirm, ...r.links.ambiguous, ...r.links.unresolved, ...r.links.placeholders];

  it('accepts relative links that resolve inside the upload, ignoring case, fragments and percent-encoding', () => {
    const r = analyseUpload(base());
    expect(r.links.counts.resolved).toBe(4); // Treatment, treatment (case), Treatment#section, ../Annotation/Elbow lateral Rt
  });
  it('proposes name matches for absolute links, never following them', () => {
    const r = analyseUpload(base());
    expect(r.links.toConfirm).toEqual([expect.objectContaining({ target: 'file:///Users/vs/Desktop/Care%20pathways/Trauma/Head.docx', to: 'Trauma/Head.docx', outcome: 'proposed', basis: 'name' })]);
  });
  it('reports links with no match as unresolved, and counts them as blockers', () => {
    const r = analyseUpload(base());
    expect(r.links.unresolvedNames.map((u) => u.name).sort()).toEqual(['Missing.docx', 'Nonexistent.docx', 'escape.docx']);
    expect(r.links.blockers).toBe(4); // three unresolved plus one broken anchor
  });
  it('treats the presentations index as navigation and leaves it, and its own 76 links, out of the analysis', () => {
    const r = analyseUpload(base());
    expect(r.links.counts.navigation).toBe(1);
    expect(r.setAside).toEqual([expect.objectContaining({ path: 'Presentations/Presentations copy.docx' })]);
    expect(r.links.total).toBe(12);
    expect(r.packages.map((x) => x.name)).toEqual(['Annotation', 'Trauma']);
  });
  it('records web addresses as references and checks anchors', () => {
    const r = analyseUpload(base());
    expect(r.links.counts).toMatchObject({ reference: 1, anchor_ok: 1, anchor_missing: 1 });
  });
  it('proposes across a trailing " copy" (the Headache hub linking to the Carotid document)', () => {
    const r = analyseUpload([doc('Headache/HEADACHE copy.docx', [{ kind: 'abs', target: 'file:///Users/vs/CAROTID%20ARTERY%20DISSECTION.docx' }]), doc('Carotid/CAROTID ARTERY DISSECTION copy.docx')]);
    expect(r.links.toConfirm[0]).toMatchObject({ to: 'Carotid/CAROTID ARTERY DISSECTION copy.docx', outcome: 'proposed' });
  });
  it('lists every candidate when several tie and chooses none, but lets the same library break a tie', () => {
    const docs = [doc('Pneumonia/PNEUMONIA.docx', [{ kind: 'abs', target: '/a/Monitor.docx' }]), doc('Pneumonia/Monitor.docx'), doc('Generic/Monitor.docx'), doc('Trauma/TRAUMA.docx', [{ kind: 'abs', target: '/a/Monitor.docx' }]), doc('Trauma/Treatment.docx')];
    const r = analyseUpload(docs);
    expect(r.links.toConfirm).toEqual([expect.objectContaining({ from: 'Pneumonia/PNEUMONIA.docx', to: 'Pneumonia/Monitor.docx', basis: 'name in the same library' })]);
    expect(r.links.ambiguous).toEqual([expect.objectContaining({ from: 'Trauma/TRAUMA.docx', candidates: ['Pneumonia/Monitor.docx', 'Generic/Monitor.docx'], outcome: 'ambiguous' })]);
    expect(r.links.ambiguous[0]!.to).toBeUndefined();
  });
  it('resolves a document that links to its own file (an absolute path on the author\'s computer) to itself, noted as such', () => {
    const r = analyseUpload([doc('A/A.docx', [{ kind: 'abs', target: '/x/A.docx' }])]);
    expect(r.links.counts).toMatchObject({ proposed: 1, unresolved: 0 });
    expect(r.links.toConfirm[0]).toMatchObject({ to: 'A/A.docx', note: 'the document links to its own file' });
  });
  it('shows declared placeholders as "not yet available" and does not let them block', () => {
    const manifests = new Map<string, Manifest>([['Trauma', { population: [], languages: [], sections: [], shared: [], sources: [], polarity: [], placeholders: [{ target: "Bohler's angle", reason: 'not yet written' }], issues: [] }]]);
    const r = analyseUpload([doc('Trauma/TRAUMA.docx', [{ kind: 'rel', target: '../Annotations/Bohler%27s%20angle.docx' }, { kind: 'rel', target: 'Other.docx' }]), doc('Trauma/Treatment.docx')], { manifests });
    expect(r.links.counts).toMatchObject({ placeholder: 1, unresolved: 1 });
    expect(r.links.blockers).toBe(1);
    expect(r.links.placeholders[0]).toMatchObject({ note: 'declared not yet available' });
  });
  it('keeps every finding free of clinical text (only names, targets and a short link label)', () => {
    const r = analyseUpload(base());
    for (const f of findings(r)) expect(Object.keys(f).sort().every((k) => ['from', 'text', 'target', 'outcome', 'to', 'candidates', 'basis', 'note'].includes(k))).toBe(true);
  });
});

describe('manifest files', () => {
  const read = (v: unknown) => readManifest(Buffer.from(typeof v === 'string' ? v : JSON.stringify(v)));
  it('reads the hub, names and placeholders, and ignores everything else', () => {
    const m = read({ hub: ' TRAUMA.docx ', category: 'trauma', title: 'Trauma', placeholders: [{ target: 'Hand hx and ex', reason: 'to come' }], owner: 'x', unknown: { deep: 1 } }).manifest!;
    expect(m).toMatchObject({ hub: 'TRAUMA.docx', category: 'trauma', title: 'Trauma', issues: [] });
    expect(m.placeholders).toEqual([{ target: 'Hand hx and ex', reason: 'to come' }]);
  });
  it('accepts a list of plain names but notes that each placeholder needs a reason', () => {
    const m = read({ placeholders: ['Burns', { name: 'Delirium', reason: 'later' }, 5, {}] }).manifest!;
    expect(m.placeholders.map((x) => x.target)).toEqual(['Burns', 'Delirium']);
    expect(m.issues.some((i) => /"Burns" has no reason/.test(i))).toBe(true);
    expect(m.issues.some((i) => /no target name/.test(i))).toBe(true);
  });
  it('refuses invalid JSON, non-objects and oversized files with a plain reason', () => {
    expect(read('{ not json').problem).toMatch(/not valid JSON/);
    expect(read('[1,2]').problem).toMatch(/one JSON object/);
    expect(read('"text"').problem).toMatch(/one JSON object/);
    expect(readManifest(Buffer.alloc(300 * 1024, 32)).problem).toMatch(/larger than allowed/);
  });
  it('reads every field of the DP-06 list (decision D69)', () => {
    const m = read({
      kind: 'library', category: 'annotation', title: 'Annotation library', hub: 'Annotations list.docx', owner: 'Clinical owner', second_reviewer: 'Second reviewer', version: '1.2', effective_date: '2026-12-01',
      population: ['adult', 'paediatric'], languages: ['en'], sections: ['Nose.docx', 'Face.docx'], shared: ['Monitor', { section: 'Monitor', variation: 'COHB' }],
      placeholders: [{ target: 'Other observations', reason: 'to be written' }], sources: [{ source: 'Guideline X', version: '2020', licence: 'CC BY 4.0' }],
    }).manifest!;
    expect(m).toMatchObject({ kind: 'library', category: 'annotation', title: 'Annotation library', hub: 'Annotations list.docx', owner: 'Clinical owner', secondReviewer: 'Second reviewer', version: '1.2', effectiveDate: '2026-12-01', issues: [] });
    expect(m.population).toEqual(['adult', 'paediatric']);
    expect(m.sections).toEqual(['Nose.docx', 'Face.docx']);
    expect(m.shared).toEqual([{ section: 'Monitor' }, { section: 'Monitor', variation: 'COHB' }]);
    expect(m.sources).toEqual([{ source: 'Guideline X', version: '2020', licence: 'CC BY 4.0' }]);
  });
  it('reports bad values as issues and ignores them', () => {
    const m = read({ kind: 'both', effective_date: '2026-13-45', population: 'adult', languages: [5], sections: 'x', shared: [{}], sources: [{ source: 'S' }, 'text'], version: 7 }).manifest!;
    expect(m.kind).toBeUndefined();
    expect(m.effectiveDate).toBeUndefined();
    expect(m.issues.join(' | ')).toMatch(/"kind" should be "pathway" or "library"/);
    expect(m.issues.join(' | ')).toMatch(/real date written YYYY-MM-DD/);
    expect(m.issues.join(' | ')).toMatch(/"population" should be a list/);
    expect(m.issues.join(' | ')).toMatch(/needs both a version and a licence/);
    expect(m.issues.join(' | ')).toMatch(/"version" should be text/);
    expect(m.sources).toEqual([{ source: 'S', version: '', licence: '' }]);
  });
  it('is safe against a "__proto__" trick and a byte-order mark', () => {
    const m = readManifest(Buffer.from('\uFEFF{"__proto__":{"hub":"evil.docx"},"hub":"good.docx"}')).manifest!;
    expect(m.hub).toBe('good.docx');
    expect(({} as Record<string, unknown>)['hub']).toBeUndefined();
  });
});

describe('in the importer pipeline', () => {
  const run = (files: Record<string, Buffer>, uploadName = '') => runIntake(makeZip(Object.entries(files).map(([name, data]) => ({ name, data }))), TEST_TIER_LIMITS, mkdtempSync(join(tmpdir(), 'an-')), { uploadName });
  const withLinks = (rels: { id: string; target: string }[], body: string) => docx(body, { rels: rels.map((r) => ({ ...r, external: true })) });
  it('adds hub proposals and link results to the report', () => {
    const hub = withLinks([{ id: 'rId1', target: 'Treatment.docx' }, { id: 'rId2', target: 'Missing.docx' }], p(t('Pathway ') + link('rId1', 'Treatment') + link('rId2', 'Missing')));
    const r = run({ 'Trauma/TRAUMA.docx': hub, 'Trauma/Treatment.docx': docx(p(t('treatment'))) });
    expect(r.accepted).toBe(true);
    expect(r.analysis!.packages[0]!.hub).toMatchObject({ package: 'Trauma', hub: 'Trauma/TRAUMA.docx', rule: 'name' });
    expect(r.analysis!.links.counts).toMatchObject({ resolved: 1, unresolved: 1 });
    expect(JSON.stringify(r.analysis)).not.toContain('treatment'); // no document text
  });
  it('reads manifest.json inside the package folder: its hub and its declared placeholders', () => {
    const hub = withLinks([{ id: 'rId1', target: 'Elsewhere.docx' }], p(t('x ') + link('rId1', 'e')));
    const r = run({ 'Pack/A.docx': docx(p(t('a'))), 'Pack/B.docx': hub, 'Pack/manifest.json': Buffer.from(JSON.stringify({ hub: 'A.docx', placeholders: [{ target: 'Elsewhere', reason: 'pending' }] })) });
    expect(r.accepted).toBe(true);
    expect(r.analysis!.packages[0]!.hub).toMatchObject({ rule: 'manifest', hub: 'Pack/A.docx', needsConfirmation: false });
    expect(r.analysis!.links.counts.placeholder).toBe(1);
  });
  it('refuses an upload with an unreadable manifest, naming the file', () => {
    const r = run({ 'Pack/A.docx': docx(p(t('a'))), 'Pack/manifest.json': Buffer.from('{ broken') });
    expect(r.accepted).toBe(false);
    expect(r.refusals[0]).toMatchObject({ code: 'MANIFEST_INVALID' });
    expect(r.refusals[0]!.message).toMatch(/Pack\/manifest.json/);
    expect(r.analysis).toBeUndefined();
  });
  it('applies kind "library" from manifest.json in the package folder, and checks the section list against the files', () => {
    const hub = withLinks([{ id: 'rId1', target: 'Nose.docx' }], p(t('index ') + link('rId1', 'Nose')));
    const r = run({ 'Annotation/Annotations list.docx': hub, 'Annotation/Nose.docx': docx(p(t('n'))), 'Annotation/manifest.json': Buffer.from(JSON.stringify({ kind: 'library', sections: ['Nose.docx', 'Gone.docx'] })) });
    expect(r.accepted).toBe(true);
    const pk = r.analysis!.packages[0]!;
    expect(pk.hub).toMatchObject({ rule: 'library', needsConfirmation: false });
    expect(r.analysis!.hubsNeedingConfirmation).toBe(0);
    expect(pk.manifestIssues).toEqual(['The manifest lists "Gone.docx" as a section, but no such file is in the package.']);
    expect(pk.manifest!.kind).toBe('library');
  });
  it('names files at the top of the ZIP after the upload', () => {
    const r = run({ 'Asthma.docx': docx(p(t('a'))), 'Other.docx': docx(p(t('b'))) }, 'Asthma.zip');
    expect(r.analysis!.packages[0]!.name).toBe('Asthma');
    expect(r.analysis!.packages[0]!.hub).toMatchObject({ rule: 'name', hub: 'Asthma.docx' });
  });
});
