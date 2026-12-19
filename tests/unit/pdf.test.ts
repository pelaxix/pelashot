import { describe, expect, it } from 'vitest';
import { MAX_PAGE_PT, paperSize, pdfLayout, pdfOptions, type PdfOptions } from '../../src/shared/pdf';
import { DEFAULTS } from '../../src/shared/settings';

const MM = 72 / 25.4;
const base: PdfOptions = { paper: 'long', marginMm: 10, header: false };
const round = (n: number) => Math.round(n * 100) / 100;

describe('PDF page sizes', () => {
  it('knows the paper sizes, upright and on their side', () => {
    expect(paperSize({ ...base, paper: 'a4' })).toEqual([595.28, 841.89]);
    expect(paperSize({ ...base, paper: 'a3' })).toEqual([841.89, 1190.55]);
    expect(paperSize({ ...base, paper: 'letter' })).toEqual([612, 792]);
    expect(paperSize({ ...base, paper: 'legal' })).toEqual([612, 1008]);
    expect(paperSize({ ...base, paper: 'a4', landscape: true })).toEqual([841.89, 595.28]);
    expect(paperSize({ ...base, paper: 'a3', landscape: true })).toEqual([1190.55, 841.89]);
  });

  it('takes a custom size in millimetres as given, whichever way round', () => {
    expect(paperSize({ ...base, paper: 'custom', customMm: { w: 100, h: 150 } }).map(round)).toEqual([283.46, 425.2]);
    expect(paperSize({ ...base, paper: 'custom', customMm: { w: 150, h: 100 }, landscape: true }).map(round)).toEqual([425.2, 283.46]);
    // With no size given it is A4.
    expect(paperSize({ ...base, paper: 'custom' }).map(round)).toEqual([595.28, 841.89]);
  });

  it('keeps a custom size within what PDF readers accept', () => {
    expect(paperSize({ ...base, paper: 'custom', customMm: { w: 5, h: 6000 } })).toEqual([72, MAX_PAGE_PT]);
  });

  it('reads the options from the settings', () => {
    expect(pdfOptions(DEFAULTS)).toEqual({ paper: 'long', marginMm: 10, header: false, landscape: false, customMm: { w: 210, h: 297 }, text: true });
    expect(pdfOptions({ ...DEFAULTS, pdfPaper: 'custom', pdfCustomW: 80, pdfCustomH: 120, pdfLandscape: true, pdfText: false, pdfHeader: true, pdfMargin: 0 }))
      .toEqual({ paper: 'custom', marginMm: 0, header: true, landscape: true, customMm: { w: 80, h: 120 }, text: false });
  });
});

describe('cutting a capture into PDF pages', () => {
  it('makes one long page the size the page had on screen', () => {
    const L = pdfLayout({ w: 1280, h: 4220 }, 1, base);
    expect([L.pageW, L.pageH(0), L.x, L.top, L.ptPerPx, L.pages]).toEqual([960, 3165, 0, 0, 0.75, 1]);
    // A capture from a 2x screen has twice the pixels and the same size on the page.
    const hi = pdfLayout({ w: 2560, h: 8440 }, 2, base);
    expect([hi.pageW, hi.pageH(0), hi.ptPerPx, hi.pages]).toEqual([960, 3165, 0.375, 1]);
  });

  it('starts a new long page where one would pass the tallest page readers accept', () => {
    const L = pdfLayout({ w: 1280, h: 60000 }, 1, base);
    expect([L.slicePx, L.pages]).toEqual([19200, 4]);
    expect([0, 1, 2, 3].map((i) => L.pageH(i))).toEqual([MAX_PAGE_PT, MAX_PAGE_PT, MAX_PAGE_PT, 1800]);
  });

  it('leaves room for the header and footer on a long page', () => {
    const L = pdfLayout({ w: 1280, h: 4220 }, 1, { ...base, header: true });
    expect([L.pageH(0), L.top, L.x]).toEqual([3165 + 44, 22, 0]);
    expect(pdfLayout({ w: 1280, h: 60000 }, 1, { ...base, header: true }).slicePx).toBe(19141);
  });

  it('fits the width between the margins of a paper page and cuts the height into pages', () => {
    const L = pdfLayout({ w: 1280, h: 4220 }, 1, { ...base, paper: 'a4' });
    const m = 10 * MM;
    expect([L.pageW, L.pageH(0), L.pageH(2)]).toEqual([595.28, 841.89, 841.89]);
    expect(L.x).toBeCloseTo(m, 6);
    expect(L.top).toBeCloseTo(m, 6);
    expect(L.ptPerPx).toBeCloseTo((595.28 - 2 * m) / 1280, 9);
    expect([L.slicePx, L.pages]).toEqual([1866, 3]);
    // The picture never reaches into the bottom margin.
    expect(L.slicePx * L.ptPerPx).toBeLessThanOrEqual(841.89 - 2 * m);
  });

  it('gets more of the page on each sheet when the paper lies on its side or is larger', () => {
    const upright = pdfLayout({ w: 1280, h: 4220 }, 1, { ...base, paper: 'a4' });
    const side = pdfLayout({ w: 1280, h: 4220 }, 1, { ...base, paper: 'a4', landscape: true });
    const a3 = pdfLayout({ w: 1280, h: 4220 }, 1, { ...base, paper: 'a3' });
    expect([side.pageW, side.pageH(0)]).toEqual([841.89, 595.28]);
    expect(side.ptPerPx).toBeGreaterThan(upright.ptPerPx);
    expect([side.slicePx, side.pages]).toEqual([877, 5]);
    expect([a3.pageW, a3.pageH(0), a3.slicePx, a3.pages]).toEqual([841.89, 1190.55, 1848, 3]);
  });

  it('uses a custom page size', () => {
    const L = pdfLayout({ w: 1000, h: 3000 }, 1, { ...base, paper: 'custom', customMm: { w: 100, h: 200 }, marginMm: 0 });
    expect([round(L.pageW), round(L.pageH(0)), L.x, L.top]).toEqual([283.46, 566.93, 0, 0]);
    expect(L.ptPerPx).toBeCloseTo(100 * MM / 1000, 9);
    expect([L.slicePx, L.pages]).toEqual([2000, 2]);
  });

  it('never lets a margin take more than a quarter of the page from each side', () => {
    const L = pdfLayout({ w: 1280, h: 4220 }, 1, { ...base, paper: 'a4', marginMm: 500 });
    expect(L.x).toBeCloseTo(595.28 / 4, 6);
    expect(L.ptPerPx * 1280).toBeCloseTo(595.28 / 2, 6);
    expect(pdfLayout({ w: 1280, h: 4220 }, 1, { ...base, paper: 'a4', marginMm: -5 }).x).toBe(0);
  });

  it('keeps the header and footer clear of the picture on paper pages, even with no margin', () => {
    const L = pdfLayout({ w: 1280, h: 4220 }, 1, { ...base, paper: 'a4', marginMm: 0, header: true });
    expect([L.x, L.top]).toEqual([0, 28]);
    expect(L.slicePx).toBe(Math.floor((841.89 - 56) / (595.28 / 1280)));
  });

  it('never asks for a piece larger than the browser can draw', () => {
    // A very wide capture: the piece height is held to the area the canvas allows.
    const wide = pdfLayout({ w: 20000, h: 50000 }, 1, base, 32767, 200_000_000);
    expect(wide.slicePx).toBe(10000);
    expect(wide.pages).toBe(5);
    const side = pdfLayout({ w: 1000, h: 50000 }, 1, base, 8192);
    expect(side.slicePx).toBe(8192);
    expect(side.pageH(0)).toBe(8192 * 0.75);
  });
});
