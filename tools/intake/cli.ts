import { existsSync, readFileSync, statSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { PRODUCTION_LIMITS, TEST_TIER_LIMITS, intakeInSandbox, runIntake, type IntakeReport } from '@care-pathway/zip-intake';

/**
 * Check a ZIP the way the importer would, and explain the result in plain words. Nothing is stored or changed.
 *   npm run intake -- "C:\path\to\package.zip" [--limits production]
 * It uses the sandboxed worker when it has been built (npm run build); otherwise it checks in this process and says so.
 */
const args = process.argv.slice(2);
const file = args.find((a) => !a.startsWith('--') && a !== 'production' && a !== 'test');
const limitsName = args.includes('--limits') ? args[args.indexOf('--limits') + 1] : 'test';
if (!file) { console.error('Usage: npm run intake -- <path to a .zip file> [--limits test|production]'); process.exit(2); }
if (!existsSync(file)) { console.error(`File not found: ${file}`); process.exit(2); }
const limits = limitsName === 'production' ? PRODUCTION_LIMITS : TEST_TIER_LIMITS;
const zip = readFileSync(file);
const worker = resolve(join('apps', 'api', 'dist', 'intake-worker.mjs'));

let report: IntakeReport;
let how: string;
if (existsSync(worker)) {
  const uploadName = (file.split(/[\\/]/).pop() ?? '').replace(/\.zip$/i, '');
  const out = await intakeInSandbox(zip, limits, { workerPath: worker, isolateNetwork: true }, uploadName);
  report = out.report;
  how = `checked in a sandboxed process (${out.sandbox.networkIsolated ? 'no network' : 'network not isolated on this computer'}, ${out.sandbox.durationMs} ms)`;
} else {
  report = runIntake(zip, limits, undefined);
  how = 'checked in this process (run "npm run build" first to use the sandboxed checker)';
}

const mb = (n: number) => (n / 1048576).toFixed(1);
console.log('');
console.log(`File:     ${file}  (${mb(statSync(file).size)} MB)`);
console.log(`SHA-256:  ${report.sha256}`);
console.log(`Limits:   ${limitsName}   (${how})`);
console.log(`Contents: ${report.counts.entries} entries, ${report.counts.files} files; ${report.counts.accepted} would be imported, ${report.counts.ignored} ignored`);
console.log('');
if (report.accepted) console.log('RESULT: ACCEPTED. This upload passes the safety checks.');
if (report.accepted && report.documents && report.documents.length > 0) {
  const t = report.documents.reduce((a, d) => ({ dd: a.dd + d.stats.dropdowns + d.stats.lateralitySelectors, tf: a.tf + d.stats.textFields, links: a.links + d.stats.links.relative + d.stats.links.absolute + d.stats.links.anchor + d.stats.links.external, img: a.img + d.stats.images }), { dd: 0, tf: 0, links: 0, img: 0 });
  console.log(`          The ${report.documents.length} Word file(s) were read: ${t.dd} dropdowns, ${t.tf} text fields, ${t.links} links, ${t.img} pictures.`);
}
else console.log(`RESULT: REFUSED. ${report.refusals.length} problem(s) to fix before this can be imported.`);
const list = (title: string, items: { message: string }[]) => {
  if (items.length === 0) return;
  console.log(`\n${title} (${items.length})`);
  items.slice(0, 40).forEach((i, n) => console.log(`  ${n + 1}. ${i.message}`));
  if (items.length > 40) console.log(`  ... and ${items.length - 40} more`);
};
if (report.accepted && report.analysis) {
  const a = report.analysis; const c = a.links.counts;
  console.log(`\nHUBS: ${a.packages.length} package(s); ${a.hubsNeedingConfirmation} need you to confirm the proposed hub`);
  for (const pk of a.packages) console.log(`  ${pk.hub.needsConfirmation ? 'CONFIRM ' : 'ok      '}${pk.name.slice(0, 40).padEnd(41)} -> ${(pk.hub.hub ?? (pk.hub.rule === 'library' ? '(shared library, no hub)' : '(none)')).split('/').pop()}${pk.hub.needsConfirmation ? `   (${pk.hub.reason})` : ''}`.slice(0, 230));
  const l = a.library;
  console.log(`SHARED SECTIONS: ${l.reuse.length} reused unchanged, ${l.conflicts.length} conflicts (same name, different content), ${l.separateLibraries.length} drawing-versus-form names kept apart, ${l.duplicates.length} duplicate group(s) under different names`);
  const cd = a.candidates;
  if (cd) {
    console.log(`CANDIDATE RULES: ${cd.candidates.length} found and listed only (nothing approved or run); ${cd.blockers} blocker(s), ${cd.warnings} warning(s)`);
    cd.candidates.filter((c) => c.severity === 'blocker').forEach((c) => console.log(`  BLOCKER in ${c.file.split('/').pop()}: ${c.issues[0]}`));
  }
  console.log(`LINKS: ${a.links.total} in total, none followed: ${c.resolved} resolve inside the upload, ${c.proposed} proposed by name (you confirm), ${c.ambiguous} with several candidates, ${c.unresolved} with no match${c.placeholder ? `, ${c.placeholder} declared placeholders` : ''}; ${c.navigation} go to the pathway list, ${c.reference} are web references`);
}
list('PROBLEMS TO FIX', report.refusals);
list('IGNORED', report.ignored);
list('NOTES', report.notes);
if (report.accepted) {
  console.log(`\nFILES THAT WOULD BE IMPORTED (${report.files.length})`);
  report.files.slice(0, 60).forEach((f) => console.log(`  ${f.safe}  (${(f.size / 1024).toFixed(0)} KB)  ${(f.sha256 ?? '').slice(0, 12)}`));
}
console.log('\nNothing was stored or changed.');
process.exit(report.accepted ? 0 : 1);
