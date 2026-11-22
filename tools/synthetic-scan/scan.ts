import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { join, relative } from 'node:path';

/**
 * Scan for data that looks real (identifiers, contacts) and for secrets (design pack DP-02 section 3).
 * It is a safety net, not proof: it reduces the chance that real data or credentials enter the repository.
 * Findings never print the matched value in full.
 */
export interface ScanConfig {
  readonly allowEmails: readonly string[];
  readonly allowDomains: readonly string[];
  readonly allowStrings: readonly string[];
  readonly excludePaths: readonly string[];
}

export type FindingType =
  | 'aadhaar_like' | 'abha_like' | 'indian_mobile' | 'email'
  | 'private_key' | 'github_token' | 'aws_access_key' | 'slack_token' | 'database_password';

export interface Finding {
  readonly file: string;
  readonly line: number;
  readonly type: FindingType;
  readonly masked: string;
}

export const DEFAULT_CONFIG: ScanConfig = {
  allowEmails: [],
  allowDomains: ['example.com', 'example.org', 'example.net'],
  allowStrings: [],
  excludePaths: ['package-lock.json'],
};

// Verhoeff checksum (used by Aadhaar-style numbers): cuts false positives on random 12-digit strings.
const D = [[0,1,2,3,4,5,6,7,8,9],[1,2,3,4,0,6,7,8,9,5],[2,3,4,0,1,7,8,9,5,6],[3,4,0,1,2,8,9,5,6,7],[4,0,1,2,3,9,5,6,7,8],[5,9,8,7,6,0,4,3,2,1],[6,5,9,8,7,1,0,4,3,2],[7,6,5,9,8,2,1,0,4,3],[8,7,6,5,9,3,2,1,0,4],[9,8,7,6,5,4,3,2,1,0]];
const P = [[0,1,2,3,4,5,6,7,8,9],[1,5,7,6,2,8,3,0,9,4],[5,8,0,3,7,9,6,1,4,2],[8,9,1,6,0,4,3,5,2,7],[9,4,5,3,1,2,6,8,7,0],[4,2,8,6,5,7,3,9,0,1],[2,7,9,3,8,0,6,4,1,5],[7,0,4,6,9,1,3,2,5,8]];
const INV = [0,4,3,2,1,5,6,7,8,9];

export function verhoeffValid(digits: string): boolean {
  let c = 0;
  const rev = digits.split('').reverse();
  for (let i = 0; i < rev.length; i++) c = D[c]![P[i % 8]![Number(rev[i])]!]!;
  return c === 0;
}

export function verhoeffCheckDigit(digits: string): string {
  let c = 0;
  const rev = digits.split('').reverse();
  for (let i = 0; i < rev.length; i++) c = D[c]![P[(i + 1) % 8]![Number(rev[i])]!]!;
  return String(INV[c]);
}

const B = '(?<![A-Za-z0-9])';
const E = '(?![A-Za-z0-9])';
const RE = {
  aadhaar: new RegExp(`${B}[2-9]\\d{3}[ -]?\\d{4}[ -]?\\d{4}${E}`, 'g'),
  abha: new RegExp(`${B}\\d{2}-\\d{4}-\\d{4}-\\d{4}${E}`, 'g'),
  mobile: new RegExp(`${B}(?:\\+91[ -]?|0)?[6-9]\\d{9}${E}`, 'g'),
  email: /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g,
  privateKey: /-----BEGIN (?:RSA |EC |OPENSSH |DSA |PGP )?PRIVATE KEY-----/g,
  github: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/g,
  aws: /\bAKIA[0-9A-Z]{16}\b/g,
  slack: /\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
  dbUrl: /postgres(?:ql)?:\/\/[^:\s'"@]+:([^@\s'"]{3,})@/g,
};
const PLACEHOLDER_PASSWORDS = /^(password|pass|secret|changeme|example|xxxx+|\*+|<.*>|\$\{.*\}|%.*%|\{\{.*\}\})$/i;

function mask(value: string): string {
  return value.length <= 4 ? '****' : `${value.slice(0, 2)}…(${value.length} chars)`;
}

export function scanText(file: string, text: string, config: ScanConfig = DEFAULT_CONFIG): Finding[] {
  const findings: Finding[] = [];
  const lines = text.split('\n');
  const allowed = (s: string) => config.allowStrings.some((a) => s.includes(a));
  lines.forEach((line, idx) => {
    const add = (type: FindingType, value: string) => {
      if (!allowed(value)) findings.push({ file, line: idx + 1, type, masked: mask(value) });
    };
    for (const m of line.matchAll(RE.aadhaar)) if (verhoeffValid(m[0].replace(/[ -]/g, ''))) add('aadhaar_like', m[0]);
    for (const m of line.matchAll(RE.abha)) add('abha_like', m[0]);
    for (const m of line.matchAll(RE.mobile)) add('indian_mobile', m[0]);
    // Credentials inside a URL (user:password@host) are reported by the database_password rule, not as an email.
    const forEmail = line.replace(/[a-z][a-z0-9+.-]*:\/\/[^:\s'"@]+:[^@\s'"]+@/gi, '');
    for (const m of forEmail.matchAll(RE.email)) {
      const email = m[0].toLowerCase();
      const domain = email.split('@')[1] ?? '';
      if (config.allowEmails.map((x) => x.toLowerCase()).includes(email)) continue;
      if (config.allowDomains.some((d) => domain === d || domain.endsWith(`.${d}`))) continue;
      add('email', m[0]);
    }
    for (const m of line.matchAll(RE.privateKey)) add('private_key', m[0]);
    for (const m of line.matchAll(RE.github)) add('github_token', m[0]);
    for (const m of line.matchAll(RE.aws)) add('aws_access_key', m[0]);
    for (const m of line.matchAll(RE.slack)) add('slack_token', m[0]);
    for (const m of line.matchAll(RE.dbUrl)) if (!PLACEHOLDER_PASSWORDS.test(m[1] ?? '')) add('database_password', m[0]);
  });
  return findings;
}

const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'coverage']);

function walk(dir: string, acc: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    if (SKIP_DIRS.has(name)) continue;
    const full = join(dir, name);
    const s = statSync(full);
    if (s.isDirectory()) walk(full, acc);
    else if (s.size <= 1_000_000) acc.push(full);
  }
  return acc;
}

export function loadScanConfig(root: string): ScanConfig {
  const p = join(root, '.synthetic-scan.json');
  if (!existsSync(p)) return DEFAULT_CONFIG;
  const user = JSON.parse(readFileSync(p, 'utf8')) as Partial<ScanConfig>;
  return {
    allowEmails: user.allowEmails ?? [],
    allowDomains: [...DEFAULT_CONFIG.allowDomains, ...(user.allowDomains ?? [])],
    allowStrings: user.allowStrings ?? [],
    excludePaths: [...DEFAULT_CONFIG.excludePaths, ...(user.excludePaths ?? [])],
  };
}

export function scanRepo(root: string, config: ScanConfig = loadScanConfig(root)): Finding[] {
  const findings: Finding[] = [];
  for (const file of walk(root)) {
    const rel = relative(root, file);
    if (config.excludePaths.includes(rel)) continue;
    const buf = readFileSync(file);
    if (buf.includes(0)) continue; // binary
    findings.push(...scanText(rel, buf.toString('utf8'), config));
  }
  return findings;
}
