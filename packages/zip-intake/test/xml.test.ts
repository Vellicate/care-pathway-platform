import { describe, expect, it } from 'vitest';
import { XML_LIMITS, XmlRefusedError, attr, descendants, first, kids, parseXml, textOf } from '../src/canonical/xml.js';

const code = (xml: string, limits = XML_LIMITS) => { try { parseXml(xml, limits); return 'ok'; } catch (e) { return e instanceof XmlRefusedError ? e.code : 'other'; } };
const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';

describe('H-06 XML attacks are refused outright', () => {
  it('refuses any document type declaration', () => {
    expect(code('<?xml version="1.0"?><!DOCTYPE d [<!ENTITY x "y">]><d>&x;</d>')).toBe('DOCTYPE');
    expect(code('<!DOCTYPE d><d/>')).toBe('DOCTYPE');
  });
  it('refuses the "billion laughs" entity expansion and external entities, which need a declaration', () => {
    const laughs = '<?xml version="1.0"?><!DOCTYPE lolz [<!ENTITY lol "lol"><!ENTITY lol2 "&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;&lol;">]><lolz>&lol2;</lolz>';
    expect(code(laughs)).toBe('DOCTYPE');
    expect(code('<?xml version="1.0"?><!DOCTYPE d [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><d>&xxe;</d>')).toBe('DOCTYPE');
    expect(code('<d xmlns:x="u"><!ENTITY e "v"></d>')).toBe('DOCTYPE');
  });
  it('refuses a reference to anything but the five standard entities and valid numeric ones', () => {
    expect(code('<d>&custom;</d>')).toBe('ENTITY');
    expect(code('<d>&#0;</d>')).toBe('ENTITY');
    expect(code('<d>&#xD800;</d>')).toBe('ENTITY');
    expect(code('<d a="&xxe;"/>')).toBe('ENTITY');
    expect(code('<d>a & b</d>')).toBe('MALFORMED');
    expect(code('<d>a &lt b</d>')).toBe('MALFORMED');
    expect(code('<d>&amp;lt;</d>')).toBe('ok'); // an escaped ampersand followed by text is fine, and is not expanded twice
    expect(textOf(parseXml('<d>&amp;lt;</d>'))).toBe('&lt;');
  });
  it('refuses processing instructions other than the opening declaration', () => {
    expect(code('<d><?php echo 1 ?></d>')).toBe('INSTRUCTION');
    expect(code('<d/><?xml-stylesheet href="x"?>')).toBe('INSTRUCTION');
  });
  it('refuses deep nesting, too many parts, too many attributes, huge names and huge input', () => {
    const deep = '<a>'.repeat(200) + '</a>'.repeat(200);
    expect(code(deep)).toBe('DEPTH');
    expect(code(`<r>${'<i/>'.repeat(50)}</r>`, { ...XML_LIMITS, maxNodes: 20 })).toBe('NODES');
    expect(code(`<r ${Array.from({ length: 70 }, (_, i) => `a${i}="1"`).join(' ')}/>`)).toBe('ATTRIBUTES');
    expect(code(`<${'n'.repeat(300)}/>`)).toBe('NAME');
    expect(code('<r>x</r>', { ...XML_LIMITS, maxBytes: 3 })).toBe('SIZE');
  });
  it('refuses malformed XML: mismatched or unclosed tags, bare text, two roots, bad attributes, undeclared prefixes', () => {
    for (const bad of ['<a><b></a></b>', '<a>', 'text', '<a/><b/>', '<a b=c/>', '<a b="1" b="2"/>', '<a b="<"/>', '<x:a/>', '<a', '<a></b>', '']) expect(code(bad), bad).not.toBe('ok');
  });
  it('refuses UTF-16 input, and null characters', () => {
    expect(() => parseXml(Buffer.from([0xff, 0xfe, 0x3c, 0x00]))).toThrow(XmlRefusedError);
    expect(code('<a>\u0000</a>')).toBe('MALFORMED');
  });
});

describe('reading ordinary XML', () => {
  it('reads elements, attributes, text, comments and CDATA, and decodes the standard entities', () => {
    const r = parseXml('<?xml version="1.0" encoding="UTF-8"?><!-- c --><a x="1 &amp; 2"><b>t &lt;1&gt; &#65;&#x42;</b><![CDATA[<raw>]]></a>');
    expect(r.local).toBe('a');
    expect(attr(r, '', 'x')).toBe('1 & 2');
    expect(textOf(r)).toBe('t <1> AB<raw>');
  });
  it('resolves namespaces, so a different prefix for the same namespace still matches', () => {
    const a = parseXml(`<w:doc xmlns:w="${W}"><w:p w:val="1"/></w:doc>`);
    const b = parseXml(`<q:doc xmlns:q="${W}"><q:p q:val="1"/></q:doc>`);
    const c = parseXml(`<doc xmlns="${W}"><p xmlns:z="${W}" z:val="1"/></doc>`);
    for (const r of [a, b, c]) {
      expect(r.ns).toBe(W);
      const p = first(r, W, 'p')!;
      expect(attr(p, W, 'val')).toBe('1');
      expect(kids(r, W, 'p')).toHaveLength(1);
    }
  });
  it('finds descendants anywhere in the tree', () => {
    const r = parseXml(`<a xmlns="${W}"><b><c/><d><c/></d></b></a>`);
    expect(descendants(r, W, 'c')).toHaveLength(2);
  });
  it('keeps whitespace inside elements and accepts a byte-order mark', () => {
    expect(textOf(parseXml('\uFEFF<a> x  y </a>'))).toBe(' x  y ');
    expect(textOf(parseXml(Buffer.from('<a>é</a>', 'utf8')))).toBe('é');
  });
});
