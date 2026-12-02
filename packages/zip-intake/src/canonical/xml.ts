/**
 * A strict, small XML reader for Word documents (DP-04 H-06). Word files never need a document type declaration or
 * custom entities, so this reader REFUSES them outright: no entity expansion and no external entities are possible.
 * Only the five predefined entities and numeric character references are understood. Size, depth, node and
 * attribute limits are enforced while reading. Namespaces are resolved, so matching does not depend on the prefixes
 * a document happens to use.
 */
export interface XmlLimits {
  readonly maxBytes: number;
  readonly maxDepth: number;
  readonly maxNodes: number;
  readonly maxAttributes: number;
  readonly maxNameLength: number;
}
export const XML_LIMITS: XmlLimits = { maxBytes: 20 * 1024 * 1024, maxDepth: 128, maxNodes: 1_000_000, maxAttributes: 64, maxNameLength: 256 };

export type XmlRefusalCode = 'DOCTYPE' | 'ENTITY' | 'DEPTH' | 'SIZE' | 'NODES' | 'ATTRIBUTES' | 'MALFORMED' | 'INSTRUCTION' | 'NAME' | 'ENCODING';
export class XmlRefusedError extends Error {
  constructor(readonly code: XmlRefusalCode, message: string) {
    super(message);
    this.name = 'XmlRefusedError';
  }
}

export interface XmlElement {
  readonly ns: string;
  readonly local: string;
  /** Attributes keyed by "namespaceUri|localName" (no namespace: "|localName"). */
  readonly attrs: ReadonlyMap<string, string>;
  readonly children: XmlChild[];
}
export type XmlChild = XmlElement | string;

const NAME_START = /[A-Za-z_:\u00C0-\uFFFF]/;
const NAME_CHAR = /[A-Za-z0-9_:.\-\u00B7\u00C0-\uFFFF]/;
const refuse = (code: XmlRefusalCode, m: string) => new XmlRefusedError(code, m);

function isXmlChar(cp: number): boolean {
  return cp === 0x9 || cp === 0xa || cp === 0xd || (cp >= 0x20 && cp <= 0xd7ff) || (cp >= 0xe000 && cp <= 0xfffd) || (cp >= 0x10000 && cp <= 0x10ffff);
}

function decodeEntities(s: string): string {
  if (!s.includes('&')) return s;
  const out = s.replace(/&([A-Za-z0-9#]{1,10});/g, (_whole, body: string) => {
    switch (body) {
      case 'lt': return '<';
      case 'gt': return '>';
      case 'amp': return '&';
      case 'quot': return '"';
      case 'apos': return "'";
    }
    const m = /^#(?:x([0-9A-Fa-f]{1,6})|([0-9]{1,7}))$/.exec(body);
    if (!m) throw refuse('ENTITY', `The reference "&${body};" is not allowed (only the five standard ones and numeric ones are).`);
    const cp = m[1] ? parseInt(m[1], 16) : parseInt(m[2]!, 10);
    if (!isXmlChar(cp)) throw refuse('ENTITY', 'A numeric character reference is not a valid character.');
    return String.fromCodePoint(cp);
  });
  // Anything with an "&" left over was not a complete, valid reference. (Decoded text cannot be mistaken for it:
  // a decoded "&amp;lt;" is "&lt;" in the output, so check the source, not the output.)
  const stripped = s.replace(/&([A-Za-z0-9#]{1,10});/g, '');
  if (stripped.includes('&')) throw refuse('MALFORMED', 'A "&" is not part of a complete reference.');
  return out;
}

interface Scope { readonly map: Map<string, string> }

export function parseXml(input: Buffer | string, limits: XmlLimits = XML_LIMITS): XmlElement {
  let text: string;
  if (typeof input === 'string') {
    if (Buffer.byteLength(input) > limits.maxBytes) throw refuse('SIZE', 'The XML is larger than allowed.');
    text = input;
  } else {
    if (input.length > limits.maxBytes) throw refuse('SIZE', 'The XML is larger than allowed.');
    if (input.length >= 2 && ((input[0] === 0xff && input[1] === 0xfe) || (input[0] === 0xfe && input[1] === 0xff))) throw refuse('ENCODING', 'Only UTF-8 XML is accepted.');
    text = input.toString('utf8');
  }
  if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
  if (text.includes('\u0000')) throw refuse('MALFORMED', 'The XML contains a null character.');

  const n = text.length;
  let i = 0;
  let nodes = 0;
  let root: XmlElement | null = null;
  const stack: { el: XmlElement; name: string; scope: Scope }[] = [];
  const rootScope: Scope = { map: new Map([['xml', 'http://www.w3.org/XML/1998/namespace']]) };
  const countNode = () => { if (++nodes > limits.maxNodes) throw refuse('NODES', 'The XML has too many parts.'); };

  const readName = (): string => {
    const start = i;
    if (i >= n || !NAME_START.test(text[i]!)) throw refuse('MALFORMED', 'A name was expected.');
    while (i < n && NAME_CHAR.test(text[i]!)) i++;
    if (i - start > limits.maxNameLength) throw refuse('NAME', 'A name is too long.');
    return text.slice(start, i);
  };
  const skipSpace = () => { while (i < n && /[ \t\r\n]/.test(text[i]!)) i++; };
  const resolve = (scope: Scope, prefix: string): string => {
    const uri = scope.map.get(prefix);
    if (uri === undefined) {
      if (prefix === '') return '';
      throw refuse('MALFORMED', `The prefix "${prefix}" is not declared.`);
    }
    return uri;
  };

  while (i < n) {
    if (text[i] !== '<') {
      const end = text.indexOf('<', i);
      const raw = text.slice(i, end === -1 ? n : end);
      i = end === -1 ? n : end;
      if (stack.length === 0) { if (raw.trim() !== '') throw refuse('MALFORMED', 'Text outside the document element.'); continue; }
      const decoded = decodeEntities(raw);
      countNode();
      const kids = stack[stack.length - 1]!.el.children;
      if (typeof kids[kids.length - 1] === 'string') kids[kids.length - 1] = (kids[kids.length - 1] as string) + decoded; else kids.push(decoded);
      continue;
    }
    if (text.startsWith('<!--', i)) {
      const end = text.indexOf('-->', i + 4);
      if (end === -1) throw refuse('MALFORMED', 'A comment is not closed.');
      i = end + 3; continue;
    }
    if (text.startsWith('<![CDATA[', i)) {
      const end = text.indexOf(']]>', i + 9);
      if (end === -1) throw refuse('MALFORMED', 'A CDATA section is not closed.');
      if (stack.length === 0) throw refuse('MALFORMED', 'CDATA outside the document element.');
      countNode();
      const kids = stack[stack.length - 1]!.el.children;
      const cd = text.slice(i + 9, end);
      if (typeof kids[kids.length - 1] === 'string') kids[kids.length - 1] = (kids[kids.length - 1] as string) + cd; else kids.push(cd);
      i = end + 3; continue;
    }
    if (text.startsWith('<!', i)) throw refuse(/^<!(DOCTYPE|ENTITY|ELEMENT|ATTLIST|NOTATION)/i.test(text.slice(i, i + 12)) ? 'DOCTYPE' : 'MALFORMED', 'Document type declarations and entity definitions are not allowed in Word files.');
    if (text.startsWith('<?', i)) {
      if (i !== 0 || !text.startsWith('<?xml', i)) throw refuse('INSTRUCTION', 'Processing instructions are not allowed.');
      const end = text.indexOf('?>', i);
      if (end === -1) throw refuse('MALFORMED', 'The XML declaration is not closed.');
      i = end + 2; continue;
    }
    if (text.startsWith('</', i)) {
      i += 2;
      const name = readName(); skipSpace();
      if (text[i] !== '>') throw refuse('MALFORMED', 'A closing tag is not finished.');
      i++;
      const top = stack.pop();
      if (!top || top.name !== name) throw refuse('MALFORMED', `The closing tag "${name}" does not match.`);
      continue;
    }
    // start tag
    i++;
    const qname = readName();
    const rawAttrs: { name: string; value: string }[] = [];
    for (;;) {
      skipSpace();
      if (i >= n) throw refuse('MALFORMED', 'A tag is not finished.');
      if (text[i] === '>' || text[i] === '/') break;
      const an = readName(); skipSpace();
      if (text[i] !== '=') throw refuse('MALFORMED', 'An attribute has no value.');
      i++; skipSpace();
      const q = text[i];
      if (q !== '"' && q !== "'") throw refuse('MALFORMED', 'An attribute value is not quoted.');
      const end = text.indexOf(q, i + 1);
      if (end === -1) throw refuse('MALFORMED', 'An attribute value is not closed.');
      const rawValue = text.slice(i + 1, end);
      if (rawValue.includes('<')) throw refuse('MALFORMED', 'An attribute value contains "<".');
      i = end + 1;
      if (rawAttrs.length >= limits.maxAttributes) throw refuse('ATTRIBUTES', 'An element has too many attributes.');
      if (rawAttrs.some((a) => a.name === an)) throw refuse('MALFORMED', 'An attribute appears twice.');
      rawAttrs.push({ name: an, value: decodeEntities(rawValue) });
    }
    const selfClose = text[i] === '/';
    if (selfClose) { i++; if (text[i] !== '>') throw refuse('MALFORMED', 'A tag is not finished.'); }
    i++;
    if (stack.length >= limits.maxDepth) throw refuse('DEPTH', 'The XML is nested too deeply.');
    countNode();

    const parentScope = stack.length > 0 ? stack[stack.length - 1]!.scope : rootScope;
    let scope = parentScope;
    for (const a of rawAttrs) {
      if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) {
        if (scope === parentScope) scope = { map: new Map(parentScope.map) };
        scope.map.set(a.name === 'xmlns' ? '' : a.name.slice(6), a.value);
      }
    }
    const colon = qname.indexOf(':');
    const ns = resolve(scope, colon === -1 ? '' : qname.slice(0, colon));
    const local = colon === -1 ? qname : qname.slice(colon + 1);
    const attrs = new Map<string, string>();
    for (const a of rawAttrs) {
      if (a.name === 'xmlns' || a.name.startsWith('xmlns:')) continue;
      const c = a.name.indexOf(':');
      attrs.set(`${c === -1 ? '' : resolve(scope, a.name.slice(0, c))}|${c === -1 ? a.name : a.name.slice(c + 1)}`, a.value);
    }
    const el: XmlElement = { ns, local, attrs, children: [] };
    if (stack.length > 0) stack[stack.length - 1]!.el.children.push(el);
    else if (root) throw refuse('MALFORMED', 'More than one document element.');
    else root = el;
    if (!selfClose) stack.push({ el, name: qname, scope });
  }
  if (stack.length > 0) throw refuse('MALFORMED', 'The XML ends before every element is closed.');
  if (!root) throw refuse('MALFORMED', 'The XML has no document element.');
  return root;
}

/** Helpers for reading the tree. */
export const isEl = (c: XmlChild | undefined): c is XmlElement => typeof c === 'object' && c !== null;
export const kids = (e: XmlElement, ns: string, local: string): XmlElement[] => e.children.filter((c): c is XmlElement => isEl(c) && c.ns === ns && c.local === local);
export const first = (e: XmlElement, ns: string, local: string): XmlElement | undefined => kids(e, ns, local)[0];
export const attr = (e: XmlElement, ns: string, local: string): string | undefined => e.attrs.get(`${ns}|${local}`);
export function textOf(e: XmlElement): string {
  return e.children.map((c) => (typeof c === 'string' ? c : textOf(c))).join('');
}
export function descendants(e: XmlElement, ns: string, local: string, out: XmlElement[] = []): XmlElement[] {
  for (const c of e.children) if (isEl(c)) { if (c.ns === ns && c.local === local) out.push(c); descendants(c, ns, local, out); }
  return out;
}
