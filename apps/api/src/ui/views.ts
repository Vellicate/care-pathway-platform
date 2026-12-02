import { conflictSubject, linkSubject, type ImportDecision, type ImportJob, type OpenItem, type Progress } from '@care-pathway/imports';
import { CANDIDATE_TYPES, fileKey, type CandidateReport, type CandidateType, type DuplicateGroup, type LinkFinding, type PackageAnalysis, type SharedSection } from '@care-pathway/zip-intake';
import { baseName, disp, esc, fmtTime, folderOf, layout, type Flash } from './html.js';
import { userLabel } from './users.js';

/** A data table gets its own focusable scrolling region, so the page never scrolls sideways at large text sizes (WCAG reflow). */
const wrap = (label: string, table: string) => `<div class="tablewrap" role="region" aria-label="${esc(label)}" tabindex="0">${table}</div>`;

export interface PageUser { readonly label: string; readonly csrf: string; readonly canDecide: boolean; readonly canOwner: boolean; readonly canUpload: boolean }
const shell = (banner: string | null, user: PageUser | undefined, title: string, body: string, flash?: Flash) =>
  layout({ title, banner, body, ...(user ? { user: { label: user.label, csrf: user.csrf } } : {}), ...(flash ? { flash } : {}) });

export function signInPage(banner: string | null, roles: readonly { key: string; label: string }[], error?: string): string {
  const body = `<h1>Sign in (test)</h1>
<p>This is a test environment. There is no real sign-in yet: choose who you are testing as and enter the test secret you were given.</p>
<form method="post" action="/ui/signin">
<label class="field" for="who">Sign in as</label>
<select id="who" name="who">${roles.map((r) => `<option value="${esc(r.key)}">${esc(r.label)}</option>`).join('')}</select>
<label class="field" for="secret">Test secret</label>
<input id="secret" name="secret" type="password" autocomplete="off" required>
<p><button type="submit">Sign in</button></p>
</form>`;
  return shell(banner, undefined, 'Sign in', body, error ? { kind: 'error', text: error } : undefined);
}

export function messagePage(banner: string | null, user: PageUser | undefined, title: string, message: string): string {
  return shell(banner, user, title, `<h1>${esc(title)}</h1><p>${esc(message)}</p><p><a href="/ui/imports">Back to the imports</a></p>`);
}

const statusOf = (job: ImportJob, p: Progress) =>
  job.status === 'refused' ? '<span class="status refused"><span aria-hidden="true">✖</span> Refused</span>'
    : p.blockers > 0 ? `<span class="status refused"><span aria-hidden="true">✖</span> Cannot be released: ${p.blockers} blocker${p.blockers === 1 ? '' : 's'}</span>`
    : p.ready ? '<span class="status ready"><span aria-hidden="true">✔</span> Ready</span>'
      : `<span class="status open"><span aria-hidden="true">●</span> ${p.open.length} left to decide</span>`;

const uploadForm = (user: PageUser, maxMb: number | null): string => maxMb === null ? '' : user.canUpload
  ? `<h2 id="add">Add a ZIP</h2>
<form method="post" action="/ui/imports/upload" enctype="multipart/form-data">
<input type="hidden" name="_csrf" value="${esc(user.csrf)}">
<label class="field" for="zipfile">ZIP file of Word documents (up to ${maxMb} MB)</label>
<input type="file" id="zipfile" name="file" accept=".zip,application/zip,application/x-zip-compressed" required>
<p class="small">The ZIP is checked for safety first, then stored. Checking can take up to a minute for a large ZIP; keep this page open. A ZIP that is refused is recorded with the reasons, and its original is not kept.</p>
<p><button type="submit">Check and store</button></p>
</form>`
  : '<h2 id="add">Add a ZIP</h2><p class="small"><strong>Only an author or the clinical owner can add a ZIP.</strong></p>';

export function importsPage(banner: string | null, user: PageUser, rows: readonly { job: ImportJob; progress: Progress }[], flash?: Flash, maxUploadMb: number | null = null): string {
  const body = `<h1>Imports</h1>
${uploadForm(user, maxUploadMb)}
<h2>Stored imports</h2>
${rows.length === 0 ? '<p>Nothing has been stored yet. Store an upload with the test script, then it appears here.</p>' : `${wrap('Stored imports', `<table>
<caption>Stored imports, newest first</caption>
<thead><tr><th scope="col">Name</th><th scope="col">Stored</th><th scope="col">Status</th><th scope="col">Word files</th><th scope="col"><span class="small">Open</span></th></tr></thead>
<tbody>${rows.map(({ job, progress }) => `<tr><td>${disp(job.uploadName || '(no name)', 80)}</td><td>${esc(fmtTime(job.createdAt))}</td><td>${statusOf(job, progress)}</td><td>${job.report.documents?.length ?? 0}</td><td><a href="/ui/imports/${esc(job.id)}">Review<span class="small"> ${disp(job.uploadName || 'import', 40)}</span></a></td></tr>`).join('')}</tbody></table>`)}`}`;
  return shell(banner, user, 'Imports', body, flash);
}

// ---------------------------------------------------------------- the import page

interface Ctx { job: ImportJob; csrf: string; docs: readonly PackageAnalysis[]; n: { v: number } }
const id = (c: Ctx, tail: string) => `i${c.n.v}-${tail}`;
const radio = (c: Ctx, value: string, label: string, checked = false, extra = '') => {
  const i = id(c, `${value.replace(/[^a-z0-9]/gi, '-')}`);
  return `<div class="choice"><input type="radio" id="${i}" name="choice" value="${esc(value)}"${checked ? ' checked' : ''}><label for="${i}">${label}${extra}</label></div>`;
};
const docSelect = (c: Ctx, name: string, label: string, only?: readonly string[]) => {
  const groups = c.docs.map((p) => ({ name: p.name, paths: only ? p.documentPaths.filter((x) => only.includes(x)) : p.documentPaths })).filter((g) => g.paths.length > 0);
  return `<label class="field" for="${id(c, name)}">${label}</label><select id="${id(c, name)}" name="${name}"><option value="">Choose a document...</option>${groups.map((g) => `<optgroup label="${esc(g.name)}">${g.paths.map((x) => `<option value="${esc(x)}">${disp(baseName(x), 80)}</option>`).join('')}</optgroup>`).join('')}</select>`;
};
const form = (c: Ctx, kind: string, subject: string, inner: string) => `<form method="post" action="/ui/imports/${esc(c.job.id)}/decide">
<input type="hidden" name="_csrf" value="${esc(c.csrf)}"><input type="hidden" name="kind" value="${esc(kind)}"><input type="hidden" name="subject" value="${esc(subject)}">
${inner}
<label class="field" for="${id(c, 'note')}">Note (optional)</label><input type="text" id="${id(c, 'note')}" name="note" maxlength="500" autocomplete="off">
<p><button type="submit">Save this decision</button></p></form>`;
const locked = (text: string) => `<p class="small"><strong>${esc(text)}</strong> You can read this item but not decide it.</p>`;

function hubItem(c: Ctx, item: OpenItem, pk: PackageAnalysis | undefined, can: boolean): string {
  c.n.v++;
  if (!pk) return `<div class="item"><h3>${disp(item.label)}</h3></div>`;
  const proposed = pk.hub.hub;
  const inner = `<fieldset><legend>Which document is the main page of this package?</legend>
${proposed ? radio(c, 'proposed', `Yes, <span class="path">${disp(baseName(proposed), 100)}</span> is the main page`, true) : ''}
${radio(c, 'other', 'A different document:', !proposed)}
${docSelect(c, 'other_doc', 'Choose the main document', pk.documentPaths)}
${radio(c, 'library', 'None. This folder is a shared library and needs no main page')}
</fieldset>`;
  const runner = pk.hub.runnerUp ? `<p class="why">Runner-up: <span class="path">${disp(baseName(pk.hub.runnerUp.path), 100)}</span> (${pk.hub.runnerUp.links} links${pk.hub.margin !== null ? `, ${pk.hub.margin} fewer` : ''}).</p>` : '';
  return `<div class="item${can ? '' : ' locked'}" role="group" aria-labelledby="${id(c, 'h')}"><h3 id="${id(c, 'h')}">Main page of &ldquo;${disp(pk.name, 80)}&rdquo; (${pk.documents} documents)</h3>
<p class="why">${disp(pk.hub.reason, 400)}</p>${runner}
${can ? form(c, 'hub', pk.name, inner) : locked('Needs an author or the clinical owner.')}</div>`;
}

const cap = (t: string): string => (t ? t[0]!.toUpperCase() + t.slice(1) : t);
const decoded = (s: string) => { try { return decodeURIComponent(s); } catch { return s; } };
function linkItem(c: Ctx, item: OpenItem, f: LinkFinding | undefined, can: boolean): string {
  c.n.v++;
  if (!f) return `<div class="item"><h3>${disp(item.label)}</h3></div>`;
  const what = f.outcome === 'proposed' ? 'Is this the right document?' : f.outcome === 'ambiguous' ? 'Which document should this link open?' : 'This link points at a document that is not in the upload';
  const options = f.outcome === 'ambiguous' ? (f.candidates ?? []).map((cand, i) => radio(c, `candidate:${i}`, `<span class="path">${disp(baseName(cand), 100)}</span> <span class="small">in ${disp(folderOf(cand), 80)}</span>`)).join('') : '';
  const inner = `<fieldset><legend>What should this link open?</legend>
${f.outcome === 'proposed' ? radio(c, 'confirm', `Yes: <span class="path">${disp(baseName(f.to ?? ''), 100)}</span> <span class="small">in ${disp(folderOf(f.to ?? ''), 80)}</span>`, true) : ''}
${options}
${radio(c, 'other', 'A different document:')}
${docSelect(c, 'other_doc', 'Choose a document')}
${radio(c, 'placeholder', 'Not available yet. Declare it a placeholder:')}
<label class="field" for="${id(c, 'reason')}">Reason for the placeholder (required if you choose it)</label><input type="text" id="${id(c, 'reason')}" name="reason" maxlength="300" autocomplete="off">
</fieldset>`;
  return `<div class="item${can ? '' : ' locked'}" role="group" aria-labelledby="${id(c, 'h')}"><h3 id="${id(c, 'h')}">${esc(what)}</h3>
<p>In <span class="path">${disp(f.from, 140)}</span>${f.text ? `, the link &ldquo;${disp(f.text, 80)}&rdquo;` : ', a link'} is written as <span class="path">${disp(decoded(f.target), 160)}</span>.</p>
${f.outcome === 'proposed' ? `<p class="why">Matched by file name${f.basis === 'name in the same library' ? ' within the same library' : ''}.${f.note ? ` Note: ${disp(f.note, 120)}.` : ''}</p>` : ''}
${can ? form(c, 'link', linkSubject(f), inner) : locked('Needs an author or the clinical owner.')}</div>`;
}

function conflictItem(c: Ctx, item: OpenItem, s: SharedSection | undefined, can: boolean): string {
  c.n.v++;
  if (!s) return `<div class="item"><h3>${disp(item.label)}</h3></div>`;
  const vlabel = (i: number) => `Version ${i + 1}`;
  const baseIdx = s.variants ? s.versions.findIndex((v) => v.contentHash === s.variants!.baseHash) : -1;
  const table = wrap(`Versions of ${s.name.slice(0, 60)}`, `<table><caption>The versions of &ldquo;${disp(s.name, 80)}&rdquo;</caption><thead><tr><th scope="col">Version</th><th scope="col">Used in</th><th scope="col">Files</th><th scope="col">Fields</th></tr></thead><tbody>${s.versions.map((v, i) => `<tr><th scope="row">${vlabel(i)}${i === baseIdx ? ' (proposed base)' : ''}</th><td>${v.packages.map((p) => disp(p, 50)).join(', ')}</td><td>${v.files.length}</td><td>${v.fields}</td></tr>`).join('')}</tbody></table>`);
  const ext = s.variants ? `<p class="why">${disp(s.variants.basis, 300)}</p><ul>${s.variants.extensions.map((e) => `<li>${esc(vlabel(s.versions.findIndex((v) => v.contentHash === e.contentHash)))}: ${disp(e.description, 300)} (${e.usedIn.length} package${e.usedIn.length === 1 ? '' : 's'})</li>`).join('')}</ul>` : `<p class="why">${disp(s.note ?? '', 300)}</p>`;
  const names = s.variants ? `<fieldset><legend>Names for the extensions (used if you adopt the proposal or choose a base)</legend>${s.variants.extensions.map((e) => `<label class="field" for="${id(c, `x${e.contentHash.slice(0, 8)}`)}">${esc(vlabel(s.versions.findIndex((v) => v.contentHash === e.contentHash)))}</label><input type="text" id="${id(c, `x${e.contentHash.slice(0, 8)}`)}" name="extname:${esc(e.contentHash)}" value="${esc(e.suggestedName)}" maxlength="100" autocomplete="off">`).join('')}</fieldset>` : '';
  const inner = `${names}<fieldset><legend>What do you decide?</legend>
${s.variants ? radio(c, 'adopt', `Adopt the proposal: ${esc(vlabel(baseIdx))} is the base and the others become named extensions`, true) : ''}
${radio(c, 'base', 'Choose a different base version:', !s.variants)}
<label class="field" for="${id(c, 'base_hash')}">Base version</label><select id="${id(c, 'base_hash')}" name="base_hash">${s.versions.map((v, i) => `<option value="${esc(v.contentHash)}">${esc(vlabel(i))} (used in ${v.packages.length} package${v.packages.length === 1 ? '' : 's'})</option>`).join('')}</select>
${radio(c, 'separate', 'Keep all the versions as separate sections (no base)')}
</fieldset>`;
  return `<div class="item${can ? '' : ' locked'}" role="group" aria-labelledby="${id(c, 'h')}"><h3 id="${id(c, 'h')}">Section &ldquo;${disp(s.name, 80)}&rdquo; has ${s.versions.length} different versions</h3>
${table}${ext}${can ? form(c, 'conflict', conflictSubject(s), inner) : locked('Only the clinical owner decides section conflicts.')}</div>`;
}

function duplicateItem(c: Ctx, item: OpenItem, d: DuplicateGroup | undefined, can: boolean): string {
  c.n.v++;
  if (!d) return `<div class="item"><h3>${disp(item.label)}</h3></div>`;
  const inner = `<fieldset><legend>Are these the same section?</legend>
${radio(c, 'same', 'Yes, they are the same section. Keep the name:', true)}
<label class="field" for="${id(c, 'keep_name')}">Name to keep</label><select id="${id(c, 'keep_name')}" name="keep_name">${d.names.map((n) => { const f = d.files.find((x) => fileKey(x) === n); return `<option value="${esc(n)}">${disp(f ? baseName(f).replace(/\.docx$/i, '') : n, 80)}</option>`; }).join('')}</select>
${radio(c, 'different', 'No, they are different sections that happen to look alike')}
</fieldset>`;
  return `<div class="item${can ? '' : ' locked'}" role="group" aria-labelledby="${id(c, 'h')}"><h3 id="${id(c, 'h')}">These documents have identical content</h3>
<ul>${d.files.map((f) => `<li class="path">${disp(f, 140)}</li>`).join('')}</ul>
${can ? form(c, 'duplicate', d.contentHash, inner) : locked('Only the clinical owner decides this.')}</div>`;
}

const TYPE_LABEL: Record<CandidateType, string> = {
  scoring: 'Scores and scoring structures', criteria_list: 'Criteria lists with an outcome', threshold: 'Numbers and thresholds in questions', dose_regimen: 'Doses and regimens',
  formula: 'Formulas and worked examples', advice_in_option: 'Advice carried inside an option label', conditional: 'Conditional instructions',
  polarity_conflict: 'Yes/No meaning problems',
};
const numText = (n: { value: string; unit: string; comparator?: string }) => `${n.comparator ?? ''}${n.value}${n.unit ? ` ${n.unit}` : ''}`;

/** Issues that block release: shown first, because the document must be corrected and uploaded again. */
function blockersSection(cands: CandidateReport | undefined): string {
  const list = cands?.candidates.filter((c) => c.severity === 'blocker') ?? [];
  if (list.length === 0) return '';
  return `<h2 id="issues">Issues to fix before release (${list.length})</h2>
<div class="flash error" role="alert"><strong>Cannot be released.</strong> ${list.length === 1 ? 'This blocker' : 'These blockers'} cannot be decided on this screen: correct the document and upload the ZIP again.</div>
${list.map((c) => `<div class="item" role="group" aria-label="Blocker in ${disp(baseName(c.file), 60)}"><h3>${disp(baseName(c.file), 80)} <span class="small">in ${disp(folderOf(c.file), 60)}</span></h3>${c.issues.map((i) => `<p>${disp(i, 500)}</p>`).join('')}<p class="why">The text found:</p><p class="path">${disp(c.source, 400)}</p></div>`).join('')}`;
}

/** What the authors have said Yes means (the polarity line beside each Yes/No question, ZIP-10). */
function polaritySection(cands: CandidateReport | undefined): string {
  const p = cands?.polarity;
  if (!p) return '';
  if (p.yesNo === 0) return '<h2 id="polarity">What Yes means</h2><p>This upload has no Yes/No questions.</p>';
  const parts = [`${p.yesNo} Yes/No question${p.yesNo === 1 ? '' : 's'}.`];
  parts.push(p.withLine === 0 ? 'None has a polarity line beside it yet.' : `${p.withLine} ${p.withLine === 1 ? 'has' : 'have'} a polarity line beside ${p.withLine === 1 ? 'it' : 'them'} (${p.normal} normal, ${p.abnormal} abnormal${p.unstated ? `, ${p.unstated} that ${p.unstated === 1 ? 'does' : 'do'} not say which` : ''}).`);
  if (p.viaManifest) parts.push(`${p.viaManifest} ${p.viaManifest === 1 ? 'is' : 'are'} declared only in the manifest.`);
  if (p.undeclared) parts.push(`${p.undeclared} ${p.undeclared === 1 ? 'has' : 'have'} no declaration at all.`);
  if (p.orphans) parts.push(`${p.orphans} polarity line${p.orphans === 1 ? ' is' : 's are'} beside no Yes/No question.`);
  return `<h2 id="polarity">What Yes means</h2>
<p>${parts.map(esc).join(' ')}</p>
<p class="small">The author writes one line directly after each Yes/No question, starting &ldquo;Yes means normal:&rdquo; or &ldquo;Yes means abnormal:&rdquo;, so the form can show Normal or Abnormal and never an unlabelled Yes. A normal Yes that gives advice is a blocker.</p>`;
}

const warningsText = (c: CandidateReport): string => {
  if (!c.warnings) return '';
  const adv = c.counts.advice_in_option;
  const meaning = c.candidates.filter((x) => x.type === 'polarity_conflict' && x.severity === 'warning').length;
  const parts = [...(adv ? [`${adv} option label${adv === 1 ? '' : 's'} that carr${adv === 1 ? 'ies' : 'y'} advice`] : []), ...(meaning ? [`${meaning} Yes/No meaning problem${meaning === 1 ? '' : 's'}`] : [])];
  return ` ${c.warnings} warning${c.warnings === 1 ? '' : 's'}${parts.length ? `: ${parts.join(' and ')}` : ''}.`;
};

/** Everything the importer found that looks like a rule or a calculation. Listed only: nothing is approved and nothing is run. */
function candidatesSection(cands: CandidateReport | undefined): string {
  if (!cands) return '';
  const total = cands.candidates.length;
  if (total === 0) return '<h2 id="rules">Rules and calculations found</h2><p>None were found in the text.</p>';
  const rows = CANDIDATE_TYPES.filter((t) => cands.counts[t] > 0);
  const summary = wrap('Candidate rules by type', `<table><caption>What was found, by type</caption><thead><tr><th scope="col">Type</th><th scope="col">Found</th></tr></thead><tbody>${rows.map((t) => `<tr><th scope="row">${esc(TYPE_LABEL[t])}</th><td>${cands.counts[t]}</td></tr>`).join('')}</tbody></table>`);
  const details = rows.map((t) => {
    const items = cands.candidates.filter((c) => c.type === t);
    const shown = items.slice(0, 40);
    return `<details><summary>${esc(TYPE_LABEL[t])} (${items.length})</summary>${t === 'advice_in_option' ? `<p class="small">${cands.adviceOptionSets.total} different option set${cands.adviceOptionSets.total === 1 ? '' : 's'}; ${cands.adviceOptionSets.yesPeriod} of them ${cands.adviceOptionSets.yesPeriod === 1 ? 'uses' : 'use'} &ldquo;Yes.&rdquo; exactly. Each is a warning: advice should be separate from the answer.</p>` : ''}${wrap(`Candidates: ${TYPE_LABEL[t]}`, `<table><caption>${esc(TYPE_LABEL[t])}</caption><thead><tr><th scope="col">Document</th><th scope="col">Text found</th><th scope="col">Numbers</th></tr></thead><tbody>${shown.map((c) => `<tr><td>${disp(baseName(c.file), 60)}</td><td>${disp(c.source, 220)}</td><td>${c.numbers.slice(0, 6).map((n) => esc(numText(n))).join(', ')}</td></tr>`).join('')}</tbody></table>`)}${items.length > shown.length ? `<p class="small">And ${items.length - shown.length} more (the full list is in the stored report).</p>` : ''}</details>`;
  }).join('');
  return `<h2 id="rules">Rules and calculations found (${total})</h2>
<p><strong>Listed only.</strong> These were found in the text. None is approved and nothing is ever run. The clinical owner turns a candidate into a rule in a later step.${warningsText(cands)}${cands.truncated ? ' The list was cut at its limit.' : ''}</p>
${summary}${details}`;
}

const describeChoice = (d: Pick<ImportDecision, 'kind' | 'choice'>): string => {
  const ch = d.choice as Record<string, unknown>;
  switch (d.kind) {
    case 'hub': return ch['library'] === true ? 'Shared library, no main page' : `Main page: ${baseName(String(ch['hub']))}`;
    case 'link': return ch['placeholder'] === true ? `Placeholder: ${String(ch['reason'])}` : `Opens ${baseName(String(ch['to']))}`;
    case 'conflict': return ch['action'] === 'adopt_proposal' ? 'Adopted the proposal' : ch['action'] === 'choose_base' ? 'Chose a different base' : 'Kept the versions separate';
    case 'duplicate': return ch['same'] === true ? `The same section${ch['keepName'] ? ` (kept the name ${String(ch['keepName'])})` : ''}` : 'Different sections';
    case 'library': return `Declared a ${String(ch['kind'])}`;
  }
};

export function importPage(banner: string | null, user: PageUser, job: ImportJob, p: Progress, decisions: readonly ImportDecision[], flash?: Flash): string {
  const head = `<p><a href="/ui/imports">&larr; All imports</a></p><h1>${disp(job.uploadName || 'Import', 100)}</h1>
<p>Stored ${esc(fmtTime(job.createdAt))} by ${esc(userLabel(job.uploadedBy))}. The original ZIP ${job.objectStored ? 'is kept' : 'was not kept'}.</p><p>Status: ${statusOf(job, p)}</p>`;
  const a = job.report.analysis;
  if (job.status === 'refused' || !a) {
    const items = job.report.refusals.map((r) => `<li>${disp(r.message, 400)}</li>`).join('');
    return shell(banner, user, 'Refused import', `${head}<h2>Why it was refused</h2><ul>${items}</ul><p>Nothing can be decided on a refused import. Fix the problems and upload the ZIP again.</p>`, flash);
  }
  const c: Ctx = { job, csrf: user.csrf, docs: a.packages, n: { v: 0 } };
  const findings = new Map<string, LinkFinding>([...a.links.toConfirm, ...a.links.ambiguous, ...a.links.unresolved, ...a.links.placeholders].map((f) => [linkSubject(f), f]));
  const pk = new Map(a.packages.map((x) => [x.name, x]));
  const conflicts = new Map(a.library.conflicts.map((x) => [conflictSubject(x), x]));
  const dups = new Map(a.library.duplicates.map((x) => [x.contentHash, x]));
  const of = (kind: string) => p.open.filter((i) => i.kind === kind);
  const linkOf = (o: string) => p.open.filter((i) => i.kind === 'link' && findings.get(i.subject)?.outcome === o);

  const progressBar = `<div class="bar" id="progress"><progress max="${p.total}" value="${p.decided}" aria-label="Decisions made"></progress><span>${p.decided} of ${p.total} decided</span></div>`;
  let body = `${head}${blockersSection(a.candidates)}<h2 id="open-items">${p.ready ? 'Nothing left to decide' : p.open.length === 0 ? 'No decisions are left' : 'What is left to decide'}</h2>${progressBar}`;
  if (p.incomplete) body += '<p class="flash error" role="alert">This import has more links than can be listed here, so it cannot be finished from this screen.</p>';
  if (p.ready) body += '<p class="flash ok" role="status"><strong>Ready.</strong> Every hub, link, section conflict and duplicate has a decision.</p>';
  const section = (title: string, items: string[]) => (items.length ? `<h3 class="sect">${esc(title)} (${items.length})</h3>${items.join('')}` : '');
  body += section('Main pages to confirm', of('hub').map((i) => hubItem(c, i, pk.get(i.subject), user.canDecide)));
  body += section('Links proposed by name', linkOf('proposed').map((i) => linkItem(c, i, findings.get(i.subject), user.canDecide)));
  body += section('Links with several candidates', linkOf('ambiguous').map((i) => linkItem(c, i, findings.get(i.subject), user.canDecide)));
  body += section('Links to documents that are not in the upload', linkOf('unresolved').map((i) => linkItem(c, i, findings.get(i.subject), user.canDecide)));
  body += section('Sections with several versions', of('conflict').map((i) => conflictItem(c, i, conflicts.get(i.subject), user.canOwner)));
  body += section('Sections with identical content', of('duplicate').map((i) => duplicateItem(c, i, dups.get(i.subject), user.canOwner)));

  const cur = p.current;
  body += `<h2>Decided (${cur.length})</h2>${cur.length === 0 ? '<p>Nothing decided yet.</p>' : `<details><summary>Show the ${cur.length} decisions that stand</summary>${wrap('Decisions that stand', `<table><caption>Latest decision on each item</caption><thead><tr><th scope="col">About</th><th scope="col">Decision</th><th scope="col">By</th><th scope="col">When</th></tr></thead><tbody>${cur.map((d) => {
    const f = d.kind === 'link' ? findings.get(d.subject) : undefined;
    const about = d.kind === 'link' ? (f ? `Link in ${baseName(f.from)} to ${baseName(decoded(f.target))}` : 'A link') : d.kind === 'duplicate' ? 'Identical sections' : d.kind === 'conflict' ? `Section ${d.subject.split('|')[0]}` : `${d.kind === 'hub' ? 'Main page of' : 'Folder'} ${d.subject}`;
    return `<tr><td>${disp(about, 120)}</td><td>${disp(describeChoice(d), 200)}${d.note ? `<br><span class="small">Note: ${disp(d.note, 200)}</span>` : ''}</td><td>${esc(userLabel(d.decidedBy))}</td><td>${esc(fmtTime(d.decidedAt))}</td></tr>`;
  }).join('')}</tbody></table>`)}</details><p><a href="/ui/imports/${esc(job.id)}/history">The full history, including decisions that were changed</a></p>`}`;

  body += polaritySection(a.candidates) + candidatesSection(a.candidates);

  const info: string[] = [];
  const libs = a.packages.filter((x) => x.hub.rule === 'library');
  if (libs.length) info.push(`<li>Shared libraries needing no main page: ${libs.map((x) => disp(x.name, 50)).join(', ')}.</li>`);
  if (a.library.separateLibraries.length) info.push(`<li>Names used both as a drawing and as a form, kept apart: ${a.library.separateLibraries.map((x) => disp(x.name, 40)).join(', ')}.</li>`);
  if (a.library.reuse.length) info.push(`<li>Sections reused unchanged: ${a.library.reuse.map((x) => disp(x.name, 40)).join(', ')}.</li>`);
  if (a.setAside.length) info.push(`<li>Set aside, not imported: ${a.setAside.map((x) => disp(baseName(x.path), 60)).join(', ')}.</li>`);
  for (const x of a.packages) for (const m of x.manifestIssues) info.push(`<li>manifest.json in ${disp(x.name, 50)}: ${disp(m, 200)}</li>`);
  if (info.length) body += `<h2>For information</h2><ul>${info.join('')}</ul>`;
  return shell(banner, user, `Review ${job.uploadName || 'import'}`, body, flash);
}

export function historyPage(banner: string | null, user: PageUser, job: ImportJob, decisions: readonly ImportDecision[]): string {
  const rows = decisions.length === 0 ? '<p>No decisions have been recorded.</p>' : wrap('History of decisions', `<table><caption>Every decision, oldest first. The latest on each item is the one that stands.</caption><thead><tr><th scope="col">#</th><th scope="col">Kind</th><th scope="col">About</th><th scope="col">Decision</th><th scope="col">By</th><th scope="col">When</th></tr></thead><tbody>${decisions.map((d) => `<tr><td>${d.seq}</td><td>${esc(d.kind)}</td><td class="path">${disp(d.subject, 120)}</td><td>${disp(describeChoice(d), 200)}${d.note ? `<br><span class="small">Note: ${disp(d.note, 200)}</span>` : ''}</td><td>${esc(userLabel(d.decidedBy))}</td><td>${esc(fmtTime(d.decidedAt))}</td></tr>`).join('')}</tbody></table>`);
  return shell(banner, user, 'History', `<p><a href="/ui/imports/${esc(job.id)}">&larr; Back to the import</a></p><h1>History of decisions</h1><p>${disp(job.uploadName || 'Import', 100)}</p>${rows}`);
}
