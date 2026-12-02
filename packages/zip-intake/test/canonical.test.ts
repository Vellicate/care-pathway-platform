import { describe, expect, it } from 'vitest';
import { TEST_TIER_LIMITS, classifyTarget, parseDocx, runIntake, type CanonicalElement } from '../src/index.js';
import { makeZip } from './zipmaker.js';
import { NS, anchorLink, bookmark, cb, choiceWithPicture, dd, docx, externalImage, fieldLink, inkWithPicture, inlineImage, link, p, png, sdtDropdown, sha, t, tbl, tf } from './docxmaker.js';

const parse = (body: string, o: Parameters<typeof docx>[1] = {}) => { const r = parseDocx(docx(body, o), 'T.docx'); return { ...r, els: (r.document?.elements ?? []) as CanonicalElement[] }; };
const of = <T extends CanonicalElement['type']>(els: CanonicalElement[], type: T) => els.filter((e): e is Extract<CanonicalElement, { type: T }> => e.type === type);

describe('text, headings and whitespace', () => {
  it('reads paragraphs with whitespace collapsed, and skips empty ones', () => {
    const { els } = parse(p(t('  Hello   world  ')) + p('') + p(t('Second')));
    expect(of(els, 'paragraph').map((e) => e.text)).toEqual(['Hello world', 'Second']);
  });
  it('recognises headings and titles by style', () => {
    const { els } = parse(p(t('Main'), 'Title') + p(t('Part'), 'Heading2') + p(t('Body'), 'Normal'));
    expect(of(els, 'heading').map((e) => [e.level, e.text])).toEqual([[1, 'Main'], [2, 'Part']]);
    expect(of(els, 'paragraph')).toHaveLength(1);
  });
  it('turns tabs and breaks into spaces, ignores deleted text, and keeps no formatting', () => {
    const { els } = parse(p(t('A', '<w:b/>') + '<w:r><w:tab/></w:r>' + t('B', '<w:i/>') + '<w:del><w:r><w:t>GONE</w:t></w:r></w:del>'));
    expect(of(els, 'paragraph')[0]!.text).toBe('A B');
  });
});

describe('dropdown form fields (the legacy fields the corpus uses)', () => {
  it('strips the "Select:" placeholder, keeps the option order, and labels from the text before it', () => {
    const { els } = parse(p(t('Fracture? ') + dd(['Select:', 'Yes. Compression fracture', 'No'])));
    const d = of(els, 'dropdown')[0]!;
    expect(d).toMatchObject({ label: 'Fracture?', options: ['Yes. Compression fracture', 'No'], placeholderStripped: true, defaultIndex: null, kind: 'form_field' });
    expect(of(els, 'paragraph')[0]!.text).toBe('Fracture?'); // the field's displayed result is not document text
  });
  it('keeps options when there is no placeholder, and resolves the default (adjusted for a stripped placeholder)', () => {
    expect(of(parse(p(t('Q ') + dd(['A', 'B', 'C'], { def: 1 }))).els, 'dropdown')[0]).toMatchObject({ options: ['A', 'B', 'C'], defaultIndex: 1, placeholderStripped: false });
    expect(of(parse(p(t('Q ') + dd(['Select:', 'Yes', 'No'], { def: 2 }))).els, 'dropdown')[0]).toMatchObject({ options: ['Yes', 'No'], defaultIndex: 1 });
    expect(of(parse(p(t('Q ') + dd(['Select:', 'Yes', 'No'], { result: 0 }))).els, 'dropdown')[0]!.defaultIndex).toBeNull(); // the placeholder selected means "nothing chosen"
    expect(of(parse(p(t('Q ') + dd(['A', 'B'], { def: 9 }))).els, 'dropdown')[0]!.defaultIndex).toBeNull(); // an out-of-range default is dropped
  });
  it('labels a field that stands alone from the nearest preceding text, and gives each field of a paragraph its own label', () => {
    const alone = parse(p(t('Loss of height')) + p(dd(['Select:', 'Yes', 'No'])));
    expect(of(alone.els, 'dropdown')[0]!.label).toBe('Loss of height');
    const two = parse(p(t('Right: ') + dd(['Select:', 'Yes', 'No']) + t(' Left: ') + dd(['Select:', 'Yes', 'No'])));
    expect(of(two.els, 'dropdown').map((d) => d.label)).toEqual(['Right:', 'Left:']);
  });
  it('detects laterality selectors by their option pattern', () => {
    expect(of(parse(p(t('Side ') + dd(['Select:', 'Right', 'Left', 'Both']))).els, 'laterality')[0]).toMatchObject({ options: ['Right', 'Left', 'Both'], label: 'Side' });
    expect(of(parse(p(t('Side ') + dd(['Right', 'Left']))).els, 'laterality')).toHaveLength(1);
    expect(of(parse(p(t('Side ') + dd(['Right', 'Left', 'Neither']))).els, 'dropdown')).toHaveLength(1);
    expect(of(parse(p(t('Side ') + dd(['Right', 'Left', 'Both']))).els, 'dropdown')).toHaveLength(0);
  });
});

describe('text fields and checkboxes', () => {
  it('reads text fields with their label and default', () => {
    const { els } = parse(p(t('Name of drug ') + tf()) + p(t('Dose ') + tf('5 mg')));
    expect(of(els, 'text_field').map((f) => [f.label, f.defaultText])).toEqual([['Name of drug', ''], ['Dose', '5 mg']]);
  });
  it('reads checkboxes (none in the corpus, supported anyway)', () => {
    const { els } = parse(p(t('Tick ') + cb('1')) + p(t('Untick ') + cb('0')) + p(t('Bare ') + cb()));
    expect(of(els, 'checkbox').map((c) => [c.label, c.defaultChecked])).toEqual([['Tick', true], ['Untick', false], ['Bare', true]]);
  });
});

describe('links (never followed, only classified)', () => {
  const rels = [
    { id: 'rId1', target: 'Treatment.docx', external: true },
    { id: 'rId2', target: 'file:///Users/vs/Desktop/Care%20pathways/STD.docx', external: true },
    { id: 'rId3', target: 'https://www.example.org/guide', external: true },
    { id: 'rId4', target: '../Annotations/Bohler%27s%20angle.docx', external: true },
    { id: 'rId5', target: 'C:\\Users\\x\\y.docx', external: true },
    { id: 'rId6', target: '/Users/x/y.docx', external: true },
    { id: 'rId7', target: 'mailto:someone@example.org', external: true },
  ];
  it('classifies relative, absolute and external targets, and decodes percent-encoding without losing the raw form', () => {
    const { els } = parse(p(link('rId1', 'Treatment') + link('rId2', 'STD') + link('rId4', "Bohler's angle") + link('rId5', 'drive') + link('rId6', 'unix')), { rels });
    const l = of(els, 'link');
    expect(l.map((x) => x.class)).toEqual(['relative', 'absolute', 'relative', 'absolute', 'absolute']);
    expect(l[1]).toMatchObject({ target: 'file:///Users/vs/Desktop/Care%20pathways/STD.docx', targetDecoded: 'file:///Users/vs/Desktop/Care pathways/STD.docx', text: 'STD' });
    expect(l[2]!.targetDecoded).toBe("../Annotations/Bohler's angle.docx");
  });
  it('turns web addresses into references, never links to follow', () => {
    const { els } = parse(p(link('rId3', 'Guide') + link('rId7', 'Mail')), { rels });
    expect(of(els, 'reference').map((r) => [r.text, r.target])).toEqual([['Guide', 'https://www.example.org/guide'], ['Mail', 'mailto:someone@example.org']]);
    expect(of(els, 'link')).toHaveLength(0);
  });
  it('classifies targets directly, including odd schemes (recorded, never fetched)', () => {
    expect(['#x', 'https://a.b', 'ftp://a.b', 'mailto:a@b.c', 'file:///a', 'C:\\a', '/a', '\\\\server\\share', 'javascript:alert(1)', 'data:text/html,x', 'Folder/File.docx', 'File.docx', '../X.docx'].map(classifyTarget))
      .toEqual(['anchor', 'external', 'external', 'external', 'absolute', 'absolute', 'absolute', 'absolute', 'external', 'external', 'relative', 'relative', 'relative']);
  });
  it('checks that an anchor points at a real bookmark', () => {
    const { els } = parse(p(bookmark('bm1') + t('Target')) + p(anchorLink('bm1', 'ok') + anchorLink('nowhere', 'broken')));
    expect(of(els, 'link').map((l) => [l.target, l.class, l.anchorExists])).toEqual([['#bm1', 'anchor', true], ['#nowhere', 'anchor', false]]);
  });
  it('reads link fields written as field codes (HYPERLINK and the linked-document LINK field)', () => {
    const { els } = parse(p(fieldLink('HYPERLINK "https://ex.example.org/a"', 'Visit')) + p(fieldLink('HYPERLINK "Olfactory%201.docx"', 'Olfactory')) + p(fieldLink('LINK Word.Document.12 "/Users/vs/Desktop/x.docx" "" \\a \\p', '')));
    expect(of(els, 'reference')[0]).toMatchObject({ text: 'Visit', target: 'https://ex.example.org/a' });
    expect(of(els, 'link').map((l) => [l.class, l.targetDecoded])).toEqual([['relative', 'Olfactory 1.docx'], ['absolute', '/Users/vs/Desktop/x.docx']]);
  });
  it('keeps link text in the paragraph, and records a link to a missing relationship as an issue', () => {
    const r = parse(p(t('See ') + link('rId1', 'Treatment') + t(' now') + link('rId99', 'lost')), { rels });
    expect(of(r.els, 'paragraph')[0]!.text).toBe('See Treatment nowlost');
    expect(r.document!.issues.map((i) => i.code)).toEqual(['UNRESOLVED_RELATIONSHIP']);
    expect(of(r.els, 'link')).toHaveLength(1);
  });
});

describe('tables', () => {
  it('reads cell text and keeps fields inside cells', () => {
    const { els } = parse(tbl([['A', 'B'], ['C', 'D']]) + `<w:tbl><w:tr><w:tc>${p(t('Dose ') + tf())}</w:tc></w:tr></w:tbl>`);
    expect(of(els, 'table')[0]!.rows).toEqual([['A', 'B'], ['C', 'D']]);
    expect(of(els, 'table')[1]!.rows).toEqual([['Dose']]);
    expect(of(els, 'text_field')[0]!.label).toBe('Dose');
  });
});

describe('pictures (H-08)', () => {
  const rel = (id: string, name = 'media/image1.png', external = false) => ({ id, target: name, external });
  it('records the picture hash, size and dimensions', () => {
    const img = png(40, 30);
    const { els } = parse(p(inlineImage('rId1')), { rels: [rel('rId1')], media: [{ name: 'media/image1.png', data: img }] });
    expect(of(els, 'image')[0]).toMatchObject({ hash: sha(img), size: img.length, width: 40, height: 30, format: 'png', external: false });
  });
  it('takes the rendered picture of an ink annotation from the fallback, once, and counts the ink', () => {
    const img = png(10, 10);
    const r = parse(p(inkWithPicture('rId2', 'rId1')), { rels: [rel('rId1')], media: [{ name: 'media/image1.png', data: img }] });
    expect(of(r.els, 'image')).toHaveLength(1);
    expect(r.document!.stats.inkAnnotations).toBe(1);
  });
  it('does not count a picture twice when both branches of the wrapper have it', () => {
    const r = parse(p(choiceWithPicture('rId1')), { rels: [rel('rId1')], media: [{ name: 'media/image1.png', data: png(10, 10) }] });
    expect(of(r.els, 'image')).toHaveLength(1);
  });
  it('records an externally linked picture and never fetches it', () => {
    const r = parse(p(externalImage('rId1')), { rels: [{ id: 'rId1', target: 'https://tracker.example.org/pixel.png', external: true }] });
    expect(of(r.els, 'image')[0]).toMatchObject({ external: true, hash: null });
    expect(r.document!.issues.map((i) => i.code)).toContain('EXTERNAL_IMAGE');
  });
  it('refuses damaged pictures, other picture types and unreasonable sizes', () => {
    const bad = (data: Buffer) => parse(p(inlineImage('rId1')), { rels: [rel('rId1')], media: [{ name: 'media/image1.png', data }] });
    expect(bad(Buffer.from('this is not a picture at all, just text')).problems[0]).toMatchObject({ code: 'IMAGE_REFUSED' });
    expect(bad(png(30000, 30000)).problems[0]!.message).toMatch(/dimensions/);
    expect(bad(Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>')).problems[0]!.message).toMatch(/PNG, JPEG or GIF/);
    expect(bad(png(10, 10).subarray(0, 40)).problems[0]!.message).toMatch(/damaged|cut short/);
    expect(bad(Buffer.alloc(11 * 1024 * 1024, 1)).problems[0]!.message).toMatch(/larger than allowed/);
  });
  it('treats a missing picture part as an issue, and a part path that leaves the package as damage', () => {
    const missing = parse(p(inlineImage('rId1')), { rels: [rel('rId1', 'media/gone.png')] });
    expect(missing.document!.issues.map((i) => i.code)).toEqual(['MISSING_PICTURE']);
    const escape = parse(p(inlineImage('rId1')), { rels: [rel('rId1', '../../../evil.png')] });
    expect(escape.problems[0]).toMatchObject({ code: 'DOCX_CORRUPT' });
  });
});

describe('content controls (not present in the corpus; supported for later)', () => {
  it('reads dropdown and text content controls and checkboxes, without reading their placeholder text', () => {
    const r = parse(p(t('Pick ') + sdtDropdown(['Yes', 'No']).replace(/<w:sdtContent>.*<\/w:sdtContent>/, '<w:sdtContent/>')) + sdtDropdown(['A', 'B']) + `<w:sdt><w:sdtPr><w:text/></w:sdtPr><w:sdtContent>${p(t('type here'))}</w:sdtContent></w:sdt>`
      + `<w:sdt><w:sdtPr><w14:checkbox><w14:checked w14:val="1"/></w14:checkbox></w:sdtPr><w:sdtContent>${p(t('x'))}</w:sdtContent></w:sdt>`);
    expect(of(r.els, 'dropdown').map((d) => [d.kind, d.options])).toEqual([['content_control', ['Yes', 'No']], ['content_control', ['A', 'B']]]);
    expect(of(r.els, 'text_field')).toHaveLength(1);
    expect(of(r.els, 'checkbox')[0]!.defaultChecked).toBe(true);
    expect(JSON.stringify(r.els)).not.toContain('chosen text');
  });
  it('reads the content of an unrecognised content control as ordinary text', () => {
    const { els } = parse(`<w:sdt><w:sdtPr><w:date/></w:sdtPr><w:sdtContent>${p(t('a date'))}</w:sdtContent></w:sdt>`);
    expect(of(els, 'paragraph')[0]!.text).toBe('a date');
  });
});

describe('content hash (DP-04 section 6)', () => {
  const hashOf = (body: string, o: Parameters<typeof docx>[1] = {}) => parseDocx(docx(body, o), 'x.docx').document!.contentHash;
  it('ignores formatting, whitespace-only differences and the file name', () => {
    const a = hashOf(p(t('Hello world')) + p(t('Q ') + dd(['Select:', 'Yes', 'No'])));
    const b = parseDocx(docx(p(t('Hello', '<w:b/>') + t('   world  ', '<w:i/>')) + p(t('Q    ') + dd(['Select:', 'Yes', 'No']))), 'other name.docx').document!.contentHash;
    expect(a).toBe(b);
  });
  it('changes with text, option order, link target (after normalisation) and pictures', () => {
    const base = hashOf(p(t('Q ') + dd(['Yes', 'No'])));
    expect(hashOf(p(t('Q ') + dd(['No', 'Yes'])))).not.toBe(base);
    expect(hashOf(p(t('Different ') + dd(['Yes', 'No'])))).not.toBe(base);
    const r1 = [{ id: 'rId1', target: 'Folder/My%20File.docx', external: true }]; const r2 = [{ id: 'rId1', target: 'folder\\my file.docx', external: true }];
    expect(hashOf(p(link('rId1', 'x')), { rels: r1 })).toBe(hashOf(p(link('rId1', 'x')), { rels: r2 }));
    expect(hashOf(p(link('rId1', 'x')), { rels: r1 })).not.toBe(hashOf(p(link('rId1', 'x')), { rels: [{ id: 'rId1', target: 'Other.docx', external: true }] }));
    const pic = (seed: number) => hashOf(p(inlineImage('rId1')), { rels: [{ id: 'rId1', target: 'media/image1.png' }], media: [{ name: 'media/image1.png', data: png(5, 5, seed) }] });
    expect(pic(1)).not.toBe(pic(2));
    expect(pic(1)).toBe(pic(1));
  });
});

describe('provenance', () => {
  it('records the file hash, paragraph and run of every element', () => {
    const buf = docx(p(t('First')) + p(t('Second')) + p(t('Q ') + dd(['A', 'B'])));
    const d = parseDocx(buf, 'dir/Q.docx').document!;
    const field = d.elements.find((e) => e.type === 'dropdown')!;
    expect(field.prov).toMatchObject({ file: 'dir/Q.docx', fileSha256: sha(buf), paragraph: 2 });
    expect(field.prov.run).toBe(2);
    expect(d.sha256).toBe(sha(buf));
  });
});

describe('statistics', () => {
  it('counts what it found', () => {
    const d = parse(p(t('Title here'), 'Heading1') + p(t('Side ') + dd(['Select:', 'Right', 'Left', 'Both'])) + p(t('Q ') + dd(['Select:', 'Yes', 'No'])) + p(t('N ') + tf()) + tbl([['a']]), {}).document!;
    expect(d.stats).toMatchObject({ headings: 1, dropdowns: 1, lateralitySelectors: 1, placeholdersStripped: 2, textFields: 1, tables: 1 });
  });
});

describe('H-06 hostile XML inside a Word file', () => {
  const raw = (xml: string) => parseDocx(docx('', { rawDocument: xml }), 'x.docx');
  it('refuses a document type declaration and entity attacks, with a plain reason', () => {
    const r = raw(`<?xml version="1.0"?><!DOCTYPE d [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><w:document ${NS}><w:body><w:p><w:r><w:t>&xxe;</w:t></w:r></w:p></w:body></w:document>`);
    expect(r.document).toBeNull();
    expect(r.problems[0]).toMatchObject({ code: 'XML_REFUSED' });
    expect(r.problems[0]!.message).toMatch(/refused for safety/);
  });
  it('refuses the billion laughs, deep nesting, and a custom entity reference', () => {
    expect(raw('<?xml version="1.0"?><!DOCTYPE l [<!ENTITY a "aaaa"><!ENTITY b "&a;&a;&a;&a;">]><l>&b;</l>').problems[0]!.code).toBe('XML_REFUSED');
    expect(raw(`<w:document ${NS}><w:body>${'<w:sdt>'.repeat(300)}${'</w:sdt>'.repeat(300)}</w:body></w:document>`).problems[0]!.code).toBe('XML_REFUSED');
    expect(raw(`<w:document ${NS}><w:body><w:p><w:r><w:t>x &custom; y</w:t></w:r></w:p></w:body></w:document>`).problems[0]!.code).toBe('XML_REFUSED');
    expect(raw(`<w:document ${NS}><w:body><w:p><w:r><w:t>a & b</w:t></w:r></w:p></w:body></w:document>`).problems[0]!.code).toBe('XML_REFUSED');
  });
  it('refuses a main part that is not a Word document, or has no main part', () => {
    expect(raw('<root/>').problems[0]!.code).toBe('DOCX_CORRUPT');
    const noMain = makeZip([{ name: '[Content_Types].xml', data: Buffer.from('<Types/>') }, { name: 'word/other.xml', data: Buffer.from('<a/>') }]);
    expect(parseDocx(noMain, 'x.docx').problems[0]!.code).toBe('DOCX_CORRUPT');
  });
});

describe('in the importer pipeline', () => {
  const pipeline = (docs: Record<string, Buffer>) => runIntake(makeZip(Object.entries(docs).map(([name, data]) => ({ name, data }))), TEST_TIER_LIMITS, require('node:fs').mkdtempSync(require('node:path').join(require('node:os').tmpdir(), 'pl-')));
  it('adds a per-document summary (counts and content hash, not the content) to the report', () => {
    const report = pipeline({ 'a.docx': docx(p(t('Q ') + dd(['Select:', 'Yes', 'No'])) + p(t('N ') + tf())), 'b.docx': docx(p(t('Plain'))) });
    expect(report.accepted).toBe(true);
    expect(report.documents!.map((d) => d.path)).toEqual(['a.docx', 'b.docx']);
    expect(report.documents![0]!.stats).toMatchObject({ dropdowns: 1, textFields: 1, placeholdersStripped: 1 });
    expect(report.documents![0]!.contentHash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(report)).not.toContain('Plain'); // the text itself stays out of the report
  });
  it('refuses the whole upload when a Word file has hostile XML, a bad picture, and says which file', () => {
    const evil = docx('', { rawDocument: '<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x "y">]><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body/></w:document>' });
    const badPic = docx(p(inlineImage('rId1')), { rels: [{ id: 'rId1', target: 'media/image1.png' }], media: [{ name: 'media/image1.png', data: Buffer.from('not a picture, just some text bytes') }] });
    const report = pipeline({ 'good.docx': docx(p(t('ok'))), 'evil.docx': evil, 'pic.docx': badPic });
    expect(report.accepted).toBe(false);
    expect(report.refusals.map((r) => r.code).sort()).toEqual(['IMAGE_REFUSED', 'XML_REFUSED']);
    expect(report.refusals.every((r) => /evil\.docx|pic\.docx/.test(r.message))).toBe(true);
    expect(report.documents).toBeUndefined();
  });
});
