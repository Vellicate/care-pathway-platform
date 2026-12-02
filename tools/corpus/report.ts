import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { DOCX_LIMITS, TEST_TIER_LIMITS, analyseUpload, parseDocx, readCentralDirectory, readEntryData, type AnalysedDocument } from '@care-pathway/zip-intake';

/**
 * What the importer finds in a set of Word files, in plain numbers. Reads a ZIP (not subject to the upload rules: this is
 * a reading aid for the owner, not an import). Nothing is stored or changed.
 *   npm run corpus -- "C:\path\to\files.zip"
 */
const file = process.argv.slice(2).find((a) => !a.startsWith('--'));
if (!file) { console.error('Usage: npm run corpus -- <path to a .zip file>'); process.exit(2); }
if (!existsSync(file)) { console.error(`File not found: ${file}`); process.exit(2); }
const zip = readFileSync(file);
const entries = readCentralDirectory(zip, 5000).filter((e) => !e.isDirectory && e.name.replace(/\\/g, '/').toLowerCase().endsWith('.docx') && !(e.name.split('/').pop() ?? '').startsWith('~$'));

const seen = new Set<string>();
const tot = { docs: 0, paragraphs: 0, words: 0, dropdowns: 0, laterality: 0, placeholders: 0, textFields: 0, checkboxes: 0, relative: 0, absolute: 0, external: 0, anchor: 0, images: 0, tables: 0, ink: 0 };
const optionSets = new Set<string>(); const imageHashes = new Set<string>();
const refused: string[] = []; let issues = 0; let emptyLabels = 0; let duplicateFiles = 0;
const forAnalysis: AnalysedDocument[] = [];
for (const e of entries) {
  const data = readEntryData(zip, e, Math.max(TEST_TIER_LIMITS.maxSingleFileBytes, DOCX_LIMITS.maxEntryBytes));
  const sha = createHash('sha256').update(data).digest('hex');
  const repeat = seen.has(sha);
  if (repeat) duplicateFiles++;
  seen.add(sha);
  const r = parseDocx(data, e.name);
  if (r.document) forAnalysis.push({ path: e.name.replace(/\\/g, '/'), elements: r.document.elements });
  if (repeat) continue;
  if (!r.document) { refused.push(`${e.name}: ${r.problems.map((p) => p.message).join(' ')}`); continue; }
  const d = r.document; const s = d.stats;
  tot.docs++; tot.paragraphs += s.paragraphs; tot.words += s.words; tot.dropdowns += s.dropdowns; tot.laterality += s.lateralitySelectors; tot.placeholders += s.placeholdersStripped;
  tot.textFields += s.textFields; tot.checkboxes += s.checkboxes; tot.relative += s.links.relative; tot.absolute += s.links.absolute; tot.external += s.links.external; tot.anchor += s.links.anchor;
  tot.images += s.images; tot.tables += s.tables; tot.ink += s.inkAnnotations; issues += d.issues.length;
  for (const el of d.elements) {
    if (el.type === 'dropdown' || el.type === 'laterality') { optionSets.add(JSON.stringify(el.options)); if (!el.label) emptyLabels++; }
    if (el.type === 'text_field' && !el.label) emptyLabels++;
    if (el.type === 'image' && el.hash) imageHashes.add(el.hash);
  }
}

console.log('');
console.log(`File: ${file}`);
console.log(`Word files: ${entries.length}; distinct by bytes: ${seen.size}; byte-identical repeats skipped: ${duplicateFiles}; refused: ${refused.length}`);
console.log('');
console.log('WHAT THE IMPORTER FINDS (distinct files)');
console.log(`  Documents read:            ${tot.docs}`);
console.log(`  Paragraphs / words:        ${tot.paragraphs} / ${tot.words}`);
console.log(`  Dropdowns:                 ${tot.dropdowns + tot.laterality}  (of which laterality selectors: ${tot.laterality}; "Select:" placeholders stripped: ${tot.placeholders})`);
console.log(`  Distinct option sets:      ${optionSets.size}`);
console.log(`  Text fields / checkboxes:  ${tot.textFields} / ${tot.checkboxes}`);
console.log(`  Links:                     relative ${tot.relative}, absolute (local paths) ${tot.absolute}, anchors ${tot.anchor}, web references ${tot.external}`);
console.log(`  Pictures:                  ${tot.images} occurrences, ${imageHashes.size} distinct; ink annotations: ${tot.ink}`);
console.log(`  Tables:                    ${tot.tables}`);
console.log(`  Fields without a label:    ${emptyLabels}`);
console.log(`  Reader issues:             ${issues}`);
console.log('');
if (refused.length) { console.log(''); console.log(`REFUSED (${refused.length})`); refused.slice(0, 10).forEach((r, i) => console.log(`  ${i + 1}. ${r}`)); }

const uploadName = (file.split(/[\\/]/).pop() ?? 'upload').replace(/\.zip$/i, '');
const a = analyseUpload(forAnalysis, { uploadName });
const c = a.links.counts;
const short = (p: string) => p.split('/').pop() ?? p;
console.log('');
console.log(`HUBS (one proposal per folder; ${a.hubsNeedingConfirmation} of ${a.packages.length} need the author to confirm)`);
for (const pk of a.packages.filter((x) => x.documents > 1)) {
  const h = pk.hub;
  console.log(`  ${h.needsConfirmation ? 'CONFIRM ' : 'ok      '}${pk.name.slice(0, 44).padEnd(45)} -> ${(h.hub ? short(h.hub) : h.rule === 'library' ? '(shared library, no hub)' : '(none)').slice(0, 34).padEnd(35)} ${h.rule === 'most_links' ? `most links: ${h.winner?.links}, next ${h.runnerUp?.links}` : h.rule}`);
}
const singles = a.packages.filter((x) => x.documents === 1).length;
if (singles) console.log(`  (${singles} folder(s) with a single document: that document is the hub)`);
if (a.setAside.length) console.log(`  Set aside, not imported: ${a.setAside.map((x) => short(x.path)).join(', ')} (links to it open the app's pathway list)`);
console.log('');
console.log(`LINKS (${a.links.total} in the imported files; none followed)`);
console.log(`  Resolve inside the upload:      ${c.resolved}`);
console.log(`  Proposed by name, to confirm:   ${c.proposed}`);
console.log(`  Several candidates, author picks: ${c.ambiguous}${a.links.ambiguousNames.length ? `  (${a.links.ambiguousNames.map((x) => x.name.replace(/\.docx$/i, '')).join(', ')})` : ''}`);
console.log(`  No match anywhere:              ${c.unresolved}  (${a.links.unresolvedNames.length} distinct documents: candidates for declared placeholders)`);
console.log(`  Navigation to the pathway list: ${c.navigation}; web references: ${c.reference}; anchors ok/broken: ${c.anchor_ok}/${c.anchor_missing}`);
a.links.unresolvedNames.slice(0, 25).forEach((u) => console.log(`    - ${u.name} (${u.links})`));

const lib = a.library;
const pk = (n: number) => `${n} package${n === 1 ? '' : 's'}`;
console.log('');
console.log('SHARED SECTIONS (proposals only; nothing is merged or chosen for you)');
console.log(`  Reused unchanged: ${lib.reuse.length}${lib.reuse.length ? '  (' + lib.reuse.map((r) => `${r.name} in ${pk(r.versions[0]!.packages.length)}`).join('; ') + ')' : ''}`);
console.log(`  Conflicts (same name and kind, different content; the owner decides): ${lib.conflicts.length}`);
for (const c of lib.conflicts) {
  console.log(`    ${c.name} (${c.kind}): ${c.versions.length} versions` + (c.variants ? ` -- base used in ${pk(c.variants.baseUsedIn.length)}` : ''));
  for (const e of c.variants?.extensions ?? []) console.log(`        ${e.containsBase ? 'extension' : 'variant  '} "${e.suggestedName.slice(0, 28)}": ${e.description.slice(0, 110)} (${pk(e.usedIn.length)})`);
  if (c.note) console.log(`        ${c.note}`);
}
console.log(`  Separate libraries (the same name as a drawing and as a form): ${lib.separateLibraries.length}${lib.separateLibraries.length ? '  (' + lib.separateLibraries.map((x) => x.name).join(', ') + ')' : ''}`);
console.log(`  Duplicates under different names (to confirm): ${lib.duplicates.length} group(s)`);
lib.duplicates.slice(0, 8).forEach((d) => console.log(`    - ${d.files.map((f) => short(f).replace(/\.docx$/i, '')).join('  =  ')}`));

const cd = a.candidates;
const TL: Record<string, string> = { scoring: 'Scores and scoring structures', criteria_list: 'Criteria lists with an outcome', threshold: 'Numbers and thresholds in questions', dose_regimen: 'Doses and regimens', formula: 'Formulas and worked examples', advice_in_option: 'Advice inside an option label', conditional: 'Conditional instructions' };
console.log('');
console.log(`CANDIDATE RULES (listed only; nothing is approved or run): ${cd.candidates.length} found`);
for (const t of Object.keys(TL)) { const list = cd.candidates.filter((c) => c.type === t); console.log(`  ${TL[t]!.padEnd(38)} ${String(list.length).padStart(4)}  in ${new Set(list.map((c) => c.file)).size} document(s)`); }
console.log(`  Advice inside a "Yes" label: ${cd.adviceOptionSets.total} different option sets (${cd.adviceOptionSets.yesPeriod} use "Yes." exactly); the design expects 44`);
console.log(`  BLOCKERS: ${cd.blockers}${cd.blockers ? '' : ' (none)'}`);
cd.candidates.filter((c) => c.severity === 'blocker').forEach((c) => console.log(`    - ${c.file}: ${c.issues[0]}`));
console.log('\nNothing was stored or changed.');
