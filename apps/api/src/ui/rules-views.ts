import { describeRule, totalRange, type RuleRecord, type RuleState, type ScoreDefinition } from '@care-pathway/rules';
import { disp, esc, fmtTime, type Flash } from './html.js';
import { userLabel } from './users.js';
import { shell, wrap, type PageUser } from './views.js';

const STATE: Record<RuleState, { cls: 'ready' | 'open' | 'refused'; mark: string; text: string }> = {
  draft: { cls: 'open', mark: '◐', text: 'Draft: not ready for review' },
  ready: { cls: 'ready', mark: '●', text: 'Ready for a second reviewer' },
  changes_requested: { cls: 'refused', mark: '✖', text: 'Changes requested' },
  approved: { cls: 'ready', mark: '✔', text: 'Approved' },
};
const stateHtml = (s: RuleState) => `<span class="status ${STATE[s].cls}"><span aria-hidden="true">${STATE[s].mark}</span> ${esc(STATE[s].text)}</span>`;
const BANDS = 6;
const POPS: [string, string][] = [['adult', 'Adult'], ['child', 'Child'], ['pregnancy', 'Pregnancy'], ['mixed', 'Mixed (more than one)'], ['not_applicable', 'Not applicable']];

export function rulesListPage(banner: string | null, user: PageUser, rules: readonly RuleRecord[], flash?: Flash): string {
  const rows = rules.map((rec) => {
    const st = describeRule(rec);
    return `<tr><th scope="row"><a href="/ui/rules/${esc(rec.id)}">${disp(rec.name, 80)}</a></th><td>${stateHtml(st.state)}</td><td>${st.latest.version}</td><td>${st.approved ? `Version ${st.approved.version}` : 'None yet'}</td><td>${esc(fmtTime(st.latest.createdAt))}</td></tr>`;
  }).join('');
  const body = `<h1>Rules</h1>
<p>A rule is a score built from questions the clinical owner reviewed as needing a rule. It is plain data, never code. Nothing is used until it has been checked against the owner&rsquo;s own golden cases and approved by a second reviewer.</p>
${user.canEditRules ? '<p><a class="button" href="/ui/rules/new">Start a rule</a></p>' : '<p class="small"><strong>Only the clinical owner starts or changes a rule.</strong> You can read them all.</p>'}
${rules.length === 0 ? '<p>There are no rules yet.</p>' : wrap('Rules', `<table><caption>All rules, newest first</caption><thead><tr><th scope="col">Name</th><th scope="col">State</th><th scope="col">Latest version</th><th scope="col">In use</th><th scope="col">Last change</th></tr></thead><tbody>${rows}</tbody></table>`)}`;
  return shell(banner, user, 'Rules', body, flash);
}

export interface EligibleGroup { readonly id: string; readonly question: string; readonly options: readonly string[]; readonly population: string }
export interface RuleSource { readonly jobId: string; readonly jobName: string; readonly groups: readonly EligibleGroup[] }

export function newRulePage(banner: string | null, user: PageUser, sources: readonly RuleSource[], selected: RuleSource | null, values?: URLSearchParams, flash?: Flash): string {
  const back = '<p><a href="/ui/rules">&larr; All rules</a></p><h1>Start a rule</h1>';
  if (!selected) {
    const list = sources.length === 0
      ? '<p>There is nothing to start a rule from yet. A rule starts from a scored question that the clinical owner has reviewed as <em>needs to become a rule</em>, on the review page of an import.</p>'
      : `<p>Choose the import to start from.</p><ul>${sources.map((s) => `<li><a href="/ui/rules/new?import=${esc(s.jobId)}">${disp(s.jobName, 80)}</a>: ${s.groups.length} scored question${s.groups.length === 1 ? '' : 's'} reviewed as needing a rule</li>`).join('')}</ul>`;
    return shell(banner, user, 'Start a rule', back + list, flash);
  }
  const picked = new Set(values?.getAll('candidate') ?? []);
  const pop = values?.get('population') ?? (new Set(selected.groups.map((g) => g.population)).size === 1 ? selected.groups[0]!.population : '');
  const boxes = selected.groups.map((g) => `<div class="choice"><input type="checkbox" id="c-${esc(g.id)}" name="candidate" value="${esc(g.id)}"${picked.has(g.id) ? ' checked' : ''}><label for="c-${esc(g.id)}"><strong>${disp(g.question, 100)}</strong><br><span class="small">${g.options.map((o) => disp(o, 60)).join(' &middot; ')}</span></label></div>`).join('');
  const body = `${back}<p>From <strong>${disp(selected.jobName, 80)}</strong>. Tick the questions that make up the score, in the order they should appear. The options and points come from the document and cannot be changed here: if one is wrong, correct the document and upload it again.</p>
<form method="post" action="/ui/rules/new">
<input type="hidden" name="_csrf" value="${esc(user.csrf)}"><input type="hidden" name="import" value="${esc(selected.jobId)}">
<label class="field" for="rname">Name of the rule</label><input type="text" id="rname" name="name" maxlength="120" required autocomplete="off" value="${esc(values?.get('name') ?? '')}">
<label class="field" for="rpop">Population</label><select id="rpop" name="population" required><option value="">Choose...</option>${POPS.map(([k, t]) => `<option value="${k}"${pop === k ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>
<fieldset><legend>Questions in the score</legend>${boxes}</fieldset>
<p><button type="submit">Start the rule</button></p></form>`;
  return shell(banner, user, 'Start a rule', body, flash);
}

const intVal = (values: URLSearchParams | undefined, name: string, stored: string) => esc(values?.get(name) ?? stored);

function scoreSection(rec: RuleRecord, def: ScoreDefinition, user: PageUser, canEdit: boolean, values?: URLSearchParams): string {
  const range = totalRange(def);
  const comps = def.components.map((c, i) => {
    const rows = c.options.map((o, j) => canEdit
      ? `<tr><th scope="row"><label for="p-${i}-${j}">${disp(o.label, 120)}</label></th><td><input type="number" id="p-${i}-${j}" name="p_${i}_${j}" min="-50" max="50" step="1" inputmode="numeric" value="${intVal(values, `p_${i}_${j}`, o.points === null ? '' : String(o.points))}"></td><td><input type="checkbox" id="x-${i}-${j}" name="x_${i}_${j}" value="on"${(values ? values.get(`x_${i}_${j}`) === 'on' : o.excluded === true) ? ' checked' : ''}><label for="x-${i}-${j}"><span class="sr">${disp(o.label, 60)}: </span>Not an answer</label></td></tr>`
      : `<tr><th scope="row">${disp(o.label, 120)}</th><td>${o.excluded ? '&ndash;' : o.points === null ? '<span class="status open">not set</span>' : o.points}</td><td>${o.excluded ? 'Not an answer (a prompt in the list)' : ''}</td></tr>`).join('');
    const name = canEdit ? `<label class="field" for="cl-${i}">Name of question ${i + 1}</label><input type="text" id="cl-${i}" name="c_${i}_label" maxlength="200" autocomplete="off" value="${intVal(values, `c_${i}_label`, c.label)}">` : '';
    return `<h3>${disp(c.label, 120)}${def.components.length > 1 ? ` <span class="small">(question ${i + 1})</span>` : ''}</h3>${name}${wrap(`Points for question ${i + 1}: ${c.label}`, `<table><caption>Points for each answer to question ${i + 1}, &ldquo;${disp(c.label, 80)}&rdquo;</caption><thead><tr><th scope="col">Answer (from the document)</th><th scope="col">Points</th><th scope="col">${canEdit ? 'Is it an answer?' : 'Note'}</th></tr></thead><tbody>${rows}</tbody></table>`)}`;
  }).join('');
  const rangeText = range ? `<p>The lowest possible total is <strong>${range.min}</strong> and the highest is <strong>${range.max}</strong>.</p>` : '<p>The possible totals are not known until every answer has points.</p>';
  const bandRows = Array.from({ length: BANDS }, (_, i) => {
    const b = def.bands[i];
    return canEdit
      ? `<tr><td><label class="sr" for="b${i + 1}l">Name of band ${i + 1}</label><input type="text" id="b${i + 1}l" name="b${i + 1}_label" maxlength="200" autocomplete="off" value="${intVal(values, `b${i + 1}_label`, b?.label ?? '')}"></td><td><label class="sr" for="b${i + 1}f">Band ${i + 1} from</label><input type="number" id="b${i + 1}f" name="b${i + 1}_from" step="1" inputmode="numeric" value="${intVal(values, `b${i + 1}_from`, b ? String(b.from) : '')}"></td><td><label class="sr" for="b${i + 1}t">Band ${i + 1} to</label><input type="number" id="b${i + 1}t" name="b${i + 1}_to" step="1" inputmode="numeric" value="${intVal(values, `b${i + 1}_to`, b ? String(b.to) : '')}"></td></tr>`
      : b ? `<tr><td>${disp(b.label, 120)}</td><td>${b.from}</td><td>${b.to}</td></tr>` : '';
  }).join('');
  const bands = `<h3>What a total means (bands)</h3>${canEdit ? '<p class="small">Optional. If you give bands they must cover every possible total with no gap and no overlap. Leave a row empty if you do not need it.</p>' : def.bands.length === 0 ? '<p>No bands: the rule gives a total only.</p>' : ''}${canEdit || def.bands.length ? wrap('Bands', `<table><caption>Bands</caption><thead><tr><th scope="col">Name</th><th scope="col">From</th><th scope="col">To</th></tr></thead><tbody>${bandRows}</tbody></table>`) : ''}`;
  if (!canEdit) return `<h2 id="score">The score</h2>${comps}${rangeText}${bands}<p>Population: <strong>${esc(POPS.find(([k]) => k === def.population)?.[1] ?? def.population)}</strong>.</p>`;
  const pop = values?.get('population') ?? def.population;
  return `<h2 id="score">The score</h2>
<form method="post" action="/ui/rules/${esc(rec.id)}/save">
<input type="hidden" name="_csrf" value="${esc(user.csrf)}">
<p>The answers come from the document and cannot be changed here. You set the points, tick &ldquo;Not an answer&rdquo; for an entry that is only a prompt (such as the first line of a list), give each question a clear name, and set the bands and the population. Each save is a new version, and an approval belongs to one version only.</p>
${comps}${rangeText}${bands}
<label class="field" for="rpop">Population</label><select id="rpop" name="population">${POPS.map(([k, t]) => `<option value="${k}"${pop === k ? ' selected' : ''}>${esc(t)}</option>`).join('')}</select>
<label class="field" for="rnote">Note on this change (optional)</label><input type="text" id="rnote" name="note" maxlength="500" autocomplete="off" value="${esc(values?.get('note') ?? '')}">
<p><button type="submit">Save points and bands as a new version</button></p></form>`;
}

function goldenSection(rec: RuleRecord, user: PageUser, canEdit: boolean, values?: URLSearchParams): string {
  const st = describeRule(rec); const def = st.latest.definition; const golden = st.latest.golden;
  const answerText = (a: Record<string, string>) => def.components.map((c) => `${disp(c.label, 60)}: ${disp(c.options.find((o) => o.id === a[c.id])?.label ?? '?', 60)}`).join('<br>');
  const rows = golden.map((g) => {
    const r = st.golden.find((x) => x.case.id === g.id);
    const result = r?.pass ? '<span class="status ready"><span aria-hidden="true">✔</span> Passes</span>' : `<span class="status refused"><span aria-hidden="true">✖</span> Fails</span><br><span class="small">${disp(r?.reason ?? '', 200)}</span>`;
    const remove = canEdit ? `<td><form method="post" action="/ui/rules/${esc(rec.id)}/remove"><input type="hidden" name="_csrf" value="${esc(user.csrf)}"><input type="hidden" name="case" value="${esc(g.id)}"><button type="submit" class="link" aria-label="Remove the case ${esc(g.label)}">Remove</button></form></td>` : '';
    return `<tr><th scope="row">${disp(g.label, 80)}</th><td>${answerText(g.answers)}</td><td>${g.expectedTotal}</td><td>${g.expectedBand ? disp(def.bands.find((b) => b.id === g.expectedBand)?.label ?? '?', 60) : 'None'}</td><td>${result}</td>${remove}</tr>`;
  }).join('');
  const table = golden.length === 0 ? '<p>There are no golden cases yet.</p>' : wrap('Golden cases', `<table><caption>Golden cases for the newest version</caption><thead><tr><th scope="col">Case</th><th scope="col">Answers</th><th scope="col">Expected total</th><th scope="col">Expected band</th><th scope="col">Result</th>${canEdit ? '<th scope="col"><span class="sr">Remove</span></th>' : ''}</tr></thead><tbody>${rows}</tbody></table>`);
  const form = canEdit ? `<h3>Add a golden case</h3>
<p class="small">Write down what you know the answer should be for these answers. The check then compares it with what the rule works out, so do not copy it from the rule.</p>
<form method="post" action="/ui/rules/${esc(rec.id)}/golden">
<input type="hidden" name="_csrf" value="${esc(user.csrf)}">
<label class="field" for="glabel">Short name for the case</label><input type="text" id="glabel" name="label" maxlength="120" autocomplete="off" value="${esc(values?.get('label') ?? '')}">
${def.components.map((c, i) => `<label class="field" for="ga${i}">${disp(c.label, 100)}</label><select id="ga${i}" name="a_${i}"><option value="">Choose...</option>${c.options.filter((o) => !o.excluded).map((o) => `<option value="${esc(o.id)}"${values?.get(`a_${i}`) === o.id ? ' selected' : ''}>${disp(o.label, 100)}</option>`).join('')}</select>`).join('')}
<label class="field" for="gtotal">The total you expect</label><input type="number" id="gtotal" name="expectedTotal" step="1" inputmode="numeric" value="${esc(values?.get('expectedTotal') ?? '')}">
<label class="field" for="gband">The band you expect</label><select id="gband" name="expectedBand"><option value="">No band</option>${def.bands.map((b) => `<option value="${esc(b.id)}"${values?.get('expectedBand') === b.id ? ' selected' : ''}>${disp(b.label, 80)}</option>`).join('')}</select>
<p><button type="submit">Add this case as a new version</button></p></form>` : '';
  return `<h2 id="golden">Golden cases</h2><p>The rule is checked against these every time it changes. They must reach the lowest and highest possible total and every band, and every one must pass.</p>${table}${form}`;
}

export function rulePage(banner: string | null, user: PageUser, rec: RuleRecord, values?: URLSearchParams, flash?: Flash): string {
  const st = describeRule(rec); const def = st.latest.definition; const canEdit = user.canEditRules;
  const left = st.state === 'draft'
    ? `<h2 id="left">What is left before this can be reviewed</h2><ul>${st.problems.map((p) => `<li>${disp(p, 300)}</li>`).join('')}</ul>`
    : st.state === 'ready' ? '<h2 id="left">Nothing is left</h2><p>This version is complete and every golden case passes. It is waiting for a second reviewer, who cannot be the person who wrote it.</p>'
    : st.state === 'changes_requested' ? `<h2 id="left">A reviewer asked for changes</h2><p>${disp(st.review?.note ?? '', 500)}</p><p class="small">By ${esc(userLabel(st.review?.reviewedBy ?? ''))} on ${esc(fmtTime(st.review?.createdAt ?? ''))}. Save a new version to answer it.</p>`
    : `<h2 id="left">Approved</h2><p>This version was approved by ${esc(userLabel(st.review?.reviewedBy ?? ''))} on ${esc(fmtTime(st.review?.createdAt ?? ''))}.</p>`;
  const inUse = st.approved ? `Version ${st.approved.version} is the approved version in use.` : 'No version is approved yet, so nothing can use this rule.';
  const hist = wrap('Versions', `<table><caption>Versions</caption><thead><tr><th scope="col">Version</th><th scope="col">Saved by</th><th scope="col">When</th><th scope="col">Note</th></tr></thead><tbody>${[...rec.versions].reverse().map((v) => `<tr><th scope="row">${v.version}</th><td>${esc(userLabel(v.authoredBy))}</td><td>${esc(fmtTime(v.createdAt))}</td><td>${disp(v.note, 200)}</td></tr>`).join('')}</tbody></table>`);
  const revs = rec.reviews.length === 0 ? '<p>No one has reviewed this rule yet.</p>' : wrap('Reviews', `<table><caption>Reviews</caption><thead><tr><th scope="col">Version</th><th scope="col">Decision</th><th scope="col">By</th><th scope="col">When</th><th scope="col">Note</th></tr></thead><tbody>${[...rec.reviews].reverse().map((r) => `<tr><th scope="row">${r.version}</th><td>${r.decision === 'approve' ? 'Approved' : 'Changes requested'}</td><td>${esc(userLabel(r.reviewedBy))}</td><td>${esc(fmtTime(r.createdAt))}</td><td>${disp(r.note, 200)}</td></tr>`).join('')}</tbody></table>`);
  const body = `<p><a href="/ui/rules">&larr; All rules</a></p><h1>${disp(rec.name, 100)}</h1>
<p>${stateHtml(st.state)} &middot; Newest version: ${st.latest.version}. ${esc(inUse)}</p>
${canEdit ? '' : '<p class="small"><strong>Only the clinical owner changes a rule.</strong> You can read everything here.</p>'}
${left}${scoreSection(rec, def, user, canEdit, values)}${goldenSection(rec, user, canEdit, values)}
<h2 id="history">History</h2>${hist}<h3>Reviews</h3>${revs}
<p class="small">Reviewing a rule and the test calculator are not on this screen yet.</p>`;
  return shell(banner, user, rec.name, body, flash);
}
