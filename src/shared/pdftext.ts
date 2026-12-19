// Puts the words and links of a captured page into a PDF, on top of its picture. The words are
// written in "invisible" mode: they take part in searching, selecting and copying but are never
// drawn, because the picture already shows them. This is how scanned documents are made
// searchable, and every PDF reader understands it.
import { PDFHexString, PDFString, type PDFDocument, type PDFPage, type PDFRef } from 'pdf-lib';
import { GLYPH_WIDTH, TEXT_FONT_NAME, UNITS, textFont } from './textfont';
import type { LinkBox, Word } from './textlayer';

/** Where a horizontal slice of the picture sits on a PDF page. Lengths are in points unless named otherwise. */
export interface Place {
  /** Left edge of the picture on the page. */
  x: number;
  /** Height above the bottom of the page of the picture's top edge. */
  top: number;
  ptPerPx: number;
  /** First row of the picture on this page, and how many rows there are, in picture pixels. */
  sliceTop: number;
  sliceH: number;
}

const SAFE_LINK = /^(https?:|mailto:|tel:)/i;
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/;
/** Characters that take no room and would only get in the way of a search. */
const UNSEEN = /[\u0000-\u001f\u007f-\u009f\u00ad\u200b\u2060\ufeff]/g;

const num = (n: number): string => {
  const s = n.toFixed(3).replace(/\.?0+$/, '');
  return s === '-0' || s === '' ? '0' : s;
};
const hex = (n: number, digits: number) => n.toString(16).padStart(digits, '0').toUpperCase();

async function deflate(data: Uint8Array): Promise<Uint8Array> {
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  void writer.write(data as BufferSource).then(() => writer.close());
  return new Uint8Array(await new Response(cs.readable).arrayBuffer());
}

/**
 * The codes that stand for characters in the PDF. A code is two bytes. Almost every character is
 * written as its own number. Characters beyond the first 65,536 (emoji, rare ideographs) do not
 * fit, so each one used gets a code from a block that never holds characters of its own (the
 * "surrogates"), and the table at the end of the document says which is which.
 */
export class Codes {
  private extra = new Map<number, number>();

  /** The text as codes in hexadecimal, and how many codes that is. */
  encode(text: string): { hex: string; count: number } {
    let out = '';
    let count = 0;
    for (const ch of text) {
      let code = ch.codePointAt(0)!;
      if (code > 0xffff) {
        let slot = this.extra.get(code);
        if (slot === undefined && this.extra.size < 0x800) { slot = 0xd800 + this.extra.size; this.extra.set(code, slot); }
        code = slot ?? 0xfffd;
      } else if (code >= 0xd800 && code <= 0xdfff) code = 0xfffd; // half of a pair on its own is not a character
      out += hex(code, 4);
      count++;
    }
    return { hex: out, count };
  }

  /** The table ("ToUnicode CMap") that tells a reader which character each code stands for. */
  table(): string {
    const lines = ['/CIDInit /ProcSet findresource begin', '12 dict begin', 'begincmap', '/CIDSystemInfo << /Registry (Adobe) /Ordering (UCS) /Supplement 0 >> def',
      '/CMapName /Adobe-Identity-UCS def', '/CMapType 2 def', '1 begincodespacerange', '<0000> <FFFF>', 'endcodespacerange'];
    const block = (kind: 'bfrange' | 'bfchar', rows: string[]) => {
      for (let i = 0; i < rows.length; i += 100) lines.push(`${Math.min(100, rows.length - i)} begin${kind}`, ...rows.slice(i, i + 100), `end${kind}`);
    };
    // Ordinary characters are their own codes; the format wants them listed 256 at a time.
    const same: string[] = [];
    for (let b = 0; b < 256; b++) if (b < 0xd8 || b > 0xdf) same.push(`<${hex(b, 2)}00> <${hex(b, 2)}FF> <${hex(b, 2)}00>`);
    block('bfrange', same);
    block('bfchar', [...this.extra].map(([point, code]) => {
      const v = point - 0x10000;
      return `<${hex(code, 4)}> <${hex(0xd800 + (v >> 10), 4)}${hex(0xdc00 + (v & 0x3ff), 4)}>`;
    }));
    lines.push('endcmap', 'CMapName currentdict /CMap defineresource pop', 'end', 'end', '');
    return lines.join('\n');
  }
}

/** The words whose middle lies in a slice of the picture, so that each lands on exactly one page. */
export function wordsIn(words: Word[], sliceTop: number, sliceH: number): Word[] {
  return words.filter(([, y, , h]) => y + h / 2 >= sliceTop && y + h / 2 < sliceTop + sliceH);
}

/** Two words on one line of text: they overlap by at least half the height of the smaller. */
const sameLine = (a: Word, b: Word) => Math.min(a[1] + a[3], b[1] + b[3]) - Math.max(a[1], b[1]) >= 0.5 * Math.min(a[3], b[3]);
const backwards = (text: string) => [...text].reverse().join('');

/** Pieces that read as one word ("H" "2" "O", or "foo" "(" "bar" ")"), with the box around all of them. */
interface Run { x: number; y: number; right: number; bottom: number; text: string }

/**
 * The page content that places the words, invisibly. Each word is stretched to exactly the width
 * and height it has in the picture, so selecting it highlights the right pixels. A space follows
 * each word unless the next one carries straight on from it.
 *
 * Pieces of markup that carry straight on from each other on a line are written as one word.
 * Readers decide for themselves where words and lines end from how the pieces lie, and they do not
 * agree; a word in one piece leaves them nothing to decide. (Chrome, for one, starts a new line
 * before a lone letter when it takes the page for vertical writing, which it does when the text
 * fills the page's height better than its width.)
 */
export function textContent(words: Word[], p: Place, font: string, codes: Codes): string {
  const out: string[] = [];
  let size = '';
  const put = (r: Run, space: boolean): void => {
    const fontSize = (r.bottom - r.y) * p.ptPerPx, width = (r.right - r.x) * p.ptPerPx;
    const { hex: word, count } = codes.encode(r.text);
    const s = num(fontSize);
    if (s !== size) { out.push(`/${font} ${s} Tf`); size = s; }
    const stretch = (100 * width) / ((GLYPH_WIDTH / UNITS) * fontSize * count);
    out.push(`${num(stretch)} Tz 1 0 0 1 ${num(p.x + r.x * p.ptPerPx)} ${num(p.top - (r.bottom - p.sliceTop) * p.ptPerPx)} Tm <${word}${space ? '0020' : ''}> Tj`);
  };
  // A word that lies across the edge of the slice keeps only the part inside it. Text beyond the
  // edge of a page is not on the page: some readers skip it, and it could not be seen selected.
  const low = p.sliceTop + p.sliceH;
  const usable = words.map((w) => {
    const top = Math.max(w[1], p.sliceTop);
    return { w: [w[0], top, w[2], Math.min(w[1] + w[3], low) - top, w[4], w[5]] as Word, text: w[4].replace(UNSEEN, '') };
  }).filter(({ w, text }) => text && w[3] * p.ptPerPx >= 0.2 && w[2] * p.ptPerPx >= 0.2);
  for (let i = 0; i < usable.length;) {
    let j = i + 1;
    while (j < usable.length && sameLine(usable[j - 1].w, usable[j].w)) j++;
    const line = usable.slice(i, j);
    // Hebrew, Arabic and other right-to-left writing. PDF text is written in the order it is
    // seen, from left to right, and readers work out the reading order themselves. So such a line
    // goes in from its left end, each right-to-left word last letter first.
    const rtl = line.some((u) => RTL.test(u.text));
    const order = line.map((_, k) => k);
    if (rtl) order.sort((a, b) => line[a].w[0] - line[b].w[0]);
    // Two pieces written one after the other belong together when they are neighbours as read, the
    // later one carries on from the earlier, and nothing lies between them in the picture.
    const glued = (a: number, b: number) => {
      const [p0, p1] = [line[a].w, line[b].w];
      const gap = Math.max(p0[0], p1[0]) - Math.min(p0[0] + p0[2], p1[0] + p1[2]);
      return Math.abs(a - b) === 1 && !!line[Math.max(a, b)].w[5] && gap <= 0.3 * Math.max(p0[3], p1[3]);
    };
    let run: Run | null = null;
    order.forEach((k, n) => {
      const { w: [x, y, w, h], text } = line[k];
      const shown = rtl && RTL.test(text) ? backwards(text) : text;
      if (run) {
        run.right = Math.max(run.right, x + w); run.bottom = Math.max(run.bottom, y + h);
        run.x = Math.min(run.x, x); run.y = Math.min(run.y, y);
        run.text += shown;
      } else run = { x, y, right: x + w, bottom: y + h, text: shown };
      const next = order[n + 1];
      if (next !== undefined && glued(k, next)) return;
      // The last word of a line may carry on at the start of the next one.
      put(run, next !== undefined || rtl || !usable[j]?.w[5]);
      run = null;
    });
    i = j;
  }
  return out.length ? `q BT 3 Tr\n${out.join('\n')}\nET Q\n` : '';
}

/** The parts of the links that fall on a page, as PDF rectangles [left, bottom, right, top]. */
export function linkRects(links: LinkBox[], p: Place): { rect: [number, number, number, number]; url: string }[] {
  const out: { rect: [number, number, number, number]; url: string }[] = [];
  const r = (n: number) => Math.round(n * 100) / 100;
  for (const [x, y, w, h, url] of links) {
    const y0 = Math.max(y, p.sliceTop), y1 = Math.min(y + h, p.sliceTop + p.sliceH);
    if (y1 - y0 < 1 || w < 1 || !SAFE_LINK.test(url)) continue;
    out.push({ rect: [r(p.x + x * p.ptPerPx), r(p.top - (y1 - p.sliceTop) * p.ptPerPx), r(p.x + (x + w) * p.ptPerPx), r(p.top - (y0 - p.sliceTop) * p.ptPerPx)], url });
  }
  return out;
}

/** A web address as the plain characters a PDF link may hold. */
function asciiUrl(url: string): PDFHexString {
  const safe = url.replace(/[^\x21-\x7e]/gu, (c) => { try { return encodeURIComponent(c); } catch { return ''; } });
  let s = '';
  for (let i = 0; i < safe.length; i++) s += hex(safe.charCodeAt(i), 2);
  return PDFHexString.of(s);
}

/** Writes the words and links of captures into a PDF document: one of these per document. */
export class PdfText {
  private codes = new Codes();
  private constructor(private doc: PDFDocument, private font: PDFRef, private toUnicode: PDFRef) {}

  /** Adds the font for invisible text to the document. One serves all its pages. */
  static async start(doc: PDFDocument): Promise<PdfText> {
    const ctx = doc.context;
    const file = textFont();
    const fontFile = ctx.register(ctx.stream(await deflate(file), { Filter: 'FlateDecode', Length1: file.length }));
    const descriptor = ctx.register(ctx.obj({
      Type: 'FontDescriptor', FontName: TEXT_FONT_NAME, Flags: 5, FontBBox: [0, 0, GLYPH_WIDTH, UNITS], ItalicAngle: 0,
      Ascent: UNITS, Descent: -1, CapHeight: UNITS, StemV: 80, FontFile2: fontFile,
    }));
    // Every code is shown with glyph 1, the one without ink.
    const glyphs = new Uint8Array(2 * 65536);
    for (let i = 1; i < glyphs.length; i += 2) glyphs[i] = 1;
    const glyphMap = ctx.register(ctx.stream(await deflate(glyphs), { Filter: 'FlateDecode' }));
    const inner = ctx.register(ctx.obj({
      Type: 'Font', Subtype: 'CIDFontType2', BaseFont: TEXT_FONT_NAME,
      CIDSystemInfo: { Registry: PDFString.of('Adobe'), Ordering: PDFString.of('Identity'), Supplement: 0 },
      FontDescriptor: descriptor, DW: GLYPH_WIDTH, CIDToGIDMap: glyphMap,
    }));
    // The table of characters is written last, by finish(), once all the text is known.
    const toUnicode = ctx.nextRef();
    const font = ctx.register(ctx.obj({ Type: 'Font', Subtype: 'Type0', BaseFont: TEXT_FONT_NAME, Encoding: 'Identity-H', DescendantFonts: [inner], ToUnicode: toUnicode }));
    return new PdfText(doc, font, toUnicode);
  }

  /** Adds the words and links that belong on one page. */
  async addPage(page: PDFPage, words: Word[], links: LinkBox[], p: Place): Promise<void> {
    const ctx = this.doc.context;
    const here = wordsIn(words, p.sliceTop, p.sliceH);
    if (here.length) {
      const name = page.node.newFontDictionary('PelaText', this.font);
      const content = textContent(here, p, name.decodeText(), this.codes);
      if (content) page.node.addContentStream(ctx.register(ctx.stream(await deflate(new TextEncoder().encode(content)), { Filter: 'FlateDecode' })));
    }
    for (const { rect, url } of linkRects(links, p)) {
      page.node.addAnnot(ctx.register(ctx.obj({ Type: 'Annot', Subtype: 'Link', Rect: rect, Border: [0, 0, 0], A: { Type: 'Action', S: 'URI', URI: asciiUrl(url) } })));
    }
  }

  /** Must be called once, after the last page and before the document is saved. */
  async finish(): Promise<void> {
    const ctx = this.doc.context;
    ctx.assign(this.toUnicode, ctx.stream(await deflate(new TextEncoder().encode(this.codes.table())), { Filter: 'FlateDecode' }));
  }
}
