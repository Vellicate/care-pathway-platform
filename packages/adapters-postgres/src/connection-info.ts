import { createHash } from 'node:crypto';

/**
 * A safe description of a database address for logs: who, where, how, and a short fingerprint of the
 * password so the setup script and the running service can be compared without ever printing the password.
 * The fingerprint is the first 6 hex characters of SHA-256 of the password: 24 bits, useless for recovering
 * a long random password. The password itself is never returned.
 */
export interface ConnectionInfo {
  readonly valid: boolean;
  readonly user: string;
  readonly host: string;
  readonly port: string;
  readonly database: string;
  readonly sslMode: string;
  readonly passwordLength: number;
  readonly passwordFingerprint: string;
  /** The stored value had spaces or line breaks around it. */
  readonly hasOuterWhitespace: boolean;
  /** The stored value was wrapped in quote marks. */
  readonly hasQuotes: boolean;
}

export const passwordFingerprint = (password: string): string => createHash('sha256').update(password, 'utf8').digest('hex').slice(0, 6);

export function describeConnectionString(raw: string): ConnectionInfo {
  const hasOuterWhitespace = raw !== raw.trim();
  const trimmed = raw.trim();
  const hasQuotes = /^["']|["']$/.test(trimmed);
  const bare = trimmed.replace(/^["']|["']$/g, '');
  try {
    const u = new URL(bare);
    let password = u.password;
    try { password = decodeURIComponent(u.password); } catch { /* keep the raw form */ }
    return {
      valid: u.protocol === 'postgresql:' || u.protocol === 'postgres:',
      user: decodeURIComponent(u.username),
      host: u.hostname,
      port: u.port || '5432',
      database: u.pathname.replace(/^\//, ''),
      sslMode: u.searchParams.get('sslmode') ?? 'none',
      passwordLength: password.length,
      passwordFingerprint: password.length > 0 ? passwordFingerprint(password) : 'none',
      hasOuterWhitespace,
      hasQuotes,
    };
  } catch {
    return { valid: false, user: '', host: '', port: '', database: '', sslMode: '', passwordLength: 0, passwordFingerprint: 'none', hasOuterWhitespace, hasQuotes };
  }
}
