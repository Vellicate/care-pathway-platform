/**
 * A strict parser for the "multipart/form-data" body a browser sends for a file upload. The whole body is already in memory and
 * size-limited by the caller. Anything unexpected is refused: a missing or odd boundary, a part without a proper header, too many
 * parts, oversized headers, a truncated body, or text after the closing boundary.
 */
export interface Part { readonly name: string; readonly filename?: string; readonly contentType?: string; readonly data: Buffer }
export class MultipartError extends Error {
  constructor(readonly code: 'BAD_TYPE' | 'BAD_BOUNDARY' | 'MALFORMED' | 'TOO_MANY_PARTS', message: string) {
    super(message);
    this.name = 'MultipartError';
  }
}
export interface MultipartLimits { readonly maxParts: number; readonly maxHeaderBytes: number }
export const DEFAULT_LIMITS: MultipartLimits = { maxParts: 4, maxHeaderBytes: 4096 };

const BOUNDARY = /^[0-9A-Za-z'()+_,\-./:=?]{1,70}$/;
const NAME = /^[A-Za-z0-9_.:-]{1,64}$/;

/** The boundary from a Content-Type header value, validated. */
export function boundaryOf(contentType: string): string {
  const [type, ...params] = contentType.split(';');
  if (type!.trim().toLowerCase() !== 'multipart/form-data') throw new MultipartError('BAD_TYPE', 'The upload was not sent as a file upload form.');
  for (const raw of params) {
    const m = /^\s*boundary\s*=\s*(?:"([^"]*)"|([^\s;]*))\s*$/i.exec(raw);
    if (m) {
      const b = m[1] ?? m[2] ?? '';
      if (!BOUNDARY.test(b)) throw new MultipartError('BAD_BOUNDARY', 'The upload form has an unusable boundary.');
      return b;
    }
  }
  throw new MultipartError('BAD_BOUNDARY', 'The upload form has no boundary.');
}

const bad = (m: string) => new MultipartError('MALFORMED', m);

export function parseMultipart(body: Buffer, boundary: string, limits: MultipartLimits = DEFAULT_LIMITS): Part[] {
  const delim = Buffer.from(`--${boundary}`, 'latin1');
  const between = Buffer.from(`\r\n--${boundary}`, 'latin1');
  if (body.length < delim.length + 4 || !body.subarray(0, delim.length).equals(delim)) throw bad('The upload does not start with its boundary.');
  const parts: Part[] = [];
  let pos = delim.length;
  for (;;) {
    if (body[pos] === 0x2d && body[pos + 1] === 0x2d) {
      const rest = body.subarray(pos + 2);
      if (rest.length > 2 || (rest.length === 2 && !(rest[0] === 0x0d && rest[1] === 0x0a)) || (rest.length === 1)) throw bad('There is unexpected data after the end of the upload.');
      if (parts.length === 0) throw bad('The upload has no parts.');
      return parts;
    }
    if (body[pos] !== 0x0d || body[pos + 1] !== 0x0a) throw bad('A part boundary is not followed by a line break.');
    pos += 2;
    if (parts.length >= limits.maxParts) throw new MultipartError('TOO_MANY_PARTS', 'The upload form has too many parts.');
    const headerEnd = body.indexOf('\r\n\r\n', pos, 'latin1');
    if (headerEnd === -1 || headerEnd - pos > limits.maxHeaderBytes) throw bad('A part has missing or oversized headers.');
    const headers = new Map<string, string>();
    for (const line of body.subarray(pos, headerEnd).toString('utf8').split('\r\n')) {
      const i = line.indexOf(':');
      if (i < 1) throw bad('A part header is malformed.');
      const key = line.slice(0, i).trim().toLowerCase();
      if (headers.has(key)) throw bad('A part header appears twice.');
      headers.set(key, line.slice(i + 1).trim());
    }
    const disposition = headers.get('content-disposition');
    if (!disposition || !/^form-data\s*(;|$)/i.test(disposition)) throw bad('A part is not a form field.');
    const name = /[;\s]name="([^"]*)"/i.exec(disposition)?.[1];
    if (name === undefined || !NAME.test(name)) throw bad('A part has no usable name.');
    const filename = /[;\s]filename="([^"]*)"/i.exec(disposition)?.[1];
    if (filename !== undefined && filename.length > 255) throw bad('A file name is too long.');
    const dataStart = headerEnd + 4;
    const end = body.indexOf(between, dataStart);
    if (end === -1) throw bad('The upload is cut short.');
    parts.push({ name, ...(filename !== undefined ? { filename } : {}), ...(headers.get('content-type') ? { contentType: headers.get('content-type')! } : {}), data: body.subarray(dataStart, end) });
    pos = end + 2 + delim.length;
  }
}

/** A name for an upload taken from the file's name: no folders, no control or direction characters, no ".zip", at most 120 characters. */
export function uploadNameFrom(filename: string | undefined): string {
  const base = (filename ?? '').split(/[\\/]/).pop() ?? '';
  const clean = base.replace(/[\u0000-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, '').replace(/\.zip$/i, '').trim().slice(0, 120);
  return clean === '' ? 'upload' : clean;
}
