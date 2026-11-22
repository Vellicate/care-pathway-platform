import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';

/**
 * Architecture rules (design pack DP-01, DP-08; master prompt DEP-01):
 *  R1 vendor-sdk       No cloud or vendor SDK is imported outside packages/adapters-* .
 *  R2 third-party      Source under packages/* and apps/* imports only relative paths, node: built-ins and
 *                      @care-pathway/* packages, plus an explicit allowlist in .architecture.json
 *                      (every new dependency is a reviewed decision).
 *  R3 layering         Packages never import from apps.
 * Tests may import test tooling; only "src" folders are checked.
 */
export interface ArchViolation {
  readonly file: string;
  readonly line: number;
  readonly specifier: string;
  readonly rule: 'R1 vendor-sdk' | 'R2 third-party' | 'R3 layering';
  readonly message: string;
}

export interface ArchConfig {
  readonly allowedThirdParty: readonly string[];
}

const VENDOR: readonly RegExp[] = [
  /^pg($|\/)/, /^@aws-sdk\//, /^aws-sdk($|\/)/, /^@cloudflare\//, /^cloudflare($|\/)/, /^@google-cloud\//, /^@azure\//,
  /^openai($|\/)/, /^@anthropic-ai\//, /^twilio($|\/)/, /^minio($|\/)/, /^@sendgrid\//, /^nodemailer($|\/)/, /^firebase($|\/)/,
];

const IMPORT_PATTERNS: readonly RegExp[] = [
  /\bfrom\s+['"]([^'"]+)['"]/g,
  /^\s*import\s+['"]([^'"]+)['"]/g,
  /\bimport\(\s*['"]([^'"]+)['"]\s*\)/g,
  /\brequire\(\s*['"]([^'"]+)['"]\s*\)/g,
];

export function extractSpecifiers(source: string): { specifier: string; line: number }[] {
  const out: { specifier: string; line: number }[] = [];
  source.split('\n').forEach((text, i) => {
    for (const re of IMPORT_PATTERNS) {
      for (const m of text.matchAll(re)) {
        if (m[1]) out.push({ specifier: m[1], line: i + 1 });
      }
    }
  });
  return out;
}

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (name === 'node_modules' || name === 'dist' || name === '.git') continue;
    const full = join(dir, name);
    if (statSync(full).isDirectory()) walk(full, acc);
    else if (/\.(ts|tsx|js|mjs|cjs)$/.test(name)) acc.push(full);
  }
  return acc;
}

function isSourceFile(rel: string): { layer: 'packages' | 'apps'; unit: string } | null {
  const parts = rel.split(sep);
  if (parts.length < 4) return null;
  const [layer, unit, folder] = parts;
  if ((layer === 'packages' || layer === 'apps') && folder === 'src' && unit) return { layer, unit };
  return null;
}

export function checkRepo(root: string): ArchViolation[] {
  const configPath = join(root, '.architecture.json');
  const config: ArchConfig = existsSync(configPath) ? (JSON.parse(readFileSync(configPath, 'utf8')) as ArchConfig) : { allowedThirdParty: [] };
  const violations: ArchViolation[] = [];

  for (const layer of ['packages', 'apps']) {
    const dir = join(root, layer);
    if (!existsSync(dir)) continue;
    for (const file of walk(dir)) {
      const rel = relative(root, file);
      const info = isSourceFile(rel);
      if (!info) continue;
      const isAdapter = info.layer === 'packages' && info.unit.startsWith('adapters-');
      for (const { specifier, line } of extractSpecifiers(readFileSync(file, 'utf8'))) {
        const add = (rule: ArchViolation['rule'], message: string) => violations.push({ file: rel, line, specifier, rule, message });
        const relative_ = specifier.startsWith('.') || specifier.startsWith('/');
        if (relative_) {
          if (info.layer === 'packages' && /(^|\/)apps(\/|$)/.test(specifier)) add('R3 layering', 'Packages must not import from apps.');
          continue;
        }
        if (specifier.startsWith('node:')) continue;
        if (specifier === '@care-pathway/api' && info.layer === 'packages') { add('R3 layering', 'Packages must not import from apps.'); continue; }
        if (specifier.startsWith('@care-pathway/')) continue;
        if (!isAdapter && VENDOR.some((re) => re.test(specifier))) {
          add('R1 vendor-sdk', `Vendor SDK "${specifier}" may only be imported inside packages/adapters-*.`);
          continue;
        }
        if (isAdapter) continue;
        const pkgName = specifier.startsWith('@') ? specifier.split('/').slice(0, 2).join('/') : specifier.split('/')[0]!;
        if (!config.allowedThirdParty.includes(pkgName)) {
          add('R2 third-party', `Third-party module "${pkgName}" is not in the allowlist (.architecture.json); adding a dependency is a reviewed decision.`);
        }
      }
    }
  }
  return violations;
}
