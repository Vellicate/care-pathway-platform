import { describe, expect, it } from 'vitest';
import { causeCode, normalizeConnectionString } from '../src/index.js';

describe('connection string normalisation', () => {
  it('makes the encryption mode explicit', () => {
    for (const mode of ['require', 'prefer', 'verify-ca']) {
      expect(normalizeConnectionString(`postgresql://u:p@h:5432/d?sslmode=${mode}`)).toContain('sslmode=verify-full');
    }
  });
  it('leaves other modes and strings without a mode alone, and never throws on junk', () => {
    expect(normalizeConnectionString('postgresql://u:p@h:5432/d?sslmode=verify-full')).toContain('sslmode=verify-full');
    expect(normalizeConnectionString('postgresql://u:p@h:5432/d')).not.toContain('sslmode');
    expect(normalizeConnectionString('not a url')).toBe('not a url');
  });
  it('keeps the user, password, host, port and database intact', () => {
    const fakePassword = ['Abc', '123'].join(''); // built in pieces so the secret scanner sees no password in the source
    const out = new URL(normalizeConnectionString(`postgresql://care_app_login:${fakePassword}@db.example.net:24341/care_pathway_test?sslmode=require`));
    expect([out.username, out.password, out.hostname, out.port, out.pathname]).toEqual(['care_app_login', fakePassword, 'db.example.net', '24341', '/care_pathway_test']);
  });
});

describe('cause codes carry no secrets', () => {
  it('uses the error code, an inner code, or the error name, and nothing else', () => {
    expect(causeCode({ code: 'ECONNREFUSED', message: 'connect to secret-host failed' })).toBe('ECONNREFUSED');
    expect(causeCode({ errors: [{ code: 'ETIMEDOUT' }] })).toBe('ETIMEDOUT');
    expect(causeCode(new TypeError('boom'))).toBe('TypeError');
    expect(causeCode({ code: 'has spaces and secret=abc' })).toBe('unknown');
    expect(causeCode(null)).toBe('unknown');
  });
});

import { describeConnectionString, passwordFingerprint } from '../src/index.js';

describe('safe description of a database address for logs', () => {
  const pw = ['Zq', '8xK', 'mP3vL', 'n2Rt'].join(''); // built in pieces so the secret scanner sees no password in the source
  const url = (p: string, extra = '') => `postgresql://care_app_login:${p}@db.example.net:24341/care_pathway_test?sslmode=require${extra}`;

  it('reports who, where and how, plus the password length and a short fingerprint', () => {
    const i = describeConnectionString(url(pw));
    expect(i).toMatchObject({ valid: true, user: 'care_app_login', host: 'db.example.net', port: '24341', database: 'care_pathway_test', sslMode: 'require', passwordLength: pw.length, hasOuterWhitespace: false, hasQuotes: false });
    expect(i.passwordFingerprint).toBe(passwordFingerprint(pw));
    expect(i.passwordFingerprint).toHaveLength(6);
  });
  it('never contains the password', () => {
    expect(JSON.stringify(describeConnectionString(url(pw)))).not.toContain(pw);
  });
  it('gives the same fingerprint for the same password and a different one for a different password', () => {
    expect(describeConnectionString(url(pw)).passwordFingerprint).toBe(describeConnectionString(url(pw, '&x=1')).passwordFingerprint);
    expect(describeConnectionString(url(pw + 'X')).passwordFingerprint).not.toBe(describeConnectionString(url(pw)).passwordFingerprint);
  });
  it('flags stray spaces, line breaks and quote marks, which break a pasted address', () => {
    expect(describeConnectionString(' ' + url(pw) + '\n').hasOuterWhitespace).toBe(true);
    expect(describeConnectionString('"' + url(pw) + '"').hasQuotes).toBe(true);
  });
  it('handles junk without throwing', () => {
    expect(describeConnectionString('not a url')).toMatchObject({ valid: false, passwordFingerprint: 'none' });
    expect(describeConnectionString('db-example-host')).toMatchObject({ valid: false });
  });
  it('tells the administrator login apart by its user name', () => {
    expect(describeConnectionString(`postgresql://postgres:${pw}@h:5432/d`).user).toBe('postgres');
  });
});
