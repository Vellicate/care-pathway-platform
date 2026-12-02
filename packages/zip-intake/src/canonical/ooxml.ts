import { createHash } from 'node:crypto';
import { DOCX_LIMITS } from '../limits.js';
import { ZipFormatError, readCentralDirectory, readEntryData, type ZipEntry } from '../zip.js';
import { contentHash, norm } from './hash.js';
import { IMAGE_LIMITS, inspectImage } from './images.js';
import { DocxParseError, type CanonicalDocument, type CanonicalElement, type DocumentIssue, type DocumentStats, type LinkClass, type Provenance } from './types.js';
import { XML_LIMITS, XmlRefusedError, attr, descendants, first, isEl, kids, parseXml, textOf, type XmlChild, type XmlElement } from './xml.js';

const W = 'http://schemas.openxmlformats.org/wordprocessingml/2006/main';
const R = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const A = 'http://schemas.openxmlformats.org/drawingml/2006/main';
const MC = 'http://schemas.openxmlformats.org/markup-compatibility/2006';
const V = 'urn:schemas-microsoft-com:vml';
const W14 = 'http://schemas.microsoft.com/office/word/2010/wordml';
const RELS = 'http://schemas.openxmlformats.org/package/2006/relationships';

interface Rel { readonly target: string; readonly external: boolean }

const safeDecode = (s: string): string => { try { return decodeURIComponent(s); } catch { return s; } };

/** Link classes per DP-04 section 5. A link is never followed here; this only names what kind of target it is. */
export function classifyTarget(raw: string): LinkClass {
  const t = raw.trim();
  if (t.startsWith('#')) return 'anchor';
  if (/^(https?|ftp):\/\//i.test(t) || /^(mailto|tel):/i.test(t)) return 'external';
  if (/^file:/i.test(t) || /^[A-Za-z]:[\\/]/.test(t) || t.startsWith('/') || t.startsWith('\\')) return 'absolute';
  if (/^[A-Za-z][A-Za-z0-9+.-]*:/.test(t)) return 'external'; // any other scheme: recorded, never fetched
  return 'relative';
}

function resolvePart(target: string): string {
  const parts: string[] = [];
  const base = target.replace(/\\/g, '/').startsWith('/') ? target.replace(/\\/g, '/').slice(1).split('/') : ['word', ...target.replace(/\\/g, '/').split('/')];
  for (const seg of base) {
    if (seg === '' || seg === '.') continue;
    if (seg === '..') { if (parts.length === 0) throw new DocxParseError('DOCX_CORRUPT', 'The Word file has a part that points outside the document package.'); parts.pop(); continue; }
    parts.push(seg);
  }
  return parts.join('/');
}

interface Field { phase: 'instr' | 'result'; instr: string; kind: 'form' | 'hyperlink' | 'link' | 'unknown'; ff: XmlElement | undefined; result: string; run: number; para: number }
interface ParaState { index: number; run: number; text: string; segment: string; inner: CanonicalElement[] }

interface Ctx { buf: Buffer; path: string; sha: string; rels: Map<string, Rel>; entries: Map<string, ZipEntry> }

const boolVal = (v: string | undefined): boolean => v === undefined ? true : !/^(0|false|off)$/i.test(v);
const hasLocal = (e: XmlElement, local: string): boolean => e.children.some((c) => isEl(c) && (c.local === local || hasLocal(c, local)));
const LAT = new Set(['right', 'left', 'both', 'bilateral']);

class Walker {
  readonly out: CanonicalElement[] = [];
  readonly issues: DocumentIssue[] = [];
  paragraphCount = 0;
  ink = 0;
  private fields: Field[] = [];
  private lastText = '';
  private cur: ParaState = { index: 0, run: 0, text: '', segment: '', inner: [] };
  private linkStack: { text: string }[] = [];
  private images = new Map<string, { hash: string; size: number; width: number; height: number; format: string }>();

  constructor(private readonly c: Ctx) {}

  private prov(para: number, run: number): Provenance { return { file: this.c.path, fileSha256: this.c.sha, paragraph: para, run }; }
  private issue(code: string, message: string) { this.issues.push({ code, message }); }

  // ---- blocks
  body(children: readonly XmlChild[]): void {
    for (const ch of children) {
      if (!isEl(ch) || ch.ns !== W) continue;
      if (ch.local === 'p') this.emitParagraph(ch);
      else if (ch.local === 'tbl') this.table(ch, this.out);
      else if (ch.local === 'sdt') this.blockSdt(ch, this.out);
    }
  }

  private emitParagraph(p: XmlElement): void {
    const r = this.paragraph(p);
    if (r.text !== '') {
      const m = /^heading\s*([1-9])$/i.exec(r.style) ?? (/^title$/i.test(r.style) ? [r.style, '1'] : /^subtitle$/i.test(r.style) ? [r.style, '2'] : null);
      this.out.push(m ? { type: 'heading', level: Number(m[1]), text: r.text, style: r.style, prov: this.prov(r.index, 0) } : { type: 'paragraph', text: r.text, style: r.style, prov: this.prov(r.index, 0) });
    }
    this.out.push(...r.inner);
  }

  private paragraph(p: XmlElement): { index: number; text: string; style: string; inner: CanonicalElement[] } {
    const ppr = first(p, W, 'pPr');
    const style = (ppr ? attr(first(ppr, W, 'pStyle') ?? ppr, W, 'val') : undefined) ?? '';
    const st: ParaState = { index: this.paragraphCount++, run: 0, text: '', segment: '', inner: [] };
    this.cur = st;
    this.inline(p.children);
    if (norm(st.segment) !== '') this.lastText = norm(st.segment);
    return { index: st.index, text: norm(st.text), style: style === 'pStyle' ? '' : style, inner: st.inner };
  }

  private table(tbl: XmlElement, into: CanonicalElement[]): void {
    const firstPara = this.paragraphCount;
    const flat: CanonicalElement[] = [];
    const rows = kids(tbl, W, 'tr').map((tr) => kids(tr, W, 'tc').map((tc) => {
      const texts: string[] = [];
      for (const ch of tc.children) {
        if (!isEl(ch) || ch.ns !== W) continue;
        if (ch.local === 'p') { const r = this.paragraph(ch); if (r.text) texts.push(r.text); flat.push(...r.inner); }
        else if (ch.local === 'tbl') this.table(ch, flat);
        else if (ch.local === 'sdt') this.blockSdt(ch, flat);
      }
      return texts.join(' ');
    }));
    into.push({ type: 'table', rows, prov: this.prov(firstPara, 0) }, ...flat);
  }

  // ---- inline content
  private inline(children: readonly XmlChild[]): void {
    for (const ch of children) {
      if (!isEl(ch)) continue;
      if (ch.ns === MC && ch.local === 'AlternateContent') { this.inline(this.chooseAlt(ch)); continue; }
      if (ch.ns !== W) continue;
      switch (ch.local) {
        case 'r': this.cur.run++; this.runContent(ch.children); break;
        case 'hyperlink': this.hyperlink(ch); break;
        case 'fldSimple': this.fldSimple(ch); break;
        case 'sdt': this.inlineSdt(ch); break;
        case 'ins': case 'smartTag': case 'customXml': case 'sdtContent': case 'moveTo': case 'bdo': case 'dir': this.inline(ch.children); break;
        default: break; // del, moveFrom, proofErr, bookmarks and the like add nothing
      }
    }
  }

  private chooseAlt(ac: XmlElement): XmlChild[] {
    const choice = first(ac, MC, 'Choice') ?? first(ac, MC, 'Fallback');
    return choice ? choice.children : [];
  }

  /**
   * Compatibility wrapper. The preferred branch is read in full. In the real corpus the preferred branch of an ink
   * annotation holds only the strokes, while the actual picture (the rendered PNG) lives in the fallback branch; so
   * when the preferred branch yields no picture and the fallback has one, take the picture (and only the picture)
   * from the fallback. Text is never read twice.
   */
  private alternateContent(ac: XmlElement): void {
    const choice = first(ac, MC, 'Choice'); const fallback = first(ac, MC, 'Fallback');
    const imagesBefore = this.cur.inner.filter((e) => e.type === 'image').length;
    if (choice) this.runContent(choice.children); else if (fallback) { this.runContent(fallback.children); return; }
    const gained = this.cur.inner.filter((e) => e.type === 'image').length - imagesBefore;
    if (gained === 0 && fallback) {
      for (const ch of fallback.children) {
        if (!isEl(ch) || ch.ns !== W) continue;
        if (ch.local === 'pict') this.pict(ch); else if (ch.local === 'drawing') this.drawing(ch);
      }
    }
  }

  private runContent(children: readonly XmlChild[]): void {
    for (const ch of children) {
      if (!isEl(ch)) continue;
      if (ch.ns === MC && ch.local === 'AlternateContent') { this.alternateContent(ch); continue; }
      if (ch.ns !== W) continue;
      switch (ch.local) {
        case 't': this.addText(textOf(ch)); break;
        case 'tab': this.addText('\t'); break;
        case 'br': case 'cr': this.addText('\n'); break;
        case 'noBreakHyphen': this.addText('-'); break;
        case 'instrText': { const t = this.fields[this.fields.length - 1]; if (t && t.phase === 'instr') t.instr += textOf(ch); break; }
        case 'fldChar': this.fldChar(ch); break;
        case 'drawing': this.drawing(ch); break;
        case 'pict': this.pict(ch); break;
        default: break;
      }
    }
  }

  private addText(t: string): void {
    const top = this.fields[this.fields.length - 1];
    if (top) {
      if (top.phase === 'instr') return;
      if (this.fields.some((f) => f.kind === 'form')) return; // the displayed result of a form field is not document text
      if (top.kind === 'hyperlink' || top.kind === 'link') top.result += t;
    }
    this.cur.text += t;
    this.cur.segment += t;
    for (const l of this.linkStack) l.text += t;
  }

  // ---- fields
  private classify(f: Field): Field['kind'] {
    const u = f.instr.trim().toUpperCase();
    if (/^FORM(DROPDOWN|TEXT|CHECKBOX)\b/.test(u)) return 'form';
    if (u.startsWith('HYPERLINK')) return 'hyperlink';
    if (/^LINK\s/.test(u)) return 'link';
    if (f.ff && (first(f.ff, W, 'ddList') || first(f.ff, W, 'textInput') || first(f.ff, W, 'checkBox'))) return 'form';
    return 'unknown';
  }

  private fldChar(c: XmlElement): void {
    const type = attr(c, W, 'fldCharType');
    if (type === 'begin') this.fields.push({ phase: 'instr', instr: '', kind: 'unknown', ff: first(c, W, 'ffData'), result: '', run: this.cur.run, para: this.cur.index });
    else if (type === 'separate') { const t = this.fields[this.fields.length - 1]; if (t) { t.kind = this.classify(t); t.phase = 'result'; } }
    else if (type === 'end') {
      const f = this.fields.pop();
      if (!f) return;
      if (f.phase === 'instr') f.kind = this.classify(f);
      this.finishField(f);
    }
  }

  private label(): string {
    const seg = norm(this.cur.segment);
    const l = seg || this.lastText;
    return l.length > 300 ? l.slice(-300) : l;
  }
  private consumeSegment(): void {
    if (norm(this.cur.segment) !== '') this.lastText = norm(this.cur.segment);
    this.cur.segment = '';
  }

  private finishField(f: Field): void {
    if (f.kind === 'form') {
      const ff = f.ff;
      const dd = ff ? first(ff, W, 'ddList') : undefined;
      const ti = ff ? first(ff, W, 'textInput') : undefined;
      const cb = ff ? first(ff, W, 'checkBox') : undefined;
      const prov = this.prov(f.para, f.run);
      const label = this.label();
      if (dd) {
        const entries = kids(dd, W, 'listEntry').map((e) => attr(e, W, 'val') ?? '');
        const d = first(dd, W, 'default'); const r = first(dd, W, 'result');
        const chosen = d ? Number(attr(d, W, 'val') ?? '0') : r ? Number(attr(r, W, 'val') ?? '0') : null;
        this.cur.inner.push(this.dropdown(label, entries, chosen, 'form_field', prov));
      } else if (ti) {
        this.cur.inner.push({ type: 'text_field', label, defaultText: attr(first(ti, W, 'default') ?? ti, W, 'val') === undefined || !first(ti, W, 'default') ? '' : (attr(first(ti, W, 'default')!, W, 'val') ?? ''), prov });
      } else if (cb) {
        const d = first(cb, W, 'default'); const chk = first(cb, W, 'checked');
        this.cur.inner.push({ type: 'checkbox', label, defaultChecked: chk ? boolVal(attr(chk, W, 'val')) : d ? boolVal(attr(d, W, 'val')) : false, prov });
      } else this.issue('EMPTY_FORM_FIELD', 'A form field has no usable definition and was skipped.');
      this.consumeSegment();
      return;
    }
    if (f.kind === 'hyperlink') {
      const m = /HYPERLINK\s+(?:\\l\s+"([^"]*)"|"([^"]*)")(?:\s+\\l\s+"([^"]*)")?/i.exec(f.instr);
      const target = m ? (m[2] !== undefined ? m[2] + (m[3] ? `#${m[3]}` : '') : `#${m[1] ?? ''}`) : '';
      if (target) this.emitLink(target, norm(f.result), f.para, f.run); else this.issue('EMPTY_LINK', 'A hyperlink field had no target.');
    } else if (f.kind === 'link') {
      const m = /LINK\s+\S+\s+"([^"]*)"/i.exec(f.instr);
      if (m && m[1]) this.emitLink(m[1], norm(f.result), f.para, f.run); else this.issue('EMPTY_LINK', 'A link field had no target.');
    }
  }

  private dropdown(label: string, entries: readonly string[], chosen: number | null, kind: 'form_field' | 'content_control' | 'combo_box', prov: Provenance): CanonicalElement {
    const placeholder = entries.length > 0 && /^\s*select\b/i.test(entries[0]!);
    const options = (placeholder ? entries.slice(1) : [...entries]).map((o) => o.replace(/\s+/g, ' ').trim());
    let defaultIndex: number | null = chosen;
    if (defaultIndex !== null && placeholder) defaultIndex -= 1;
    if (defaultIndex !== null && (defaultIndex < 0 || defaultIndex >= options.length || !Number.isInteger(defaultIndex))) defaultIndex = null;
    const norms = options.map((o) => o.toLowerCase());
    const lateral = options.length >= 2 && options.length <= 3 && norms.every((o) => LAT.has(o)) && norms.includes('right') && norms.includes('left');
    return lateral
      ? { type: 'laterality', label, options, defaultIndex, placeholderStripped: placeholder, prov }
      : { type: 'dropdown', label, options, defaultIndex, placeholderStripped: placeholder, kind, prov };
  }

  // ---- links
  private emitLink(target: string, text: string, para: number, run: number): void {
    const cls = classifyTarget(target);
    const prov = this.prov(para, run);
    if (cls === 'external') this.cur.inner.push({ type: 'reference', text, target, prov });
    else this.cur.inner.push({ type: 'link', text, target, targetDecoded: safeDecode(target), class: cls, prov });
  }

  private hyperlink(h: XmlElement): void {
    const rid = attr(h, R, 'id'); const anchor = attr(h, W, 'anchor');
    const entry = { text: '' }; const run = this.cur.run;
    this.linkStack.push(entry); this.inline(h.children); this.linkStack.pop();
    let target = '';
    if (rid) {
      const rel = this.c.rels.get(rid);
      if (!rel) { this.issue('UNRESOLVED_RELATIONSHIP', 'A hyperlink points at a relationship that does not exist.'); return; }
      target = rel.target + (anchor ? `#${anchor}` : '');
    } else if (anchor) target = `#${anchor}`;
    if (target) this.emitLink(target, norm(entry.text), this.cur.index, run);
  }

  private fldSimple(fs: XmlElement): void {
    const instr = attr(fs, W, 'instr') ?? '';
    if (/^\s*HYPERLINK/i.test(instr)) {
      const entry = { text: '' }; const run = this.cur.run;
      this.linkStack.push(entry); this.inline(fs.children); this.linkStack.pop();
      const m = /HYPERLINK\s+(?:\\l\s+"([^"]*)"|"([^"]*)")/i.exec(instr);
      const target = m ? (m[2] ?? `#${m[1] ?? ''}`) : '';
      if (target) this.emitLink(target, norm(entry.text), this.cur.index, run);
    } else this.inline(fs.children);
  }

  // ---- content controls
  private sdtControl(sdt: XmlElement): CanonicalElement | null {
    const pr = first(sdt, W, 'sdtPr');
    if (!pr) return null;
    const prov = this.prov(this.cur.index, this.cur.run);
    const label = this.label();
    const dd = first(pr, W, 'dropDownList') ?? first(pr, W, 'comboBox');
    if (dd) {
      const entries = kids(dd, W, 'listItem').map((li) => attr(li, W, 'displayText') ?? attr(li, W, 'value') ?? '');
      return this.dropdown(label, entries, null, first(pr, W, 'comboBox') ? 'combo_box' : 'content_control', prov);
    }
    if (first(pr, W, 'text')) return { type: 'text_field', label, defaultText: '', prov };
    const cb = first(pr, W14, 'checkbox');
    if (cb) { const chk = first(cb, W14, 'checked'); return { type: 'checkbox', label, defaultChecked: chk ? boolVal(attr(chk, W14, 'val')) : false, prov }; }
    return null;
  }
  private inlineSdt(sdt: XmlElement): void {
    const el = this.sdtControl(sdt);
    if (el) { this.cur.inner.push(el); this.consumeSegment(); } else this.inline(first(sdt, W, 'sdtContent')?.children ?? []);
  }
  private blockSdt(sdt: XmlElement, into: CanonicalElement[]): void {
    this.cur = { index: this.paragraphCount, run: 0, text: '', segment: '', inner: [] };
    const el = this.sdtControl(sdt);
    if (el) { into.push(el); this.consumeSegment(); return; }
    const content = first(sdt, W, 'sdtContent');
    if (!content) return;
    const saved = this.out.length;
    this.body(content.children);
    if (into !== this.out) into.push(...this.out.splice(saved));
  }

  // ---- images
  private drawing(d: XmlElement): void {
    if (hasLocal(d, 'contentPart')) this.ink++;
    for (const blip of descendants(d, A, 'blip')) {
      const embed = attr(blip, R, 'embed'); const link = attr(blip, R, 'link');
      if (embed) this.image(embed, false); else if (link) this.image(link, true);
    }
  }
  private pict(p: XmlElement): void {
    for (const im of descendants(p, V, 'imagedata')) { const id = attr(im, R, 'id'); if (id) this.image(id, false); }
  }
  private image(rid: string, external: boolean): void {
    const rel = this.c.rels.get(rid);
    const prov = this.prov(this.cur.index, this.cur.run);
    if (!rel) { this.issue('UNRESOLVED_RELATIONSHIP', 'A picture points at a relationship that does not exist.'); return; }
    if (external || rel.external) {
      this.issue('EXTERNAL_IMAGE', 'A picture is linked from outside the document; it is recorded and never fetched.');
      this.cur.inner.push({ type: 'image', hash: null, size: 0, width: 0, height: 0, format: 'external', external: true, prov });
      return;
    }
    let info = this.images.get(rel.target);
    if (!info) {
      const part = resolvePart(rel.target);
      const entry = this.c.entries.get(part.toLowerCase());
      if (!entry) { this.issue('MISSING_PICTURE', `A picture refers to a missing part (${part}).`); return; }
      if (entry.uncompressedSize > IMAGE_LIMITS.maxBytes) throw new DocxParseError('IMAGE_REFUSED', 'A picture in the Word file is larger than allowed.');
      const data = readEntryData(this.c.buf, entry, IMAGE_LIMITS.maxBytes);
      const img = inspectImage(data);
      info = { hash: createHash('sha256').update(data).digest('hex'), size: data.length, width: img.width, height: img.height, format: img.format };
      this.images.set(rel.target, info);
    }
    this.cur.inner.push({ type: 'image', hash: info.hash, size: info.size, width: info.width, height: info.height, format: info.format, external: false, prov });
  }

  unclosed(): number { return this.fields.length; }
}

function parseRels(el: XmlElement): Map<string, Rel> {
  const m = new Map<string, Rel>();
  for (const r of kids(el, RELS, 'Relationship')) {
    const id = attr(r, '', 'Id'); const target = attr(r, '', 'Target');
    if (id !== undefined && target !== undefined) m.set(id, { target, external: attr(r, '', 'TargetMode') === 'External' });
  }
  return m;
}

function statsOf(els: readonly CanonicalElement[], w: Walker): DocumentStats {
  const s: DocumentStats = { paragraphs: 0, headings: 0, words: 0, dropdowns: 0, lateralitySelectors: 0, placeholdersStripped: 0, textFields: 0, checkboxes: 0, links: { relative: 0, absolute: 0, external: 0, anchor: 0 }, images: 0, tables: 0, inkAnnotations: w.ink };
  for (const e of els) {
    switch (e.type) {
      case 'heading': s.headings++; s.words += e.text.split(' ').length; break;
      case 'paragraph': s.paragraphs++; s.words += e.text.split(' ').length; break;
      case 'dropdown': s.dropdowns++; if (e.placeholderStripped) s.placeholdersStripped++; break;
      case 'laterality': s.lateralitySelectors++; if (e.placeholderStripped) s.placeholdersStripped++; break;
      case 'text_field': s.textFields++; break;
      case 'checkbox': s.checkboxes++; break;
      case 'link': s.links[e.class]++; break;
      case 'reference': s.links.external++; break;
      case 'image': s.images++; break;
      case 'table': s.tables++; break;
    }
  }
  return s;
}

export interface ParseResult { readonly document: CanonicalDocument | null; readonly problems: { code: 'XML_REFUSED' | 'IMAGE_REFUSED' | 'DOCX_CORRUPT'; message: string }[] }

/**
 * Stages 4 and 5: read one Word file's parts directly and produce its canonical form. Never executes or fetches
 * anything. Any refusal (XML, image, structure) returns no document and a plain reason.
 */
export function parseDocx(buf: Buffer, path: string): ParseResult {
  try {
    const sha = createHash('sha256').update(buf).digest('hex');
    const entries = new Map(readCentralDirectory(buf, DOCX_LIMITS.maxEntries).map((e) => [e.name.replace(/\\/g, '/').toLowerCase(), e]));
    const docEntry = entries.get('word/document.xml');
    if (!docEntry) throw new DocxParseError('DOCX_CORRUPT', 'The Word file has no main document part.');
    const root = parseXml(readEntryData(buf, docEntry, XML_LIMITS.maxBytes), XML_LIMITS);
    if (root.ns !== W || root.local !== 'document') throw new DocxParseError('DOCX_CORRUPT', 'The main part of the Word file is not a Word document.');
    const relEntry = entries.get('word/_rels/document.xml.rels');
    const rels = relEntry ? parseRels(parseXml(readEntryData(buf, relEntry, 2 * 1024 * 1024), XML_LIMITS)) : new Map<string, Rel>();
    const body = first(root, W, 'body');
    const walker = new Walker({ buf, path, sha, rels, entries });
    if (body) walker.body(body.children);
    if (walker.unclosed() > 0) walker.issues.push({ code: 'UNCLOSED_FIELD', message: 'A field was opened and never closed.' });

    const bookmarks = new Set(body ? descendants(body, W, 'bookmarkStart').map((b) => attr(b, W, 'name') ?? '') : []);
    const elements = walker.out.map((e): CanonicalElement => (e.type === 'link' && e.class === 'anchor' ? { ...e, anchorExists: bookmarks.has(e.target.slice(1)) } : e));
    return { document: { path, sha256: sha, contentHash: contentHash(elements), elements, issues: walker.issues, stats: statsOf(elements, walker) }, problems: [] };
  } catch (e) {
    if (e instanceof DocxParseError) return { document: null, problems: [{ code: e.code, message: e.message }] };
    if (e instanceof XmlRefusedError) return { document: null, problems: [{ code: 'XML_REFUSED', message: `The Word file's content was refused for safety: ${e.message}` }] };
    if (e instanceof ZipFormatError) return { document: null, problems: [{ code: 'DOCX_CORRUPT', message: `The Word file is damaged: ${e.message}` }] };
    throw e;
  }
}
