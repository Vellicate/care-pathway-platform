import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { TEST_TIER_LIMITS, ZipFormatError, extractAccepted, inspectZip, printable, readCentralDirectory, runIntake, type IntakeLimits } from '../src/index.js';
import { makeDocx, makeZip } from './zipmaker.js';

const L = TEST_TIER_LIMITS;
const withLimits = (o: Partial<IntakeLimits>): IntakeLimits => ({ ...L, ...o });
const buf = (s: string) => Buffer.from(s);
const codes = (r: { refusals: { code: string }[] }) => r.refusals.map((x) => x.code);
const scratches: string[] = [];
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'intake-test-')); scratches.push(d); return d; };
afterEach(() => { for (const d of scratches.splice(0)) rmSync(d, { recursive: true, force: true }); });

describe('a good package', () => {
  const zip = makeZip([
    { name: 'Trauma/', data: Buffer.alloc(0) },
    { name: 'Trauma/TRAUMA.docx', data: makeDocx() },
    { name: 'Trauma/Hand.docx', data: makeDocx([{ name: 'word/media/a.png' }]) },
    { name: 'manifest.json', data: buf('{"hub":"TRAUMA"}') },
  ]);
  it('is accepted with counts, a hash of the upload and a file list', () => {
    const { report } = inspectZip(zip, L);
    expect(report.accepted).toBe(true);
    expect(report.refusals).toEqual([]);
    expect(report.counts).toMatchObject({ entries: 4, files: 3, accepted: 3 });
    expect(report.sha256).toMatch(/^[0-9a-f]{64}$/);
    expect(report.files.map((f) => f.safe)).toEqual(['Trauma/TRAUMA.docx', 'Trauma/Hand.docx', 'manifest.json']);
  });
  it('is extracted exactly, with a hash per file', () => {
    const dir = scratch();
    const report = runIntake(zip, L, dir);
    expect(report.accepted).toBe(true);
    expect(readFileSync(join(dir, 'manifest.json'), 'utf8')).toBe('{"hub":"TRAUMA"}');
    expect(report.files.every((f) => /^[0-9a-f]{64}$/.test(f.sha256 ?? ''))).toBe(true);
    expect(existsSync(join(dir, 'Trauma', 'TRAUMA.docx'))).toBe(true);
  });
  it('allows an empty file and a folder-only entry', () => {
    expect(inspectZip(makeZip([{ name: 'manifest.json', data: Buffer.alloc(0) }, { name: 'a/', data: Buffer.alloc(0) }]), L).report.accepted).toBe(true);
  });
});

describe('H-01 path traversal ("zip slip")', () => {
  const hostile = ['../evil.docx', '/abs/evil.docx', 'C:\\evil.docx', 'a/../../b.docx', '..\\evil.docx', 'a\\..\\..\\b.docx', '//server/share/x.docx'];
  for (const name of hostile) {
    it(`refuses ${JSON.stringify(name)} with a plain reason, and the whole ZIP`, () => {
      const { report, accepted } = inspectZip(makeZip([{ name: 'ok.docx', data: makeDocx() }, { name, data: makeDocx() }]), L);
      expect(report.accepted).toBe(false);
      expect(codes(report)).toContain('PATH_ESCAPE');
      expect(report.refusals[0]!.message).toMatch(/outside the upload folder/);
      expect(accepted).toEqual([]);
      expect(report.files).toEqual([]);
    });
  }
  it('treats backslashes as folder separators when they are harmless, and records the change', () => {
    const { report } = inspectZip(makeZip([{ name: 'Folder\\file.docx', data: makeDocx() }]), L);
    expect(report.accepted).toBe(true);
    expect(report.files[0]!.safe).toBe('Folder/file.docx');
    expect(report.notes[0]!.code).toBe('RENAMED');
  });
  it('extraction itself refuses to leave the scratch folder, even if handed a hostile list', () => {
    const zip = makeZip([{ name: 'ok.docx', data: makeDocx() }]);
    const entry = readCentralDirectory(zip, 10)[0]!;
    const parent = scratch();
    const dest = join(parent, 'inner');
    expect(() => extractAccepted(zip, [{ entry, safe: '../escaped.docx' }], L, dest)).toThrow(ZipFormatError);
    expect(readdirSync(parent)).not.toContain('escaped.docx');
  });
});

describe('H-02 decompression bombs', () => {
  it('refuses an entry that expands too much (ratio), by its directory entry, before decompressing', () => {
    const { report } = inspectZip(makeZip([{ name: 'bomb.docx', data: Buffer.alloc(8 * 1024 * 1024) }]), L);
    expect(codes(report)).toContain('RATIO_TOO_HIGH');
    expect(report.refusals[0]!.message).toMatch(/decompression bomb/);
  });
  it('refuses a single file larger than the limit and a total larger than the limit', () => {
    expect(codes(inspectZip(makeZip([{ name: 'a.docx', data: Buffer.alloc(3000, 1) }]), withLimits({ maxSingleFileBytes: 1000 })).report)).toContain('FILE_TOO_LARGE');
    const two = makeZip([{ name: 'a.docx', data: Buffer.from(Array.from({ length: 800 }, (_, i) => i % 251)) }, { name: 'b.docx', data: Buffer.from(Array.from({ length: 800 }, (_, i) => (i * 7) % 253)) }]);
    expect(codes(inspectZip(two, withLimits({ maxUncompressedBytes: 1000 })).report)).toContain('TOO_LARGE_UNCOMPRESSED');
  });
  it('refuses too many entries, before reading them', () => {
    const many = makeZip(Array.from({ length: 6 }, (_, i) => ({ name: `f${i}.docx`, data: makeDocx() })));
    expect(codes(inspectZip(many, withLimits({ maxFiles: 5 })).report)).toContain('TOO_MANY_ENTRIES');
  });
  it('refuses an upload bigger than the compressed limit without parsing it', () => {
    expect(codes(inspectZip(makeZip([{ name: 'a.docx', data: makeDocx() }]), withLimits({ maxCompressedBytes: 50 })).report)).toEqual(['TOO_LARGE_COMPRESSED']);
  });
  it('catches an entry that lies about its size: declared small, really huge, memory stays capped', () => {
    const zip = makeZip([{ name: 'liar.docx', data: Buffer.alloc(20 * 1024 * 1024), lie: { uncompressedSize: 1000 } }]);
    const dir = scratch();
    const report = runIntake(zip, L, dir);
    expect(report.accepted).toBe(false);
    expect(codes(report)).toContain('SIZE_MISMATCH');
    expect(report.refusals[0]!.message).toMatch(/expands to more than it declared|not the size/);
  });
  it('refuses overlapping entries (the "quine" trick): two directory entries sharing the same stored data', () => {
    const zip = makeZip([{ name: 'a.docx', data: makeDocx() }, { name: 'a.docx', sameDataAs: 0 }]);
    expect(codes(inspectZip(zip, L).report)).toEqual(['OVERLAP']);
  });
  it('refuses an entry pointing at data that belongs to a differently named entry, as inconsistent', () => {
    const zip = makeZip([{ name: 'a.docx', data: makeDocx() }, { name: 'b.docx', sameDataAs: 0 }]);
    expect(codes(inspectZip(zip, L).report)).toEqual(['CORRUPT']);
  });
  it('refuses a checksum mismatch as damage', () => {
    const zip = makeZip([{ name: 'a.docx', data: makeDocx(), lie: { crc: 12345 } }]);
    expect(codes(runIntake(zip, L, scratch()))).toContain('CORRUPT');
  });
});

describe('H-03 nested archives (owner rule PTH-01)', () => {
  const doc = makeDocx();
  it('drops a nested ZIP whose files are all identical to files already uploaded, with a report line', () => {
    const nested = makeZip([{ name: 'Trauma/TRAUMA.docx', data: doc }]);
    const { report } = inspectZip(makeZip([{ name: 'Trauma/TRAUMA.docx', data: doc }, { name: 'Trauma.zip', data: nested }]), L);
    expect(report.accepted).toBe(true);
    expect(report.notes.some((n) => n.code === 'NESTED_DROPPED')).toBe(true);
    expect(report.files.map((f) => f.safe)).toEqual(['Trauma/TRAUMA.docx']);
    expect(report.counts.ignored).toBe(1);
  });
  it('refuses a nested ZIP with a file that differs or is new', () => {
    const different = makeZip([{ name: 'TRAUMA.docx', data: makeDocx([{ name: 'word/extra.xml' }]) }]);
    expect(codes(inspectZip(makeZip([{ name: 'TRAUMA.docx', data: doc }, { name: 'n.zip', data: different }]), L).report)).toContain('NESTED_DIFFERENT');
    const added = makeZip([{ name: 'TRAUMA.docx', data: doc }, { name: 'NEW.docx', data: doc }]);
    expect(codes(inspectZip(makeZip([{ name: 'TRAUMA.docx', data: doc }, { name: 'n.zip', data: added }]), L).report)).toContain('NESTED_DIFFERENT');
  });
  it('refuses an archive nested two levels deep', () => {
    const inner = makeZip([{ name: 'x.docx', data: doc }]);
    const middle = makeZip([{ name: 'inner.zip', data: inner }]);
    expect(codes(inspectZip(makeZip([{ name: 'x.docx', data: doc }, { name: 'middle.zip', data: middle }]), L).report)).toContain('NESTED_DIFFERENT');
  });
  it('refuses a nested ZIP that is itself damaged or not a ZIP', () => {
    expect(codes(inspectZip(makeZip([{ name: 'n.zip', data: buf('this is not a zip at all, honestly') }]), L).report)).toContain('NESTED_DIFFERENT');
  });
  it('refuses other archive types outright', () => {
    expect(codes(inspectZip(makeZip([{ name: 'x.7z', data: buf('7z') }, { name: 'y.rar', data: buf('rar') }]), L).report)).toEqual(['ARCHIVE_TYPE', 'ARCHIVE_TYPE']);
  });
});

describe('H-04 links, special files and operating-system clutter', () => {
  it('refuses a symbolic link, a device and a pipe, however they are named', () => {
    for (const mode of [0o120777, 0o060644, 0o020644, 0o010644, 0o140644]) {
      const { report } = inspectZip(makeZip([{ name: 'ok.docx', data: makeDocx() }, { name: 'link.docx', data: buf('/etc/passwd'), unixMode: mode }]), L);
      expect(codes(report)).toContain('SPECIAL_FILE');
      expect(report.refusals[0]!.message).toMatch(/link or special file/);
    }
  });
  it('accepts an ordinary Unix-made file', () => {
    expect(inspectZip(makeZip([{ name: 'a.docx', data: makeDocx(), unixMode: 0o100644 }]), L).report.accepted).toBe(true);
  });
  it('ignores clutter with a report line each', () => {
    const { report } = inspectZip(makeZip([
      { name: 'a.docx', data: makeDocx() }, { name: '__MACOSX/._a.docx', data: buf('x') }, { name: '.DS_Store', data: buf('x') },
      { name: 'Thumbs.db', data: buf('x') }, { name: 'desktop.ini', data: buf('x') }, { name: 'sub/._b.docx', data: buf('x') },
    ]), L);
    expect(report.accepted).toBe(true);
    expect(report.ignored.map((i) => i.code)).toEqual(Array(5).fill('IGNORED_JUNK'));
    expect(report.files).toHaveLength(1);
  });
});

describe('H-05 macro and active content', () => {
  it('refuses macro-enabled and legacy Office formats by name', () => {
    expect(codes(inspectZip(makeZip([{ name: 'a.docm', data: buf('x') }, { name: 'b.xlsm', data: buf('x') }]), L).report)).toEqual(['MACRO_FORMAT', 'MACRO_FORMAT']);
    expect(codes(inspectZip(makeZip([{ name: 'old.doc', data: buf('x') }]), L).report)).toEqual(['LEGACY_FORMAT']);
  });
  const active: [string, Buffer][] = [
    ['a macro part', makeDocx([{ name: 'word/vbaProject.bin' }])],
    ['an embedded object', makeDocx([{ name: 'word/embeddings/oleObject1.bin' }])],
    ['an ActiveX control', makeDocx([{ name: 'word/activeX/activeX1.xml' }])],
    ['a macro-enabled content type', makeDocx([], '<Types><Override ContentType="application/vnd.ms-word.document.macroEnabled.main+xml"/></Types>')],
    ['an external template', makeDocx([{ name: 'word/_rels/settings.xml.rels', data: buf('<Relationships><Relationship Type="http://x/attachedTemplate" Target="http://evil.example/t.dotm" TargetMode="External"/></Relationships>') }])],
  ];
  for (const [what, docx] of active) {
    it(`refuses a Word file with ${what}`, () => {
      const report = runIntake(makeZip([{ name: 'a.docx', data: docx }]), L, scratch());
      expect(report.accepted).toBe(false);
      expect(codes(report)).toContain('DOCX_ACTIVE_CONTENT');
      expect(report.files).toEqual([]);
    });
  }
});

describe('H-07 mislabelled and polyglot files', () => {
  it('refuses a ".docx" that is not a ZIP, judging structure not extension', () => {
    const report = runIntake(makeZip([{ name: 'fake.docx', data: buf('MZ this is a program, not a document') }]), L, scratch());
    expect(codes(report)).toContain('NOT_A_DOCX');
  });
  it('refuses a ".docx" that is a ZIP but not a Word document', () => {
    const report = runIntake(makeZip([{ name: 'odd.docx', data: makeZip([{ name: 'readme.txt', data: buf('hi') }]) }]), L, scratch());
    expect(codes(report)).toContain('DOCX_CORRUPT');
  });
  it('ignores a Word lock file (named ~$), as in the real corpus', () => {
    const { report } = inspectZip(makeZip([{ name: 'P.docx', data: makeDocx() }, { name: '~$EUMONIA.docx', data: buf('lock') }]), L);
    expect(report.accepted).toBe(true);
    expect(report.ignored.map((i) => i.code)).toEqual(['IGNORED_LOCK_FILE']);
  });
});

describe('H-09 dangerous names', () => {
  it('makes names safe and records every change', () => {
    const { report } = inspectZip(makeZip([
      { name: 'CON.docx', data: makeDocx() }, { name: 'ctrl\u0001char.docx', data: makeDocx() }, { name: 'rtl\u202Egnp.docx', data: makeDocx() }, { name: 'trailing. .docx', data: makeDocx() }, { name: 'dots.docx.', data: makeDocx() },
    ]), L);
    expect(report.accepted).toBe(true);
    expect(report.files.map((f) => f.safe)).toEqual(['_CON.docx', 'ctrl_char.docx', 'rtlgnp.docx', 'trailing. .docx', 'dots.docx']);
    expect(report.notes.filter((n) => n.code === 'RENAMED')).toHaveLength(4);
  });
  it('refuses names that collide once case or Unicode form is ignored', () => {
    expect(codes(inspectZip(makeZip([{ name: 'A.docx', data: makeDocx() }, { name: 'a.docx', data: makeDocx([{ name: 'word/x.xml' }]) }]), L).report)).toContain('DUPLICATE_NAME');
    const composed = '\u00e9.docx', decomposed = 'e\u0301.docx';
    expect(codes(inspectZip(makeZip([{ name: composed, data: makeDocx() }, { name: decomposed, data: makeDocx([{ name: 'word/y.xml' }]) }]), L).report)).toContain('DUPLICATE_NAME');
  });
  it('never puts raw control or direction characters into a message, only their escapes', () => {
    const { report } = inspectZip(makeZip([{ name: 'bad\u202E\u0007name.eml', data: buf('x') }]), L);
    const msg = report.refusals[0]!.message;
    expect(msg).toContain('\\u{202E}');
    expect(msg).not.toMatch(/[\u202E\u0007]/);
    expect(printable('a'.repeat(300)).length).toBeLessThan(130);
  });
  it('refuses a name that is too long or too deep', () => {
    expect(codes(inspectZip(makeZip([{ name: `${'x'.repeat(220)}.docx`, data: makeDocx() }]), L).report)).toContain('PATH_TOO_LONG');
    expect(codes(inspectZip(makeZip([{ name: 'a/b/c/d/e.docx', data: makeDocx() }]), L).report)).toContain('TOO_DEEP');
    expect(inspectZip(makeZip([{ name: 'a/b/c/d.docx', data: makeDocx() }]), L).report.accepted).toBe(true); // three folders deep is allowed
  });
});

describe('H-11 email files and other file types', () => {
  it('refuses email files with instructions, since headers hold personal addresses', () => {
    const { report } = inspectZip(makeZip([{ name: 'mail.eml', data: buf('From: someone') }, { name: 'mail.msg', data: buf('x') }]), L);
    expect(codes(report)).toEqual(['EMAIL_FILE', 'EMAIL_FILE']);
    expect(report.refusals[0]!.message).toMatch(/Save the attachments/);
  });
  it('accepts only .docx and an optional manifest.json at the top or one folder deep', () => {
    for (const name of ['run.exe', 'image.png', 'notes.txt', 'data.json', 'a/b/manifest.json', 'script.ps1', 'page.html', 'noextension']) {
      expect(codes(inspectZip(makeZip([{ name, data: buf('x') }]), L).report)).toEqual(['FILE_TYPE']);
    }
  });
});

describe('manifest files (decision D61: manifest.json, one in each package folder)', () => {
  it('are accepted at the top and inside a package folder', () => {
    for (const name of ['manifest.json', 'Trauma/manifest.json']) expect(inspectZip(makeZip([{ name, data: buf('{}') }]), L).report.accepted, name).toBe(true);
  });
  it('are not accepted under another name or deeper than a package folder', () => {
    for (const name of ['package.json', 'Trauma/package.json', 'a/b/manifest.json', 'Trauma/manifest.json.txt']) expect(codes(inspectZip(makeZip([{ name, data: buf('{}') }]), L).report), name).toEqual(['FILE_TYPE']);
  });
});

describe('malformed archives', () => {
  it('refuses empty input, garbage, a truncated file and an unsupported shape, with a plain reason', () => {
    expect(codes(inspectZip(Buffer.alloc(0), L).report)).toEqual(['NOT_A_ZIP']);
    expect(codes(inspectZip(buf('this is not an archive but it is long enough to look at'), L).report)).toEqual(['NOT_A_ZIP']);
    const good = makeZip([{ name: 'a.docx', data: makeDocx() }]);
    expect(codes(inspectZip(good.subarray(0, good.length - 10), L).report)[0]).toMatch(/NOT_A_ZIP|CORRUPT/);
  });
  it('refuses ZIP64, encryption, and unusual compression methods', () => {
    expect(codes(inspectZip(makeZip([{ name: 'a.docx', data: makeDocx() }], { zip64: true }), L).report)).toEqual(['ZIP64']);
    expect(codes(inspectZip(makeZip([{ name: 'a.docx', data: makeDocx(), flags: 0x801 }]), L).report)).toEqual(['ENCRYPTED']);
    expect(codes(inspectZip(makeZip([{ name: 'a.docx', data: makeDocx(), method: 12 }]), L).report)).toEqual(['UNSUPPORTED_METHOD']);
  });
  it('refuses a directory that points outside the file', () => {
    const good = makeZip([{ name: 'a.docx', data: makeDocx() }]);
    const hacked = Buffer.from(good);
    hacked.writeUInt32LE(0x7fffff00, hacked.length - 22 + 16); // directory offset
    expect(codes(inspectZip(hacked, L).report)).toEqual(['CORRUPT']);
  });
  it('refuses an entry whose local header names something different', () => {
    const good = makeZip([{ name: 'aaaa.docx', data: makeDocx() }]);
    const hacked = Buffer.from(good);
    hacked.write('bbbb', 30); // local header name
    expect(codes(inspectZip(hacked, L).report)).toEqual(['CORRUPT']);
  });
});

describe('the whole ZIP fails closed', () => {
  it('writes nothing when any rule trips', () => {
    const dir = scratch();
    const report = runIntake(makeZip([{ name: 'good.docx', data: makeDocx() }, { name: 'mail.eml', data: buf('x') }]), L, dir);
    expect(report.accepted).toBe(false);
    expect(readdirSync(dir)).toEqual([]);
  });
  it('reports every problem at once, so an author can fix them in one go', () => {
    const { report } = inspectZip(makeZip([{ name: 'a.eml', data: buf('x') }, { name: 'b.exe', data: buf('x') }, { name: '../c.docx', data: makeDocx() }, { name: 'd.docm', data: buf('x') }]), L);
    expect(codes(report).sort()).toEqual(['EMAIL_FILE', 'FILE_TYPE', 'MACRO_FORMAT', 'PATH_ESCAPE']);
  });
});
