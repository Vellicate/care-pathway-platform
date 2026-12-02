import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { MultipartError, boundaryOf, parseMultipart, uploadNameFrom } from '../src/ui/multipart.js';
import { multipartBody } from './fixtures/multipart.js';

const B = '----WebKitFormBoundaryAbC123xyz';
const code = (fn: () => unknown) => { try { fn(); return 'ok'; } catch (e) { return e instanceof MultipartError ? e.code : 'other'; } };

describe('the boundary', () => {
  it('is read from the content type, quoted or not, whatever the case', () => {
    expect(boundaryOf(`multipart/form-data; boundary=${B}`)).toBe(B);
    expect(boundaryOf(`Multipart/Form-Data; Boundary="${B}"`)).toBe(B);
    expect(boundaryOf(`multipart/form-data; charset=utf-8; boundary=abc`)).toBe('abc');
  });
  it('is refused when missing, too long, odd, or when the type is something else', () => {
    expect(code(() => boundaryOf('multipart/form-data'))).toBe('BAD_BOUNDARY');
    expect(code(() => boundaryOf(`multipart/form-data; boundary=${'a'.repeat(71)}`))).toBe('BAD_BOUNDARY');
    expect(code(() => boundaryOf('multipart/form-data; boundary="a b"'))).toBe('BAD_BOUNDARY');
    expect(code(() => boundaryOf('multipart/form-data; boundary=a\u0001b'))).toBe('BAD_BOUNDARY');
    expect(code(() => boundaryOf('multipart/form-data; boundary='))).toBe('BAD_BOUNDARY');
    expect(code(() => boundaryOf('application/json'))).toBe('BAD_TYPE');
    expect(code(() => boundaryOf('text/plain; boundary=abc'))).toBe('BAD_TYPE');
  });
});

describe('parsing what a browser sends', () => {
  it('reads a field and a file', () => {
    const parts = parseMultipart(multipartBody(B, [{ name: '_csrf', data: 'abc123' }, { name: 'file', filename: 'Trauma.zip', type: 'application/zip', data: Buffer.from('PK-bytes') }]), B);
    expect(parts.map((p) => p.name)).toEqual(['_csrf', 'file']);
    expect(parts[0]!.data.toString()).toBe('abc123');
    expect(parts[1]).toMatchObject({ filename: 'Trauma.zip', contentType: 'application/zip' });
    expect(parts[1]!.data.toString()).toBe('PK-bytes');
  });
  it('returns binary data exactly, even when it holds line breaks, dashes and boundary-like text', () => {
    const tricky = Buffer.concat([randomBytes(300_000), Buffer.from(`\r\n--${B.slice(0, 10)}\r\n--\r\n\r\n\r\n`), randomBytes(300_000), Buffer.from('\r\n')]);
    const parts = parseMultipart(multipartBody(B, [{ name: 'file', filename: 'x.zip', data: tricky }]), B);
    expect(parts[0]!.data.equals(tricky)).toBe(true);
  });
  it('accepts an empty file and a file name with spaces and unicode', () => {
    const p = parseMultipart(multipartBody(B, [{ name: 'file', filename: 'Dr Suresh \u00e9\u00e8 pathway.zip', data: '' }]), B);
    expect(p[0]).toMatchObject({ filename: 'Dr Suresh \u00e9\u00e8 pathway.zip' });
    expect(p[0]!.data.length).toBe(0);
  });
});

describe('refusing what is not a clean upload', () => {
  const ok = multipartBody(B, [{ name: 'file', filename: 'a.zip', data: 'data' }]);
  it('refuses a body that does not start with its boundary, is cut short, or lacks the closing boundary', () => {
    expect(code(() => parseMultipart(Buffer.concat([Buffer.from('junk\r\n'), ok]), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(ok.subarray(0, ok.length - 30), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(multipartBody(B, [{ name: 'file', filename: 'a.zip', data: 'data' }], false), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(Buffer.alloc(0), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(Buffer.from(`--${B}--\r\n`), B))).toBe('MALFORMED'); // no parts at all
  });
  it('refuses data after the closing boundary', () => {
    expect(code(() => parseMultipart(Buffer.concat([ok, Buffer.from('extra part follows')]), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(Buffer.concat([ok, Buffer.from('\r\n')]), B))).toBe('MALFORMED'); // two line breaks after the close
  });
  it('refuses a boundary that is not followed by a line break', () => {
    expect(code(() => parseMultipart(Buffer.from(`--${B}XX\r\nContent-Disposition: form-data; name="a"\r\n\r\nv\r\n--${B}--\r\n`), B))).toBe('MALFORMED');
  });
  it('refuses bad part headers: none, malformed, duplicated, oversized, wrong kind, no usable name', () => {
    const raw = (headers: string) => Buffer.from(`--${B}\r\n${headers}\r\n\r\nv\r\n--${B}--\r\n`);
    expect(code(() => parseMultipart(raw('Content-Type: text/plain'), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(raw('no colon here'), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(raw('Content-Disposition: form-data; name="a"\r\nContent-Disposition: form-data; name="b"'), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(raw(`Content-Disposition: form-data; name="a"\r\nX-Pad: ${'x'.repeat(5000)}`), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(raw('Content-Disposition: attachment; name="a"'), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(raw('Content-Disposition: form-data'), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(raw('Content-Disposition: form-data; name="a b"'), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(raw('Content-Disposition: form-data; name=""'), B))).toBe('MALFORMED');
    expect(code(() => parseMultipart(raw(`Content-Disposition: form-data; name="a"; filename="${'f'.repeat(300)}"`), B))).toBe('MALFORMED');
  });
  it('refuses too many parts', () => {
    const many = multipartBody(B, Array.from({ length: 5 }, (_, i) => ({ name: `f${i}`, data: 'x' })));
    expect(code(() => parseMultipart(many, B))).toBe('TOO_MANY_PARTS');
  });
  it('cannot be tricked by a line break inside a file name: it does not become a second header', () => {
    const body = Buffer.from(`--${B}\r\nContent-Disposition: form-data; name="file"; filename="a\r\nX-Evil: 1.zip"\r\n\r\nv\r\n--${B}--\r\n`);
    // the injected line has no usable meaning: either the part is refused or it is not a file
    let result: string;
    try { const p = parseMultipart(body, B); result = p[0]!.filename === undefined ? 'not a file' : `file ${p[0]!.filename}`; } catch (e) { result = e instanceof MultipartError ? 'refused' : 'other'; }
    expect(['refused', 'not a file']).toContain(result);
  });
});

describe('the name given to an upload', () => {
  it('drops folders, control and direction characters and ".zip", and has a limit', () => {
    expect(uploadNameFrom('Trauma.zip')).toBe('Trauma');
    expect(uploadNameFrom('C:\\Users\\x\\My pathway.ZIP')).toBe('My pathway');
    expect(uploadNameFrom('../../etc/passwd.zip')).toBe('passwd');
    expect(uploadNameFrom('evil\u202Egnp.zip')).toBe('evilgnp');
    expect(uploadNameFrom('a\u0000b\u0007c.zip')).toBe('abc');
    expect(uploadNameFrom('x'.repeat(300) + '.zip').length).toBe(120);
  });
  it('falls back to "upload" when nothing is left', () => {
    for (const n of [undefined, '', '.zip', '   .zip', '\u202E\u0000.zip', '/']) expect(uploadNameFrom(n as string | undefined)).toBe('upload');
  });
});
