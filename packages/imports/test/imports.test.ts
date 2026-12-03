import { describe, expect, it } from 'vitest';
import { analyseUpload, type AnalysedDocument, type CanonicalElement, type IntakeReport } from '@care-pathway/zip-intake';
import { DecisionError, InMemoryImportStore, InMemoryObjectStore, openItems, progress, requiredAction, validateDecision, type ImportDecision } from '../src/index.js';

const prov = { file: 'x', fileSha256: 'h', paragraph: 0, run: 0 };
type L = { kind: 'rel' | 'abs' | 'web'; target: string };
const links = (ls: L[]): CanonicalElement[] => ls.map((l): CanonicalElement => l.kind === 'web' ? { type: 'reference', text: 'ref', target: l.target, prov } : { type: 'link', text: 'l', target: l.target, targetDecoded: l.target, class: l.kind === 'rel' ? 'relative' : 'absolute', prov });
const fields = (...labels: string[]): CanonicalElement[] => labels.map((label) => ({ type: 'text_field', label, defaultText: '', prov }));
const img = (): CanonicalElement => ({ type: 'image', hash: 'h1', size: 1, width: 1, height: 1, format: 'png', external: false, prov });
const para = (text: string): CanonicalElement => ({ type: 'paragraph', text, style: '', prov });
// Documents with no content of their own get distinct text, so they are not reported as duplicates of each other.
const doc = (path: string, elements: CanonicalElement[] = []): AnalysedDocument => ({ path, elements: elements.length ? elements : [para(`content of ${path}`)] });

const docs: AnalysedDocument[] = [
  doc('Trauma/TRAUMA.docx', links([{ kind: 'rel', target: 'Treatment.docx' }, { kind: 'abs', target: '/x/Head.docx' }, { kind: 'rel', target: 'Missing.docx' }, { kind: 'abs', target: '/x/Monitor.docx' }])),
  doc('Trauma/Treatment.docx'), doc('Trauma/Head.docx'),
  doc('Pneumonia/PNEUMONIA.docx', links([{ kind: 'rel', target: 'Monitor.docx' }])), doc('Pneumonia/Monitor.docx', fields('A', 'B')), doc('Generic/Monitor.docx', fields('A', 'B', 'C')),
  doc('Annotation/Annotations list.docx', links([{ kind: 'rel', target: 'Elbow lateral Rt.docx' }])), doc('Annotation/Elbow lateral Rt.docx', [img()]), doc('Annotation/Elbow medial Lt.docx', [img()]),
  doc('Headache/MENINGITIS.docx', links([{ kind: 'rel', target: 'Sub1.docx' }, { kind: 'rel', target: 'Sub2.docx' }, { kind: 'rel', target: 'Sub3.docx' }])), doc('Headache/Sub1.docx'), doc('Headache/Sub2.docx'), doc('Headache/Sub3.docx'),
  doc('Headache/References.docx', links([{ kind: 'web', target: 'https://example.org/a' }])),
];
const report = (over: Partial<IntakeReport> = {}): IntakeReport => ({ accepted: true, sha256: 'a'.repeat(64), sizeBytes: 1, counts: { entries: 0, files: 0, accepted: 0, ignored: 0 }, refusals: [], ignored: [], notes: [], files: [], analysis: analyseUpload(docs, { uploadName: 'up' }), ...over });
const R = report();
const A = R.analysis!;
const linkSubj = (outcome: 'toConfirm' | 'ambiguous' | 'unresolved') => { const f = A.links[outcome][0]!; return `${f.from}|${f.target}`; };
const conflict = A.library.conflicts[0]!;
const dup = A.library.duplicates[0]!;
const code = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return e instanceof DecisionError ? e.code : 'other'; } };

describe('what is open', () => {
  it('lists every hub to confirm, link to settle, section conflict and duplicate in the report', () => {
    const { items, incomplete } = openItems(R);
    expect(incomplete).toBe(false);
    expect(items.map((i) => i.kind).sort()).toEqual(['conflict', 'duplicate', 'hub', 'hub', 'link', 'link', 'link']);
    expect(items.filter((i) => i.kind === 'hub').map((i) => i.subject).sort()).toEqual(['Annotation', 'Headache']);
    expect(items.find((i) => i.label.startsWith('Confirm that "TRAUMA.docx" links to "Head.docx"'))!.proposed).toBe('Trauma/Head.docx');
  });
  it('has nothing open for a report without analysis', () => {
    expect(openItems(report({ analysis: undefined }))).toEqual({ items: [], incomplete: false });
  });
});

describe('validating a decision against the report', () => {
  const v = (input: unknown, r = R) => validateDecision(r, input);
  it('accepts a hub confirmation or a library declaration, and refuses a document from elsewhere', () => {
    expect(v({ kind: 'hub', subject: 'Headache', choice: { hub: 'Headache/MENINGITIS.docx' } })).toMatchObject({ choice: { hub: 'Headache/MENINGITIS.docx' } });
    expect(v({ kind: 'hub', subject: 'Annotation', choice: { library: true }, note: 'a shared library' })).toMatchObject({ choice: { library: true }, note: 'a shared library' });
    expect(code(() => v({ kind: 'hub', subject: 'Headache', choice: { hub: 'Trauma/TRAUMA.docx' } }))).toBe('UNKNOWN_SUBJECT');
    expect(code(() => v({ kind: 'hub', subject: 'Nowhere', choice: { library: true } }))).toBe('UNKNOWN_SUBJECT');
    expect(code(() => v({ kind: 'hub', subject: 'Headache', choice: { hub: 'Headache/MENINGITIS.docx', library: true } }))).toBe('INVALID');
  });
  it('accepts link decisions: a chosen document, or a placeholder with a reason', () => {
    expect(v({ kind: 'link', subject: linkSubj('toConfirm'), choice: { to: 'Trauma/Head.docx' } }).choice).toEqual({ to: 'Trauma/Head.docx' });
    expect(v({ kind: 'link', subject: linkSubj('ambiguous'), choice: { to: 'Generic/Monitor.docx' } }).choice).toEqual({ to: 'Generic/Monitor.docx' });
    expect(v({ kind: 'link', subject: linkSubj('unresolved'), choice: { placeholder: true, reason: 'to be written' } }).choice).toEqual({ placeholder: true, reason: 'to be written' });
    expect(code(() => v({ kind: 'link', subject: linkSubj('unresolved'), choice: { placeholder: true } }))).toBe('INVALID');
    expect(code(() => v({ kind: 'link', subject: linkSubj('unresolved'), choice: { placeholder: true, reason: '  ' } }))).toBe('INVALID');
    expect(code(() => v({ kind: 'link', subject: linkSubj('unresolved'), choice: { placeholder: true, reason: 'x', to: 'Trauma/Head.docx' } }))).toBe('INVALID');
    expect(code(() => v({ kind: 'link', subject: linkSubj('unresolved'), choice: { to: 'Not/There.docx' } }))).toBe('UNKNOWN_SUBJECT');
    expect(code(() => v({ kind: 'link', subject: 'Trauma/TRAUMA.docx|nonsense', choice: { to: 'Trauma/Head.docx' } }))).toBe('UNKNOWN_SUBJECT');
  });
  it('accepts conflict decisions: adopt the proposal, choose a base, or keep the versions separate', () => {
    const subject = `${conflict.name}|${conflict.kind}`;
    const [h1, h2] = conflict.versions.map((x) => x.contentHash) as [string, string];
    expect(v({ kind: 'conflict', subject, choice: { action: 'adopt_proposal' } }).choice).toEqual({ action: 'adopt_proposal' });
    expect(v({ kind: 'conflict', subject, choice: { action: 'choose_base', baseHash: h1, extensionNames: { [h2]: 'with C' } } }).choice).toEqual({ action: 'choose_base', baseHash: h1, extensionNames: { [h2]: 'with C' } });
    expect(v({ kind: 'conflict', subject, choice: { action: 'keep_separate' } }).choice).toEqual({ action: 'keep_separate' });
    expect(code(() => v({ kind: 'conflict', subject, choice: { action: 'choose_base', baseHash: 'f'.repeat(64) } }))).toBe('UNKNOWN_SUBJECT');
    expect(code(() => v({ kind: 'conflict', subject, choice: { action: 'choose_base' } }))).toBe('UNKNOWN_SUBJECT');
    expect(code(() => v({ kind: 'conflict', subject, choice: { action: 'keep_separate', extensionNames: { [h2]: 'x' } } }))).toBe('INVALID');
    expect(code(() => v({ kind: 'conflict', subject, choice: { action: 'adopt_proposal', baseHash: h1 } }))).toBe('INVALID');
    expect(code(() => v({ kind: 'conflict', subject, choice: { action: 'merge_everything' } }))).toBe('INVALID');
    expect(code(() => v({ kind: 'conflict', subject: 'Nope|form', choice: { action: 'keep_separate' } }))).toBe('UNKNOWN_SUBJECT');
  });
  it('accepts duplicate decisions', () => {
    expect(v({ kind: 'duplicate', subject: dup.contentHash, choice: { same: true, keepName: dup.names[0] } }).choice).toEqual({ same: true, keepName: dup.names[0] });
    expect(v({ kind: 'duplicate', subject: dup.contentHash, choice: { same: false } }).choice).toEqual({ same: false });
    expect(code(() => v({ kind: 'duplicate', subject: dup.contentHash, choice: { same: true, keepName: 'other' } }))).toBe('UNKNOWN_SUBJECT');
    expect(code(() => v({ kind: 'duplicate', subject: dup.contentHash, choice: { same: false, keepName: dup.names[0] } }))).toBe('INVALID');
    expect(code(() => v({ kind: 'duplicate', subject: dup.contentHash, choice: { same: 'yes' } }))).toBe('INVALID');
  });
  it('accepts a library or pathway declaration', () => {
    expect(v({ kind: 'library', subject: 'Annotation', choice: { kind: 'library' } }).choice).toEqual({ kind: 'library' });
    expect(code(() => v({ kind: 'library', subject: 'Annotation', choice: { kind: 'both' } }))).toBe('INVALID');
  });
  it('refuses malformed input, unknown fields, oversized or odd text, and a report that was not accepted', () => {
    for (const bad of [null, 'text', 5, [], { kind: 'hub' }, { kind: 'nonsense', subject: 'x', choice: {} }, { kind: 'hub', subject: 'Headache', choice: [] }, { kind: 'hub', subject: 'Headache', choice: { library: true }, extra: 1 }]) expect(code(() => v(bad)), JSON.stringify(bad)).not.toBe('ok');
    expect(code(() => v({ kind: 'hub', subject: 'Annotation', choice: { library: true }, note: 'x'.repeat(501) }))).toBe('INVALID');
    expect(code(() => v({ kind: 'hub', subject: 'Annotation', choice: { library: true }, note: 'bad\u0000note' }))).toBe('INVALID');
    expect(code(() => v({ kind: 'hub', subject: 'Annotation', choice: { library: true } }, report({ accepted: false })))).toBe('NOT_ACCEPTED');
    expect(code(() => v({ kind: 'hub', subject: 'Annotation', choice: { library: true } }, report({ analysis: undefined })))).toBe('NOT_ACCEPTED');
  });
  it('makes conflicts and duplicates the clinical owner\'s, and the rest an author\'s or the owner\'s', () => {
    expect(['hub', 'link', 'library'].map((k) => requiredAction(k as 'hub'))).toEqual(['import.decide', 'import.decide', 'import.decide']);
    expect(['conflict', 'duplicate'].map((k) => requiredAction(k as 'conflict'))).toEqual(['import.decide.owner', 'import.decide.owner']);
  });
});

describe('progress', () => {
  const rec = async (store: InMemoryImportStore, importId: string, input: unknown, by = 'u1') => { const d = validateDecision(R, input); return store.addDecision('t1', { importId, ...d, decidedBy: by }); };
  const everything = (): unknown[] => [
    { kind: 'hub', subject: 'Headache', choice: { hub: 'Headache/MENINGITIS.docx' } }, { kind: 'hub', subject: 'Annotation', choice: { library: true } },
    { kind: 'link', subject: linkSubj('toConfirm'), choice: { to: 'Trauma/Head.docx' } }, { kind: 'link', subject: linkSubj('ambiguous'), choice: { to: 'Generic/Monitor.docx' } },
    { kind: 'link', subject: linkSubj('unresolved'), choice: { placeholder: true, reason: 'to come' } },
    { kind: 'conflict', subject: `${conflict.name}|${conflict.kind}`, choice: { action: 'adopt_proposal' } }, { kind: 'duplicate', subject: dup.contentHash, choice: { same: true } },
  ];
  it('starts with everything open and finishes when every item has a decision', async () => {
    const store = new InMemoryImportStore();
    const job = await store.create('t1', { uploadedBy: 'u1', uploadName: 'up', sha256: R.sha256, sizeBytes: 1, status: 'accepted', importerVersion: 'v', limitsProfile: 'test', objectStored: true, report: R });
    expect(progress(R, [])).toMatchObject({ total: 7, decided: 0, ready: false });
    for (const d of everything()) await rec(store, job.id, d);
    const p = progress(R, await store.decisions('t1', job.id));
    expect(p).toMatchObject({ total: 7, decided: 7, ready: true });
    expect(p.open).toEqual([]);
  });
  it('lets the latest decision on a subject stand, keeping the history', async () => {
    const store = new InMemoryImportStore();
    const job = await store.create('t1', { uploadedBy: 'u1', uploadName: 'up', sha256: R.sha256, sizeBytes: 1, status: 'accepted', importerVersion: 'v', limitsProfile: 'test', objectStored: true, report: R });
    await rec(store, job.id, { kind: 'duplicate', subject: dup.contentHash, choice: { same: true } });
    await rec(store, job.id, { kind: 'duplicate', subject: dup.contentHash, choice: { same: false } }, 'u2');
    const all = await store.decisions('t1', job.id);
    expect(all).toHaveLength(2);
    const p = progress(R, all);
    expect(p.current.find((c) => c.kind === 'duplicate')).toMatchObject({ choice: { same: false }, decidedBy: 'u2' });
    expect(p.decided).toBe(1);
  });
  it('counts a library declaration as settling the hub question', () => {
    const d: ImportDecision = { seq: 1, id: 'd', importId: 'i', kind: 'library', subject: 'Annotation', choice: { kind: 'library' }, note: '', decidedBy: 'u', decidedAt: 't' };
    expect(progress(R, [d]).open.some((i) => i.kind === 'hub' && i.subject === 'Annotation')).toBe(false);
    expect(progress(R, [{ ...d, choice: { kind: 'pathway' } }]).open.some((i) => i.kind === 'hub' && i.subject === 'Annotation')).toBe(true);
  });
  it('is never ready while a blocker stands, even when every decision is made; older reports without candidates have no blockers', async () => {
    const withBlocker = report({ analysis: { ...A, candidates: { candidates: [], counts: { scoring: 0, criteria_list: 0, threshold: 0, dose_regimen: 0, formula: 0, advice_in_option: 0, conditional: 0, polarity_conflict: 0 }, blockers: 1, warnings: 0, adviceOptionSets: { total: 0, yesPeriod: 0 }, truncated: false, polarity: { yesNo: 0, withLine: 0, normal: 0, abnormal: 0, unstated: 0, viaManifest: 0, undeclared: 0, orphans: 0 } } } });
    const store = new InMemoryImportStore();
    const job = await store.create('t1', { uploadedBy: 'u1', uploadName: 'up', sha256: R.sha256, sizeBytes: 1, status: 'accepted', importerVersion: 'v', limitsProfile: 'test', objectStored: true, report: withBlocker });
    for (const d of everything()) await store.addDecision('t1', { importId: job.id, ...validateDecision(withBlocker, d), decidedBy: 'u1' });
    const p = progress(withBlocker, await store.decisions('t1', job.id));
    expect(p).toMatchObject({ open: [], blockers: 1, ready: false });
    expect(progress(report({ analysis: { ...A, candidates: undefined as never } }), []).blockers).toBe(0);
  });
  it('is never ready when the report was cut short or not accepted', () => {
    const truncated = report({ analysis: { ...A, links: { ...A.links, truncated: true } } });
    expect(progress(truncated, []).incomplete).toBe(true);
    expect(progress(report({ accepted: false }), []).ready).toBe(false);
  });
});

describe('the in-memory stores (the same contract the database stores must keep)', () => {
  it('keeps objects by content, per tenant', async () => {
    const s = new InMemoryObjectStore();
    const a = await s.put('t1', Buffer.from('hello'));
    expect(a.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect((await s.get('t1', a.sha256))!.toString()).toBe('hello');
    expect(await s.get('t2', a.sha256)).toBeNull();
    expect((await s.put('t1', Buffer.from('hello'))).sha256).toBe(a.sha256);
  });
  it('finds an earlier job for the same bytes, version and limits, and not otherwise; lists newest first; isolates tenants', async () => {
    let n = 0; const store = new InMemoryImportStore(() => new Date(Date.UTC(2026, 11, 2, 10, 0, n++)));
    const base = { uploadedBy: 'u', uploadName: 'x', sizeBytes: 1, status: 'accepted' as const, objectStored: true, report: R };
    const j1 = await store.create('t1', { ...base, sha256: 'a'.repeat(64), importerVersion: 'v1', limitsProfile: 'test' });
    const j2 = await store.create('t1', { ...base, sha256: 'b'.repeat(64), importerVersion: 'v1', limitsProfile: 'test' });
    expect((await store.findExisting('t1', 'a'.repeat(64), 'v1', 'test'))!.id).toBe(j1.id);
    expect(await store.findExisting('t1', 'a'.repeat(64), 'v2', 'test')).toBeNull();
    expect(await store.findExisting('t1', 'a'.repeat(64), 'v1', 'production')).toBeNull();
    expect(await store.findExisting('t2', 'a'.repeat(64), 'v1', 'test')).toBeNull();
    expect((await store.list('t1', 10)).map((j) => j.id)).toEqual([j2.id, j1.id]);
    expect(await store.list('t2', 10)).toEqual([]);
    expect(await store.get('t2', j1.id)).toBeNull();
    expect(await store.decisions('t2', j1.id)).toEqual([]);
  });
});

// ---- the clinical owner's review of candidate rules
import { POPULATIONS, groupCandidates } from '@care-pathway/zip-intake';
const drop = (label: string, options: string[]): CanonicalElement => ({ type: 'dropdown', label, options, defaultIndex: null, placeholderStripped: true, kind: 'form_field', prov });
const withCandidates = (): IntakeReport => report({
  analysis: analyseUpload([
    ...docs,
    doc('Trauma/Survey.docx', [para('Drug X 500 mg IV daily for 5 days'), drop('Seizure?', ['Yes. Needs a scan', 'No']), para('Dose: 3 ml/kg'), para('e.g. 3 x 70 \u00f7 1% = 210 \u00f7 10 = 21 ml')]),
    doc('Pneumonia/Survey.docx', [drop('Seizure?', ['Yes. Needs a scan', 'No'])]),
  ]),
});

describe('reviewing candidate rules', () => {
  const rep = withCandidates();
  const groups = groupCandidates(rep.analysis!.candidates);
  const advice = groups.find((g) => g.type === 'advice_in_option')!;
  const dose = groups.find((g) => g.type === 'dose_regimen')!;

  it('groups identical candidates, so the same thing is reviewed once, and leaves out blockers', () => {
    expect(advice.occurrences).toHaveLength(2); // the same question in two documents
    expect(groups.filter((g) => g.type === 'advice_in_option')).toHaveLength(1);
    expect(groups.some((g) => g.type === 'formula')).toBe(false); // the unit conflict is a blocker: fixed in the document, not reviewed here
    expect(groups.every((g) => /^[0-9a-f]{16}$/.test(g.id))).toBe(true);
    expect(groupCandidates(withCandidates().analysis!.candidates).map((g) => g.id)).toEqual(groups.map((g) => g.id)); // stable
    expect(groupCandidates(undefined)).toEqual([]);
  });
  it('is the clinical owner\'s review alone', () => {
    expect(requiredAction('candidate')).toBe('import.decide.owner');
  });
  it('accepts "needs a rule" with a population, and "information only" without one', () => {
    expect(validateDecision(rep, { kind: 'candidate', subject: dose.id, choice: { outcome: 'rule', population: 'adult' }, note: 'to build' })).toEqual({ kind: 'candidate', subject: dose.id, choice: { outcome: 'rule', population: 'adult' }, note: 'to build' });
    expect(validateDecision(rep, { kind: 'candidate', subject: dose.id, choice: { outcome: 'information' } })).toMatchObject({ choice: { outcome: 'information' }, note: '' });
    for (const population of POPULATIONS) expect(validateDecision(rep, { kind: 'candidate', subject: dose.id, choice: { outcome: 'rule', population } }).choice).toEqual({ outcome: 'rule', population });
  });
  it('refuses a rule without a known population, information with one, unknown outcomes and fields, and subjects that are not in the import', () => {
    const bad = (choice: unknown, subject = dose.id) => () => validateDecision(rep, { kind: 'candidate', subject, choice });
    expect(bad({ outcome: 'rule' })).toThrow(/needs a population/);
    expect(bad({ outcome: 'rule', population: 'elderly' })).toThrow(/needs a population/);
    expect(bad({ outcome: 'information', population: 'adult' })).toThrow(/only for a rule/);
    expect(bad({ outcome: 'approved' })).toThrow(/"outcome" must be/);
    expect(bad({})).toThrow(/"outcome" must be/);
    expect(bad({ outcome: 'rule', population: 'adult', approved: true })).toThrow(/Unknown field/);
    expect(bad({ outcome: 'information' }, 'f'.repeat(16))).toThrow(/not in this import/);
    const blocker = rep.analysis!.candidates.candidates.find((c) => c.severity === 'blocker')!;
    expect(blocker).toBeDefined();
    expect(bad({ outcome: 'information' }, blocker.id)).toThrow(/not in this import/);
  });
  it('counts the review separately and never lets it decide whether the import is ready', async () => {
    const store = new InMemoryImportStore();
    const job = await store.create('t1', { uploadedBy: 'u1', uploadName: 'up', sha256: rep.sha256, sizeBytes: 1, status: 'accepted', importerVersion: 'v', limitsProfile: 'test', objectStored: true, report: rep });
    const before = progress(rep, []);
    expect(before.rules).toEqual({ total: groups.length, decided: 0, rule: 0, information: 0 });
    await store.addDecision('t1', { importId: job.id, ...validateDecision(rep, { kind: 'candidate', subject: dose.id, choice: { outcome: 'rule', population: 'child' } }), decidedBy: 'u1' });
    await store.addDecision('t1', { importId: job.id, ...validateDecision(rep, { kind: 'candidate', subject: advice.id, choice: { outcome: 'information' } }), decidedBy: 'u1' });
    const after = progress(rep, await store.decisions('t1', job.id));
    expect(after.rules).toEqual({ total: groups.length, decided: 2, rule: 1, information: 1 });
    expect([after.total, after.decided, after.open.length]).toEqual([before.total, before.decided, before.open.length]); // structure unchanged
    expect(after.open.every((i) => i.kind !== 'candidate')).toBe(true);
    // the latest review of an item stands
    await store.addDecision('t1', { importId: job.id, ...validateDecision(rep, { kind: 'candidate', subject: dose.id, choice: { outcome: 'information' }, note: 'changed my mind' }), decidedBy: 'u1' });
    expect(progress(rep, await store.decisions('t1', job.id)).rules).toEqual({ total: groups.length, decided: 2, rule: 0, information: 2 });
  });
  it('has nothing to review in a report from an older importer version', () => {
    const old = report({ analysis: { ...A, candidates: undefined as never } });
    expect(progress(old, []).rules).toEqual({ total: 0, decided: 0, rule: 0, information: 0 });
  });
});
