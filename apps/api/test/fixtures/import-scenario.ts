import { analyseUpload, type AnalysedDocument, type CanonicalElement, type IntakeReport } from '@care-pathway/zip-intake';

// A realistic analysis: hubs, links of each kind, a conflict and a duplicate (see packages/imports tests).
const prov = { file: 'x', fileSha256: 'h', paragraph: 0, run: 0 };
type L = { kind: 'rel' | 'abs'; target: string };
const links = (ls: L[]): CanonicalElement[] => ls.map((l): CanonicalElement => ({ type: 'link', text: 'l', target: l.target, targetDecoded: l.target, class: l.kind === 'rel' ? 'relative' : 'absolute', prov }));
const fields = (...labels: string[]): CanonicalElement[] => labels.map((label) => ({ type: 'text_field', label, defaultText: '', prov }));
const img = (): CanonicalElement => ({ type: 'image', hash: 'h1', size: 1, width: 1, height: 1, format: 'png', external: false, prov });
const doc = (path: string, els: CanonicalElement[] = []): AnalysedDocument => ({ path, elements: els.length ? els : [{ type: 'paragraph', text: `content of ${path}`, style: '', prov }] });
export const docs: AnalysedDocument[] = [
  doc('Trauma/TRAUMA.docx', links([{ kind: 'rel', target: 'Treatment.docx' }, { kind: 'abs', target: '/x/Head.docx' }, { kind: 'rel', target: 'Missing.docx' }, { kind: 'abs', target: '/x/Monitor.docx' }])), doc('Trauma/Treatment.docx'), doc('Trauma/Head.docx'),
  doc('Pneumonia/PNEUMONIA.docx', links([{ kind: 'rel', target: 'Monitor.docx' }])), doc('Pneumonia/Monitor.docx', fields('A', 'B')), doc('Generic/Monitor.docx', fields('A', 'B', 'C')),
  doc('Annotation/Annotations list.docx', links([{ kind: 'rel', target: 'Elbow lateral Rt.docx' }])), doc('Annotation/Elbow lateral Rt.docx', [img()]), doc('Annotation/Elbow medial Lt.docx', [img()]),
  doc('Headache/MENINGITIS.docx', links([{ kind: 'rel', target: 'Sub1.docx' }, { kind: 'rel', target: 'Sub2.docx' }, { kind: 'rel', target: 'Sub3.docx' }])), doc('Headache/Sub1.docx'), doc('Headache/Sub2.docx'), doc('Headache/Sub3.docx'),
];
export const scenario = (sha: string): IntakeReport => ({ accepted: true, sha256: sha, sizeBytes: 1, counts: { entries: 13, files: 13, accepted: 13, ignored: 0 }, refusals: [], ignored: [], notes: [], files: [], documents: docs.map((d) => ({ path: d.path, sha256: 'x', contentHash: 'y', stats: {} as never, issues: [] })), analysis: analyseUpload(docs, { uploadName: 'up' }) });
export const refusedReport = (sha: string): IntakeReport => ({ accepted: false, sha256: sha, sizeBytes: 1, counts: { entries: 1, files: 1, accepted: 0, ignored: 0 }, refusals: [{ code: 'EMAIL_FILE', message: 'an email file' }], ignored: [], notes: [], files: [] });


const para = (text: string): CanonicalElement => ({ type: 'paragraph', text, style: '', prov });
const dropdown = (label: string, options: string[]): CanonicalElement => ({ type: 'dropdown', label, options, defaultIndex: null, placeholderStripped: true, kind: 'form_field', prov });
/** The same scenario with candidate rules in the text: an advice label (the same question in two documents), a dose and a number in a question. */
export const scenarioWithCandidates = (sha: string): IntakeReport => ({
  ...scenario(sha),
  analysis: analyseUpload([
    ...docs,
    doc('Trauma/Survey.docx', [para('Drug X 500 mg IV daily for 5 days'), dropdown('Seizure?', ['Yes. Needs a scan', 'No']), dropdown('Is the gap more than 2 mm?', ['Yes', 'No'])]),
    doc('Pneumonia/Survey.docx', [dropdown('Seizure?', ['Yes. Needs a scan', 'No'])]),
  ], { uploadName: 'up' }),
});
