// A tiny TrueType font for the invisible text in searchable PDFs. PDF text needs a font, but the
// words here are never drawn: the picture of the page already shows them. So the font has one
// glyph with no ink, half as wide as it is tall, that stands for every character. It is built
// here, in about 750 bytes, so that no font file has to be shipped or fetched.
//
// The layout follows the TrueType specification: a table directory, then the ten tables every
// reader expects, each padded to four bytes and each with a checksum.

class Bytes {
  private out: number[] = [];
  get length(): number { return this.out.length; }
  u8(...v: number[]): this { for (const x of v) this.out.push(x & 255); return this; }
  u16(...v: number[]): this { for (const x of v) this.out.push((x >>> 8) & 255, x & 255); return this; }
  u32(...v: number[]): this { for (const x of v) this.out.push((x >>> 24) & 255, (x >>> 16) & 255, (x >>> 8) & 255, x & 255); return this; }
  tag(t: string): this { for (let i = 0; i < 4; i++) this.out.push(t.charCodeAt(i)); return this; }
  bytes(b: ArrayLike<number>): this { for (let i = 0; i < b.length; i++) this.out.push(b[i] & 255); return this; }
  pad4(): this { while (this.out.length % 4) this.out.push(0); return this; }
  done(): Uint8Array { return Uint8Array.from(this.out); }
}

/** The name the font goes by, in the file and in the PDF. */
export const TEXT_FONT_NAME = 'PelaShotText';
/** Font units per em, and the width of the one glyph in those units. */
export const UNITS = 1000;
export const GLYPH_WIDTH = 500;

function checksum(data: Uint8Array): number {
  let sum = 0;
  for (let i = 0; i < data.length; i += 4) sum = (sum + (((data[i] << 24) | ((data[i + 1] ?? 0) << 16) | ((data[i + 2] ?? 0) << 8) | (data[i + 3] ?? 0)) >>> 0)) >>> 0;
  return sum;
}

function tables(): Record<string, Uint8Array> {
  // Glyph 0 is the "missing glyph" box every font must have: an upright rectangle.
  const box = { x0: 50, y0: 0, x1: 450, y1: 700 };
  const missing = new Bytes()
    .u16(1, box.x0, box.y0, box.x1, box.y1) // one contour, and its bounding box
    .u16(3, 0) // the contour ends at point 3; no instructions
    .u8(1, 1, 1, 1) // four points on the curve, each given as two full numbers
    .u16(box.x0, 0, box.x1 - box.x0, 0) // x steps: up the left side, across the top, down the right
    .u16(box.y0, box.y1 - box.y0, 0, box.y0 - box.y1)
    .done();
  // Glyph 1 is the one the PDF uses for every character. Its outline is two points at opposite
  // corners of the character cell: an outline with no area, so there is nothing to paint, but one
  // that tells a reader how big the cell is. Chrome's PDF reader sizes its selection boxes from
  // that, and throws away a lone character whose glyph has no size at all.
  const cell = new Bytes()
    .u16(1, 0, 0, GLYPH_WIDTH, UNITS)
    .u16(1, 0)
    .u8(1, 1)
    .u16(0, GLYPH_WIDTH)
    .u16(0, UNITS)
    .done();
  const glyf = new Bytes().bytes(missing).bytes(cell).done();
  const loca = new Bytes().u16(0, missing.length / 2, glyf.length / 2).done();

  const head = new Bytes()
    .u32(0x00010000, 0x00010000, 0, 0x5f0f3cf5) // version, font revision, checksum adjustment (filled in last), magic number
    .u16(0x000b, UNITS)
    .u32(0, 0xe5a2f400, 0, 0xe5a2f400) // created and modified: a fixed day, so the file is always the same
    .u16(0, 0, GLYPH_WIDTH, UNITS) // the box around all glyphs
    .u16(0, 8, 2, 0, 0) // style, smallest readable size, direction hint, short offsets in "loca", glyph data format
    .done();

  const hhea = new Bytes()
    .u32(0x00010000)
    .u16(UNITS, 0, 0) // ascender, descender, line gap: a glyph box is the full height above the baseline
    .u16(GLYPH_WIDTH, 0, 0, GLYPH_WIDTH) // widest advance, least left and right bearings, greatest extent
    .u16(1, 0, 0, 0, 0, 0, 0, 0, 2) // upright caret, reserved, metric format, number of metrics
    .done();

  const maxp = new Bytes().u32(0x00010000).u16(2, 4, 1, 0, 0, 1, 0, 0, 0, 0, 0, 0, 0, 0).done();
  const hmtx = new Bytes().u16(GLYPH_WIDTH, box.x0, GLYPH_WIDTH, 0).done();

  // One character is mapped, the space, to the empty glyph. The PDF does its own mapping.
  const cmap = new Bytes()
    .u16(0, 1, 3, 1).u32(12) // one subtable, for Windows Unicode
    .u16(4, 32, 0, 4, 4, 1, 0) // format 4 with two segments
    .u16(0x0020, 0xffff, 0, 0x0020, 0xffff, (1 - 0x20) & 0xffff, 1, 0, 0)
    .done();

  const names: [number, string][] = [[1, TEXT_FONT_NAME], [2, 'Regular'], [3, `${TEXT_FONT_NAME} 1.0`], [4, TEXT_FONT_NAME], [5, 'Version 1.0'], [6, TEXT_FONT_NAME]];
  const name = new Bytes().u16(0, names.length, 6 + 12 * names.length);
  const strings = new Bytes();
  for (const [id, text] of names) {
    name.u16(3, 1, 0x0409, id, text.length * 2, strings.length);
    for (let i = 0; i < text.length; i++) strings.u16(text.charCodeAt(i));
  }
  name.bytes(strings.done());

  const os2 = new Bytes()
    .u16(4, GLYPH_WIDTH, 400, 5, 0) // version, average width, weight, width class, embedding allowed
    .u16(650, 600, 0, 75, 650, 600, 0, 350, 50, 300, 0) // subscript, superscript, strikeout, family class
    .u8(2, 0, 0, 9, 0, 0, 0, 0, 0, 0) // PANOSE: a monospaced text face
    .u32(1, 0, 0, 0) // Unicode ranges: Basic Latin
    .tag('PELA')
    .u16(0x0040, 0x0020, 0x0020) // regular; first and last character
    .u16(UNITS, 0, 0, UNITS, 0) // typographic ascender, descender and line gap; Windows ascent and descent
    .u32(1, 0) // code pages: Latin 1
    .u16(500, 700, 0, 0x0020, 0) // x-height, cap height, default and break characters, longest context
    .done();

  const post = new Bytes().u32(0x00030000, 0).u16(-100 & 0xffff, 50).u32(1, 0, 0, 0, 0).done();

  return { 'OS/2': os2, cmap, glyf, head, hhea, hmtx, loca, maxp, name: name.done(), post };
}

let made: Uint8Array | null = null;

/** The font file. */
export function textFont(): Uint8Array {
  if (made) return made;
  const t = tables();
  const tags = Object.keys(t).sort((a, b) => (a < b ? -1 : 1)); // the directory lists tables by tag, capitals first
  const n = tags.length;
  const pow = 2 ** Math.floor(Math.log2(n));
  const dir = new Bytes().u32(0x00010000).u16(n, pow * 16, Math.log2(pow), n * 16 - pow * 16);
  const body = new Bytes();
  const start = 12 + 16 * n;
  let headAt = 0;
  for (const tag of tags) {
    if (tag === 'head') headAt = start + body.length;
    dir.tag(tag.padEnd(4)).u32(checksum(t[tag]), start + body.length, t[tag].length);
    body.bytes(t[tag]).pad4();
  }
  const font = new Bytes().bytes(dir.done()).bytes(body.done()).done();
  // The whole file must add up to a fixed number; the slot in "head" makes up the difference.
  const adjust = (0xb1b0afba - checksum(font)) >>> 0;
  new DataView(font.buffer).setUint32(headAt + 8, adjust);
  made = font;
  return font;
}
