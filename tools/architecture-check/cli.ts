import { checkRepo } from './check.js';

const violations = checkRepo(process.cwd());
if (violations.length === 0) {
  console.log('architecture-check: OK (no vendor SDKs in business code, no unreviewed dependencies, layering respected)');
} else {
  for (const v of violations) console.error(`${v.file}:${v.line} [${v.rule}] ${v.message}`);
  console.error(`architecture-check: ${violations.length} violation(s)`);
  process.exit(1);
}
