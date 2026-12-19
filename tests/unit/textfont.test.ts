import { describe, expect, it } from 'vitest';
import { GLYPH_WIDTH, TEXT_FONT_NAME, UNITS, textFont } from '../../src/shared/textfont';

const font = textFont();
const view = new DataView(font.buffer, font.byteOffset, font.byteLength);
const sum = (from: number, length: number) => {
  let s = 0;
  for (let i = 0; i < length; i += 4) s = (s + (((font[from + i] << 24) | ((i + 1 < length ? font[from + i + 1] : 0) << 16) | ((i + 2 < length ? font[from + i + 2] : 0) << 8) | (i + 3 < length ? font[from + i + 3] : 0)) >>> 0)) >>> 0;
  return s;
};
const dir = Array.from({ length: view.getUint16(4) }, (_, i) => {
  const at = 12 + i * 16;
  return { tag: String.fromCharCode(font[at], font[at + 1], font[at + 2], font[at + 3]), sum: view.getUint32(at + 4), offset: view.getUint32(at + 8), length: view.getUint32(at + 12) };
});
const table = (tag: string) => dir.find((d) => d.tag === tag)!;

describe('the font for invisible PDF text', () => {
  it('is a small TrueType file with the tables every reader needs, in order', () => {
    expect(view.getUint32(0)).toBe(0x00010000);
    expect(dir.map((d) => d.tag)).toEqual(['OS/2', 'cmap', 'glyf', 'head', 'hhea', 'hmtx', 'loca', 'maxp', 'name', 'post']);
    expect(font.length).toBeLessThan(1000);
    expect(font.length % 4).toBe(0);
    expect([view.getUint16(6), view.getUint16(8), view.getUint16(10)]).toEqual([128, 3, 32]);
  });

  it('has tables that start on four-byte boundaries, do not overlap and fill the file', () => {
    let end = 12 + 16 * dir.length;
    for (const d of [...dir].sort((a, b) => a.offset - b.offset)) {
      expect(d.offset).toBe(end);
      end = d.offset + Math.ceil(d.length / 4) * 4;
    }
    expect(end).toBe(font.length);
  });

  it('has correct checksums, for each table and for the whole file', () => {
    const adjust = view.getUint32(table('head').offset + 8);
    for (const d of dir) {
      // The checksum of "head" is taken with its adjustment slot empty.
      const got = d.tag === 'head' ? (sum(d.offset, d.length) - adjust) >>> 0 : sum(d.offset, d.length);
      expect(got, d.tag).toBe(d.sum);
    }
    expect(sum(0, font.length)).toBe(0xb1b0afba);
    expect(view.getUint32(table('head').offset + 12)).toBe(0x5f0f3cf5);
  });

  it('has two glyphs, both half an em wide: a box for "missing" and one without ink, the size of the character cell, used for all text', () => {
    expect(view.getUint16(table('head').offset + 18)).toBe(UNITS);
    expect(view.getUint16(table('maxp').offset + 4)).toBe(2);
    expect(view.getUint16(table('hhea').offset + 34)).toBe(2);
    const hmtx = table('hmtx').offset;
    expect([view.getUint16(hmtx), view.getUint16(hmtx + 4)]).toEqual([GLYPH_WIDTH, GLYPH_WIDTH]);
    const loca = table('loca').offset;
    const glyphs = [view.getUint16(loca) * 2, view.getUint16(loca + 2) * 2, view.getUint16(loca + 4) * 2];
    expect(glyphs).toEqual([0, 34, table('glyf').length]);
    // The text glyph: one contour of two points, whose box is the whole cell.
    const g = table('glyf').offset + 34;
    expect([view.getInt16(g), view.getInt16(g + 2), view.getInt16(g + 4), view.getInt16(g + 6), view.getInt16(g + 8), view.getUint16(g + 10)]).toEqual([1, 0, 0, GLYPH_WIDTH, UNITS, 1]);
  });

  it('carries its name', () => {
    const n = table('name');
    const strings = n.offset + view.getUint16(n.offset + 4);
    const names = Array.from({ length: view.getUint16(n.offset + 2) }, (_, i) => {
      const r = n.offset + 6 + i * 12;
      const at = strings + view.getUint16(r + 10), len = view.getUint16(r + 8);
      let s = '';
      for (let k = 0; k < len; k += 2) s += String.fromCharCode(view.getUint16(at + k));
      return [view.getUint16(r + 6), s];
    });
    expect(names).toEqual([[1, TEXT_FONT_NAME], [2, 'Regular'], [3, `${TEXT_FONT_NAME} 1.0`], [4, TEXT_FONT_NAME], [5, 'Version 1.0'], [6, TEXT_FONT_NAME]]);
  });

  it('is the same bytes every time', () => {
    expect(textFont()).toBe(font);
  });
});
