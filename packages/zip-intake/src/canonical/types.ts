/**
 * The canonical form of one Word file (DP-04 section 4): an ordered list of elements, each with provenance, so any
 * element in a report can be traced to the exact place in the source. The importer never edits clinical content.
 */
export interface Provenance {
  readonly file: string;
  readonly fileSha256: string;
  /** Position of the paragraph in the document, counting every paragraph including those in table cells. */
  readonly paragraph: number;
  /** Position of the run within that paragraph where the element begins. */
  readonly run: number;
}

export type LinkClass = 'relative' | 'absolute' | 'external' | 'anchor';

export type CanonicalElement =
  | { readonly type: 'heading'; readonly level: number; readonly text: string; readonly style: string; readonly prov: Provenance }
  | { readonly type: 'paragraph'; readonly text: string; readonly style: string; readonly prov: Provenance }
  | { readonly type: 'dropdown'; readonly label: string; readonly options: readonly string[]; readonly defaultIndex: number | null; readonly placeholderStripped: boolean; readonly kind: 'form_field' | 'content_control' | 'combo_box'; readonly prov: Provenance }
  | { readonly type: 'laterality'; readonly label: string; readonly options: readonly string[]; readonly defaultIndex: number | null; readonly placeholderStripped: boolean; readonly prov: Provenance }
  | { readonly type: 'text_field'; readonly label: string; readonly defaultText: string; readonly prov: Provenance }
  | { readonly type: 'checkbox'; readonly label: string; readonly defaultChecked: boolean; readonly prov: Provenance }
  | { readonly type: 'link'; readonly text: string; readonly target: string; readonly targetDecoded: string; readonly class: Exclude<LinkClass, 'external'>; readonly anchorExists?: boolean; readonly prov: Provenance }
  | { readonly type: 'reference'; readonly text: string; readonly target: string; readonly prov: Provenance }
  | { readonly type: 'table'; readonly rows: readonly (readonly string[])[]; readonly prov: Provenance }
  | { readonly type: 'image'; readonly hash: string | null; readonly size: number; readonly width: number; readonly height: number; readonly format: string; readonly external: boolean; readonly prov: Provenance };

export interface DocumentIssue { readonly code: string; readonly message: string }

export interface DocumentStats {
  paragraphs: number;
  headings: number;
  words: number;
  dropdowns: number;
  lateralitySelectors: number;
  placeholdersStripped: number;
  textFields: number;
  checkboxes: number;
  links: { relative: number; absolute: number; external: number; anchor: number };
  images: number;
  tables: number;
  inkAnnotations: number;
}

export interface CanonicalDocument {
  readonly path: string;
  readonly sha256: string;
  readonly contentHash: string;
  readonly elements: CanonicalElement[];
  readonly issues: DocumentIssue[];
  readonly stats: DocumentStats;
}

/** What a report carries about each parsed document (the full canonical form is kept for the next stage). */
export interface DocumentSummary {
  readonly path: string;
  readonly sha256: string;
  readonly contentHash: string;
  readonly stats: DocumentStats;
  readonly issues: readonly DocumentIssue[];
}

export class DocxParseError extends Error {
  constructor(readonly code: 'XML_REFUSED' | 'IMAGE_REFUSED' | 'DOCX_CORRUPT', message: string) {
    super(message);
    this.name = 'DocxParseError';
  }
}
