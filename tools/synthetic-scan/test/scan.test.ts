import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_CONFIG, scanRepo, scanText, verhoeffCheckDigit, verhoeffValid } from '../scan.js';

// Sensitive-looking values are built at run time so this file itself stays clean.
const aadhaarLike = () => { const body = '23456789012'; return body + verhoeffCheckDigit(body); };
const nonChecksum = () => { const v = aadhaarLike(); const last = Number(v.at(-1)); return v.slice(0, -1) + String((last + 1) % 10); };
const mobile = () => ['98', '76543', '210'].join('');
const tokenGithub = () => 'gh' + 'p_' + 'A'.repeat(36);
const awsKey = () => 'AK' + 'IA' + 'B'.repeat(16);
const pemHeader = () => '-----BEGIN ' + 'RSA PRIVATE KEY-----';

describe('Verhoeff checksum', () => {
  it('matches the published example: 236 takes check digit 3, and 2363 is valid', () => {
    expect(verhoeffCheckDigit('236')).toBe('3');
    expect(verhoeffValid('2363')).toBe(true);
    expect(verhoeffValid('2364')).toBe(false);
  });
});

describe('synthetic and secret scan', () => {
  it('flags an Aadhaar-like number with a valid checksum, with or without spacing', () => {
    const n = aadhaarLike();
    expect(scanText('f.txt', `id ${n}`).map((f) => f.type)).toEqual(['aadhaar_like']);
    const spaced = `${n.slice(0, 4)} ${n.slice(4, 8)} ${n.slice(8)}`;
    expect(scanText('f.txt', spaced).map((f) => f.type)).toEqual(['aadhaar_like']);
  });

  it('does not flag a 12-digit number that fails the checksum', () => {
    expect(scanText('f.txt', `n ${nonChecksum()}`)).toEqual([]);
  });

  it('flags an ABHA-like hyphenated number and an Indian mobile number', () => {
    const abha = ['12', '3456', '7890', '1234'].join('-');
    expect(scanText('f.txt', abha).map((f) => f.type)).toEqual(['abha_like']);
    expect(scanText('f.txt', `call ${mobile()}`).map((f) => f.type)).toEqual(['indian_mobile']);
    expect(scanText('f.txt', `call +91 ${mobile()}`).map((f) => f.type)).toEqual(['indian_mobile']);
  });

  it('flags real-looking email addresses but allows example domains and allowlisted addresses', () => {
    expect(scanText('f.txt', 'mail person@' + 'clinic.in').map((f) => f.type)).toEqual(['email']);
    expect(scanText('f.txt', 'mail person@example.com')).toEqual([]);
    const cfg = { ...DEFAULT_CONFIG, allowEmails: ['security@' + 'vellicate.test'] };
    expect(scanText('f.txt', 'security@' + 'vellicate.test', cfg)).toEqual([]);
  });

  it('flags private keys, GitHub tokens, AWS keys and database passwords', () => {
    const text = [pemHeader(), tokenGithub(), awsKey(), 'postgres://app:' + 'S3cretValue' + '@db.internal/x'].join('\n');
    expect(scanText('f.txt', text).map((f) => f.type)).toEqual(['private_key', 'github_token', 'aws_access_key', 'database_password']);
  });

  it('accepts placeholder passwords in connection strings', () => {
    expect(scanText('f.txt', 'postgres://app:' + '${DB_PASSWORD}' + '@host/db')).toEqual([]);
    expect(scanText('f.txt', 'postgres://app:' + 'changeme' + '@host/db')).toEqual([]);
  });

  it('never prints the matched value in full', () => {
    const f = scanText('f.txt', tokenGithub())[0]!;
    expect(f.masked).not.toContain('A'.repeat(10));
  });

  it('scans a repository tree, skipping node_modules and binary files', () => {
    const root = mkdtempSync(join(tmpdir(), 'scan-'));
    mkdirSync(join(root, 'node_modules'));
    writeFileSync(join(root, 'node_modules', 'x.txt'), tokenGithub());
    writeFileSync(join(root, 'bin.dat'), Buffer.from([0, 1, 2, 3]));
    writeFileSync(join(root, 'notes.txt'), `phone ${mobile()}`);
    const found = scanRepo(root);
    expect(found).toHaveLength(1);
    expect(found[0]).toMatchObject({ file: 'notes.txt', type: 'indian_mobile' });
  });
});
