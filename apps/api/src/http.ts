import type { IncomingMessage, ServerResponse } from 'node:http';
import type { AppConfig } from '@care-pathway/config';

export function sendJson(res: ServerResponse, status: number, body: unknown, config: AppConfig, correlationId: string): void {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(payload),
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
    'Referrer-Policy': 'no-referrer',
    'X-Environment': config.env,
    'X-Data-Mode': config.dataMode,
    'X-Correlation-Id': correlationId,
    ...(config.banner ? { 'X-Banner': config.banner } : {}),
  });
  res.end(payload);
}

export class HttpError extends Error {
  constructor(readonly status: number, readonly code: string) {
    super(code);
    this.name = 'HttpError';
  }
}

const MAX_BODY_BYTES = 10_000;

/** Read a small JSON object body. Rejects other content types, oversize bodies and anything that is not a JSON object. */
export async function readJsonObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const type = req.headers['content-type'] ?? '';
  if (!/^application\/json\b/i.test(type)) throw new HttpError(415, 'unsupported_media_type');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > MAX_BODY_BYTES) throw new HttpError(413, 'payload_too_large');
    chunks.push(buf);
  }
  try {
    const parsed: unknown = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('not an object');
    return parsed as Record<string, unknown>;
  } catch {
    throw new HttpError(400, 'bad_request');
  }
}

export function bearerToken(req: IncomingMessage): string | null {
  const h = req.headers['authorization'];
  if (typeof h !== 'string') return null;
  const m = /^Bearer ([A-Za-z0-9._~-]{20,200})$/.exec(h);
  return m ? m[1]! : null;
}

const BINARY_TYPES = new Set(['application/zip', 'application/x-zip-compressed', 'application/octet-stream']);

/** Read an uploaded file with a hard cap. The declared length is checked first, then the bytes actually received. */
export async function readBinary(req: IncomingMessage, maxBytes: number): Promise<Buffer> {
  const type = String(req.headers['content-type'] ?? '').split(';')[0]!.trim().toLowerCase();
  if (!BINARY_TYPES.has(type)) throw new HttpError(415, 'unsupported_media_type');
  const declared = Number(req.headers['content-length'] ?? '0');
  if (Number.isFinite(declared) && declared > maxBytes) throw new HttpError(413, 'payload_too_large');
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    const buf = chunk as Buffer;
    size += buf.length;
    if (size > maxBytes) throw new HttpError(413, 'payload_too_large');
    chunks.push(buf);
  }
  if (size === 0) throw new HttpError(400, 'bad_request');
  return Buffer.concat(chunks);
}
