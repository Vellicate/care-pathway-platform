import { scanRepo } from './scan.js';

const findings = scanRepo(process.cwd());
if (findings.length === 0) {
  console.log('synthetic-scan: OK (no real-looking identifiers, contacts or secrets found)');
} else {
  for (const f of findings) console.error(`${f.file}:${f.line} [${f.type}] ${f.masked}`);
  console.error(`synthetic-scan: ${findings.length} finding(s). Remove the data, or add a reviewed entry to .synthetic-scan.json.`);
  process.exit(1);
}
