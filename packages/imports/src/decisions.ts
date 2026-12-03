import { POPULATIONS, groupCandidates, type IntakeReport, type LinkFinding } from '@care-pathway/zip-intake';
import { DECISION_KINDS, DecisionError, type DecisionKind, type ImportDecision } from './types.js';

/**
 * What people decide about an import, checked against what the report actually contains: a decision about something that is
 * not in the report is refused. Conflicts, duplicates and the review of candidate rules are the clinical owner's; hubs, links and library declarations may be
 * decided by an author or the clinical owner.
 */
export type RequiredAction = 'import.decide' | 'import.decide.owner';
export const requiredAction = (kind: DecisionKind): RequiredAction => (kind === 'conflict' || kind === 'duplicate' || kind === 'candidate' ? 'import.decide.owner' : 'import.decide');

export interface OpenItem { readonly kind: DecisionKind; readonly subject: string; readonly label: string; readonly proposed?: string }

export const linkSubject = (f: Pick<LinkFinding, 'from' | 'target'>): string => `${f.from}|${f.target}`;
export const conflictSubject = (c: { name: string; kind: string }): string => `${c.name}|${c.kind}`;
const base = (p: string) => p.split('/').pop() ?? p;
const clean = (s: string) => s.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(0, 160);

/** Everything in the report that needs a person's decision. `incomplete` is true if the report listed too many links to show them all. */
export function openItems(report: IntakeReport): { items: OpenItem[]; incomplete: boolean } {
  const a = report.analysis;
  if (!a) return { items: [], incomplete: false };
  const items = new Map<string, OpenItem>();
  const add = (i: OpenItem) => { const k = `${i.kind}|${i.subject}`; if (!items.has(k)) items.set(k, i); };
  for (const p of a.packages) if (p.hub.needsConfirmation) add({ kind: 'hub', subject: p.name, label: `Confirm the hub of "${clean(p.name)}"`, ...(p.hub.hub ? { proposed: p.hub.hub } : {}) });
  for (const f of a.links.toConfirm) add({ kind: 'link', subject: linkSubject(f), label: `Confirm that "${clean(base(f.from))}" links to "${clean(base(f.to ?? ''))}"`, ...(f.to ? { proposed: f.to } : {}) });
  for (const f of a.links.ambiguous) add({ kind: 'link', subject: linkSubject(f), label: `Choose which document "${clean(base(f.from))}" should link to for "${clean(base(f.target))}" (${f.candidates?.length ?? 0} candidates)` });
  for (const f of a.links.unresolved) add({ kind: 'link', subject: linkSubject(f), label: `"${clean(base(f.from))}" links to "${clean(base(f.target))}", which is not in the upload: declare a placeholder or choose a document` });
  for (const c of a.library.conflicts) add({ kind: 'conflict', subject: conflictSubject(c), label: `Decide the ${c.versions.length} versions of "${clean(c.name)}" (${c.kind})`, ...(c.variants ? { proposed: 'adopt_proposal' } : {}) });
  for (const d of a.library.duplicates) add({ kind: 'duplicate', subject: d.contentHash, label: `Confirm whether ${d.names.map(clean).join(' and ')} are the same section` });
  return { items: [...items.values()], incomplete: a.links.truncated };
}

const isObj = (v: unknown): v is Record<string, unknown> => v !== null && typeof v === 'object' && !Array.isArray(v);
const bad = (m: string) => new DecisionError('INVALID', m);
const unknown = (m: string) => new DecisionError('UNKNOWN_SUBJECT', m);
const onlyKeys = (o: Record<string, unknown>, allowed: readonly string[], what: string) => { for (const k of Object.keys(o)) if (!allowed.includes(k)) throw bad(`Unknown field "${k}" in ${what}.`); };
function text(v: unknown, what: string, min: number, max: number): string {
  if (typeof v !== 'string') throw bad(`${what} must be text.`);
  const t = v.trim();
  if (t.length < min || t.length > max) throw bad(`${what} must be ${min} to ${max} characters.`);
  if (/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(t)) throw bad(`${what} contains characters that are not allowed.`);
  return t;
}

export interface ValidDecision { readonly kind: DecisionKind; readonly subject: string; readonly choice: Record<string, unknown>; readonly note: string }

export function validateDecision(report: IntakeReport, input: unknown): ValidDecision {
  if (!report.accepted || !report.analysis) throw new DecisionError('NOT_ACCEPTED', 'Decisions can only be recorded for an accepted import.');
  const a = report.analysis;
  if (!isObj(input)) throw bad('The decision must be an object.');
  onlyKeys(input, ['kind', 'subject', 'choice', 'note'], 'the decision');
  const kind = input['kind'];
  if (typeof kind !== 'string' || !(DECISION_KINDS as readonly string[]).includes(kind)) throw bad(`"kind" must be one of ${DECISION_KINDS.join(', ')}.`);
  const subject = text(input['subject'], '"subject"', 1, 700);
  const note = input['note'] === undefined ? '' : text(input['note'], '"note"', 0, 500);
  const choice = input['choice'];
  if (!isObj(choice)) throw bad('"choice" must be an object.');
  if (JSON.stringify(choice).length > 4096) throw bad('"choice" is too large.');
  const allPaths = new Set(a.packages.flatMap((p) => p.documentPaths));

  switch (kind as DecisionKind) {
    case 'hub': {
      onlyKeys(choice, ['hub', 'library'], 'the hub choice');
      const pkg = a.packages.find((p) => p.name === subject);
      if (!pkg) throw unknown(`There is no package "${subject.slice(0, 80)}" in this import.`);
      if (choice['library'] === true && choice['hub'] === undefined) return { kind: 'hub', subject, choice: { library: true }, note };
      const hub = choice['hub'];
      if (typeof hub !== 'string' || choice['library'] !== undefined) throw bad('Choose either a hub document ("hub") or declare a library ("library": true).');
      if (!pkg.documentPaths.includes(hub)) throw unknown('That document is not in this package.');
      return { kind: 'hub', subject, choice: { hub }, note };
    }
    case 'link': {
      onlyKeys(choice, ['to', 'placeholder', 'reason'], 'the link choice');
      const found = [...a.links.toConfirm, ...a.links.ambiguous, ...a.links.unresolved, ...a.links.placeholders].some((f) => linkSubject(f) === subject);
      if (!found) throw unknown('That link is not one this import asks about.');
      if (choice['placeholder'] === true) {
        if (choice['to'] !== undefined) throw bad('Choose a document or declare a placeholder, not both.');
        return { kind: 'link', subject, choice: { placeholder: true, reason: text(choice['reason'], 'The placeholder "reason"', 1, 300) }, note };
      }
      const to = choice['to'];
      if (typeof to !== 'string' || !allPaths.has(to)) throw unknown('Choose a document that is in this import, or declare a placeholder with a reason.');
      return { kind: 'link', subject, choice: { to }, note };
    }
    case 'conflict': {
      onlyKeys(choice, ['action', 'baseHash', 'extensionNames'], 'the conflict choice');
      const c = a.library.conflicts.find((x) => conflictSubject(x) === subject);
      if (!c) throw unknown('That section conflict is not in this import.');
      const action = choice['action'];
      if (action !== 'adopt_proposal' && action !== 'keep_separate' && action !== 'choose_base') throw bad('"action" must be adopt_proposal, keep_separate or choose_base.');
      const hashes = new Set(c.versions.map((v) => v.contentHash));
      const out: Record<string, unknown> = { action };
      if (action === 'adopt_proposal' && !c.variants) throw bad('There is no proposal to adopt for this section; choose a base or keep the versions separate.');
      if (action === 'choose_base') {
        const h = choice['baseHash'];
        if (typeof h !== 'string' || !hashes.has(h)) throw unknown('The base must be one of this section\'s versions.');
        out['baseHash'] = h;
      } else if (choice['baseHash'] !== undefined) throw bad('"baseHash" is only for choose_base.');
      if (choice['extensionNames'] !== undefined) {
        if (!isObj(choice['extensionNames']) || action === 'keep_separate') throw bad('"extensionNames" is a map of version to name, for adopt_proposal or choose_base.');
        const names: Record<string, string> = {};
        for (const [h, n] of Object.entries(choice['extensionNames'])) { if (!hashes.has(h)) throw unknown('An extension name refers to a version that is not in this section.'); names[h] = text(n, 'An extension name', 1, 100); }
        out['extensionNames'] = names;
      }
      return { kind: 'conflict', subject, choice: out, note };
    }
    case 'duplicate': {
      onlyKeys(choice, ['same', 'keepName'], 'the duplicate choice');
      const d = a.library.duplicates.find((x) => x.contentHash === subject);
      if (!d) throw unknown('That duplicate group is not in this import.');
      if (typeof choice['same'] !== 'boolean') throw bad('"same" must be true or false.');
      if (choice['same'] === true) {
        const keep = choice['keepName'];
        if (keep !== undefined && (typeof keep !== 'string' || !d.names.includes(keep))) throw unknown('"keepName" must be one of the names in the group.');
        return { kind: 'duplicate', subject, choice: { same: true, ...(keep !== undefined ? { keepName: keep } : {}) }, note };
      }
      if (choice['keepName'] !== undefined) throw bad('"keepName" is only for sections that are the same.');
      return { kind: 'duplicate', subject, choice: { same: false }, note };
    }
    case 'candidate': {
      // Review only: "rule" queues the candidate for the rules editor (not built); "information" says it is not a rule. Nothing is ever run.
      onlyKeys(choice, ['outcome', 'population'], 'the candidate choice');
      if (!groupCandidates(a.candidates).some((g) => g.id === subject)) throw unknown('That candidate is not in this import.');
      if (choice['outcome'] === 'rule') {
        const pop = choice['population'];
        if (typeof pop !== 'string' || !(POPULATIONS as readonly string[]).includes(pop)) throw bad(`A rule needs a population: ${POPULATIONS.join(', ')}.`);
        return { kind: 'candidate', subject, choice: { outcome: 'rule', population: pop }, note };
      }
      if (choice['outcome'] !== 'information') throw bad('"outcome" must be "rule" or "information".');
      if (choice['population'] !== undefined) throw bad('A population is only for a rule.');
      return { kind: 'candidate', subject, choice: { outcome: 'information' }, note };
    }
    case 'library': {
      onlyKeys(choice, ['kind'], 'the library choice');
      if (!a.packages.some((p) => p.name === subject)) throw unknown(`There is no package "${subject.slice(0, 80)}" in this import.`);
      if (choice['kind'] !== 'library' && choice['kind'] !== 'pathway') throw bad('"kind" must be "library" or "pathway".');
      return { kind: 'library', subject, choice: { kind: choice['kind'] }, note };
    }
  }
}

export interface CurrentDecision { readonly kind: DecisionKind; readonly subject: string; readonly choice: Readonly<Record<string, unknown>>; readonly note: string; readonly decidedBy: string; readonly decidedAt: string; readonly seq: number }
export interface Progress { readonly total: number; readonly decided: number; readonly open: OpenItem[]; readonly incomplete: boolean; /** Issues that block release and cannot be decided away: the document must be corrected and uploaded again. */ readonly blockers: number; /** The clinical owner's review of candidate rules. It does not decide whether the import is ready. */ readonly rules: { readonly total: number; readonly decided: number; readonly rule: number; readonly information: number }; readonly ready: boolean; readonly current: CurrentDecision[] }

/** The latest decision on each subject stands; earlier ones stay in the history. `ready` means nothing is left to decide. */
export function progress(report: IntakeReport, decisions: readonly ImportDecision[]): Progress {
  const latest = new Map<string, ImportDecision>();
  for (const d of [...decisions].sort((x, y) => x.seq - y.seq)) latest.set(`${d.kind}|${d.subject}`, d);
  const { items, incomplete } = openItems(report);
  const isDecided = (i: OpenItem) => latest.has(`${i.kind}|${i.subject}`) || (i.kind === 'hub' && latest.get(`library|${i.subject}`)?.choice['kind'] === 'library');
  const open = items.filter((i) => !isDecided(i));
  const current: CurrentDecision[] = [...latest.values()].map((d) => ({ kind: d.kind, subject: d.subject, choice: d.choice, note: d.note, decidedBy: d.decidedBy, decidedAt: d.decidedAt, seq: d.seq }));
  const blockers = report.analysis?.candidates?.blockers ?? 0; // reports stored by older importer versions have none
  const groups = groupCandidates(report.analysis?.candidates);
  let rule = 0; let information = 0;
  for (const g of groups) { const d = latest.get(`candidate|${g.id}`); if (d) { if (d.choice['outcome'] === 'rule') rule++; else information++; } }
  return { total: items.length, decided: items.length - open.length, open, incomplete, blockers, rules: { total: groups.length, decided: rule + information, rule, information }, ready: report.accepted && !incomplete && blockers === 0 && open.length === 0, current };
}
