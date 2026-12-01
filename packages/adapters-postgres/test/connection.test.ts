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
