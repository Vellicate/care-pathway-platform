import { createHash } from 'node:crypto';
import { makeZip } from './zipmaker.js';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
export const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:mc="http://schemas.openxmlformats.org/markup-compatibility/2006" xmlns:v="urn:schemas-microsoft-com:vml" xmlns:w14="http://schemas.microsoft.com/office/word/2010/wordml" xmlns:wp14="http://schemas.microsoft.com/office/word/2010/wordprocessingDrawing"';

export const p = (inner: string, style?: string) => `<w:p>${style ? `<w:pPr><w:pStyle w:val="${style}"/></w:pPr>` : ''}${inner}</w:p>`;
export const t = (s: string, fmt = '') => `<w:r>${fmt ? `<w:rPr>${fmt}</w:rPr>` : ''}<w:t xml:space="preserve">${esc(s)}</w:t></w:r>`;
const field = (ff: string, instr: string, result: string) => `<w:r><w:fldChar w:fldCharType="begin">${ff}</w:fldChar></w:r><w:r><w:instrText xml:space="preserve"> ${instr} </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>${esc(result)}</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>`;
export const dd = (entries: string[], o: { def?: number; result?: number } = {}) =>
  field(`<w:ffData><w:name w:val="d"/><w:ddList>${o.result !== undefined ? `<w:result w:val="${o.result}"/>` : ''}${o.def !== undefined ? `<w:default w:val="${o.def}"/>` : ''}${entries.map((e) => `<w:listEntry w:val="${esc(e)}"/>`).join('')}</w:ddList></w:ffData>`, 'FORMDROPDOWN', entries[0] ?? '');
export const tf = (def?: string) => field(`<w:ffData><w:name w:val="t"/><w:textInput>${def !== undefined ? `<w:default w:val="${esc(def)}"/>` : ''}</w:textInput></w:ffData>`, 'FORMTEXT', '\u2003\u2003');
export const cb = (def?: string) => field(`<w:ffData><w:name w:val="c"/><w:checkBox>${def !== undefined ? `<w:default w:val="${def}"/>` : '<w:default/>'}</w:checkBox></w:ffData>`, 'FORMCHECKBOX', '');
export const link = (rid: string, text: string) => `<w:hyperlink r:id="${rid}"><w:r><w:t>${esc(text)}</w:t></w:r></w:hyperlink>`;
export const anchorLink = (name: string, text: string) => `<w:hyperlink w:anchor="${name}"><w:r><w:t>${esc(text)}</w:t></w:r></w:hyperlink>`;
export const fieldLink = (instr: string, text: string) => field('', instr, text);
export const tbl = (rows: string[][]) => `<w:tbl>${rows.map((r) => `<w:tr>${r.map((c) => `<w:tc>${p(t(c))}</w:tc>`).join('')}</w:tr>`).join('')}</w:tbl>`;
export const inlineImage = (rid: string) => `<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${rid}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
export const externalImage = (rid: string) => `<w:r><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:link="${rid}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></w:r>`;
/** An ink annotation as Word writes it: strokes in the preferred branch, the rendered picture in the fallback. */
export const inkWithPicture = (inkRid: string, picRid: string) => `<w:r><mc:AlternateContent><mc:Choice Requires="w14"><w:drawing><wp:anchor><a:graphic><a:graphicData><wp14:contentPart r:id="${inkRid}"/></a:graphicData></a:graphic></wp:anchor></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:imagedata r:id="${picRid}"/></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
export const choiceWithPicture = (picRid: string) => `<w:r><mc:AlternateContent><mc:Choice Requires="w14"><w:drawing><wp:inline><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="${picRid}"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing></mc:Choice><mc:Fallback><w:pict><v:shape><v:imagedata r:id="${picRid}"/></v:shape></w:pict></mc:Fallback></mc:AlternateContent></w:r>`;
export const bookmark = (name: string) => `<w:bookmarkStart w:id="1" w:name="${name}"/><w:bookmarkEnd w:id="1"/>`;
export const sdtDropdown = (items: string[]) => `<w:sdt><w:sdtPr><w:dropDownList>${items.map((i) => `<w:listItem w:displayText="${esc(i)}" w:value="${esc(i)}"/>`).join('')}</w:dropDownList></w:sdtPr><w:sdtContent>${p(t('chosen text'))}</w:sdtContent></w:sdt>`;

/** A minimal valid PNG (header, one data chunk, end chunk) of the stated dimensions. */
export function png(w: number, h: number, seed = 0): Buffer {
  const chunk = (type: string, data: Buffer) => { const len = Buffer.alloc(4); len.writeUInt32BE(data.length); return Buffer.concat([len, Buffer.from(type), data, Buffer.alloc(4)]); };
  const ihdr = Buffer.alloc(13); ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4); ihdr[8] = 8; ihdr[9] = 2;
  return Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), chunk('IHDR', ihdr), chunk('IDAT', Buffer.from([seed, 1, 2, 3])), chunk('IEND', Buffer.alloc(0))]);
}
export const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');

export interface DocxOptions {
  rels?: { id: string; target: string; external?: boolean }[];
  media?: { name: string; data: Buffer }[];
  rawDocument?: string;
}
/** Build a Word-shaped ZIP around the given body XML. */
export function docx(body: string, o: DocxOptions = {}): Buffer {
  const rels = `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${(o.rels ?? []).map((r) => `<Relationship Id="${r.id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${r.target.endsWith('.png') ? 'image' : 'hyperlink'}" Target="${esc(r.target)}"${r.external ? ' TargetMode="External"' : ''}/>`).join('')}</Relationships>`;
  return makeZip([
    { name: '[Content_Types].xml', data: Buffer.from('<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>') },
    { name: 'word/document.xml', data: Buffer.from(o.rawDocument ?? `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document ${NS}><w:body>${body}</w:body></w:document>`) },
    { name: 'word/_rels/document.xml.rels', data: Buffer.from(rels) },
    ...(o.media ?? []).map((m) => ({ name: `word/${m.name}`, data: m.data })),
  ]);
}
