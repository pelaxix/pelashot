// Builds PDFs from captures. Images are stored losslessly (Flate with a PNG "Up" predictor), and
// are streamed into the compressor in bands so even very large pages do not exhaust memory.
import { PDFDocument, PDFName, StandardFonts, concatTransformationMatrix, drawObject, popGraphicsState, pushGraphicsState, rgb, type PDFFont, type PDFPage, type PDFRef } from 'pdf-lib';
import { kvGet } from './db';
import { outputSize, renderPieces, TileStore } from './export';
import { PdfText } from './pdftext';
import { emptyEdits, type Edits } from './render';
import type { Settings } from './settings';
import { canvasLimits } from './stitch';
import { editedText, textKey, type TextLayer } from './textlayer';
import type { CaptureRecord } from './types';

export type Paper = 'long' | 'a4' | 'a3' | 'letter' | 'legal' | 'custom';
export interface PdfOptions {
  paper: Paper;
  marginMm: number;
  header: boolean;
  /** Turns the fixed paper sizes on their side. */
  landscape?: boolean;
  /** Page size for paper 'custom', in millimetres. */
  customMm?: { w: number; h: number };
  /**
   * Put the words and links of the page into the PDF, where the capture has them, so the PDF can
   * be searched, selected, copied from and clicked. The picture is the same either way.
   */
  text?: boolean;
}

const PAPER: Record<Exclude<Paper, 'long' | 'custom'>, [number, number]> = { a4: [595.28, 841.89], a3: [841.89, 1190.55], letter: [612, 792], legal: [612, 1008] };
/** Acrobat and most viewers refuse pages longer than 200 inches. */
export const MAX_PAGE_PT = 14400;
const MIN_PAGE_PT = 72;
const PX_TO_PT = 0.75;
const MM_TO_PT = 72 / 25.4;
const HEADER_PT = 22;

/** The PDF options a set of saved settings asks for. */
export function pdfOptions(s: Pick<Settings, 'pdfPaper' | 'pdfMargin' | 'pdfHeader' | 'pdfLandscape' | 'pdfCustomW' | 'pdfCustomH' | 'pdfText'>): PdfOptions {
  return { paper: s.pdfPaper, marginMm: s.pdfMargin, header: s.pdfHeader, landscape: s.pdfLandscape, customMm: { w: s.pdfCustomW, h: s.pdfCustomH }, text: s.pdfText };
}

/** Page width and height in points for every paper choice except the long page, which follows the capture. */
export function paperSize(o: PdfOptions): [number, number] {
  const pt = (mm: number) => Math.min(MAX_PAGE_PT, Math.max(MIN_PAGE_PT, mm * MM_TO_PT));
  if (o.paper === 'custom') return [pt(o.customMm?.w ?? 210), pt(o.customMm?.h ?? 297)];
  const [w, h] = PAPER[o.paper === 'long' ? 'a4' : o.paper] ?? PAPER.a4;
  return o.landscape ? [h, w] : [w, h];
}

/** How a capture of `out` pixels is cut into PDF pages. Pure, so it can be unit tested. */
export function pdfLayout(out: { w: number; h: number }, cssScale: number, o: PdfOptions, maxSide = 32767, maxArea = 200_000_000) {
  const cap = (px: number) => Math.max(1, Math.min(px, maxSide, Math.floor(maxArea / out.w)));
  const band = o.header ? HEADER_PT : 0;
  if (o.paper === 'long') {
    const widthPt = (out.w / cssScale) * PX_TO_PT;
    const ptPerPx = widthPt / out.w;
    const slicePx = cap(Math.floor((MAX_PAGE_PT - 2 * band) / ptPerPx));
    const pages = Math.ceil(out.h / slicePx);
    return { pageW: widthPt, pageH: (i: number) => Math.min(slicePx, out.h - i * slicePx) * ptPerPx + 2 * band, x: 0, top: band, ptPerPx, slicePx, pages };
  }
  const [pageW, pageH] = paperSize(o);
  // A margin never takes more than a quarter of the page from each side, so there is always room for the picture.
  const m = Math.min(Math.max(0, o.marginMm) * MM_TO_PT, pageW / 4, pageH / 4);
  // The header and footer need their band and a little air, whatever the margin; without them the margin is all there is.
  const top = Math.max(m, band ? band + 6 : 0);
  const contentW = pageW - 2 * m, contentH = pageH - 2 * top;
  const ptPerPx = contentW / out.w;
  const slicePx = cap(Math.floor(contentH / ptPerPx));
  return { pageW, pageH: () => pageH, x: m, top, ptPerPx, slicePx, pages: Math.ceil(out.h / slicePx) };
}

/** Standard PDF fonts only cover Latin-1; anything else becomes "?" instead of throwing. */
const latin = (s: string) => s.replace(/[^\x20-\x7e\xa1-\xff]/g, '?');
function fit(text: string, font: PDFFont, size: number, max: number): string {
  let t = latin(text);
  if (font.widthOfTextAtSize(t, size) <= max) return t;
  while (t.length > 4 && font.widthOfTextAtSize(`${t}...`, size) > max) t = t.slice(0, -4);
  return `${t}...`;
}

async function embedCanvas(doc: PDFDocument, canvas: OffscreenCanvas): Promise<PDFRef> {
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d')!;
  const cs = new CompressionStream('deflate');
  const writer = cs.writable.getWriter();
  const chunks: Uint8Array[] = [];
  const reading = (async () => {
    const reader = cs.readable.getReader();
    for (;;) { const { done, value } = await reader.read(); if (done) break; chunks.push(value); }
  })();
  const rowLen = w * 3 + 1;
  let prev = new Uint8Array(w * 3);
  const bandRows = Math.max(1, Math.floor(4_000_000 / w));
  for (let y = 0; y < h; y += bandRows) {
    const rows = Math.min(bandRows, h - y);
    const src = ctx.getImageData(0, y, w, rows).data;
    const out = new Uint8Array(rows * rowLen);
    for (let r = 0; r < rows; r++) {
      const cur = new Uint8Array(w * 3);
      let si = r * w * 4;
      for (let i = 0; i < w * 3; i += 3, si += 4) { cur[i] = src[si]; cur[i + 1] = src[si + 1]; cur[i + 2] = src[si + 2]; }
      const o = r * rowLen;
      out[o] = 2; // PNG filter type "Up"
      for (let i = 0; i < w * 3; i++) out[o + 1 + i] = (cur[i] - prev[i]) & 255;
      prev = cur;
    }
    await writer.write(out);
  }
  await writer.close();
  await reading;
  const bytes = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let off = 0;
  for (const c of chunks) { bytes.set(c, off); off += c.length; }
  const stream = doc.context.stream(bytes, {
    Type: 'XObject', Subtype: 'Image', Width: w, Height: h, ColorSpace: 'DeviceRGB', BitsPerComponent: 8, Filter: 'FlateDecode',
    DecodeParms: { Predictor: 15, Colors: 3, BitsPerComponent: 8, Columns: w },
  });
  return doc.context.register(stream);
}

function placeImage(page: PDFPage, ref: PDFRef, x: number, y: number, w: number, h: number): void {
  const name = page.node.newXObject('Im', ref);
  page.pushOperators(pushGraphicsState(), concatTransformationMatrix(w, 0, 0, h, x, y), drawObject(name), popGraphicsState());
}

export interface PdfSource { rec: CaptureRecord; edits?: Edits }

export async function buildPdf(sources: PdfSource[], o: PdfOptions, progress?: (done: number, total: number) => void): Promise<Blob> {
  const doc = await PDFDocument.create();
  doc.setProducer('PelaShot');
  doc.setCreator('PelaShot');
  if (sources[0]) doc.setTitle(sources[0].rec.title || sources[0].rec.domain, { showInWindowTitleBar: true });
  const font = o.header ? await doc.embedFont(StandardFonts.Helvetica) : null;
  const lim = canvasLimits();
  const layouts = sources.map((s) => pdfLayout(outputSize(s.rec, s.edits ?? emptyEdits()), s.rec.scale * (s.edits?.outScale ?? 1), o, lim.side));
  const total = layouts.reduce((n, l) => n + l.pages, 0);
  let text: PdfText | null = null;
  let done = 0;
  for (let si = 0; si < sources.length; si++) {
    const { rec, edits } = sources[si];
    const L = layouts[si];
    // The words and links that are still to be seen after the edits: nothing that was cropped away or covered.
    const layer = o.text && rec.text ? await kvGet<TextLayer>(textKey(rec.id)) : undefined;
    const shown = layer ? editedText(layer, edits ?? emptyEdits(), { w: rec.width, h: rec.height }, rec.scale) : null;
    if (shown) text ??= await PdfText.start(doc);
    const store = new TileStore(rec.id, rec, 2);
    try {
      let i = 0;
      for await (const piece of renderPieces(rec, edits, store, { background: '#ffffff', maxPieceHeight: L.slicePx, readback: true })) {
        const pageH = L.pageH(i);
        const page = doc.addPage([L.pageW, pageH]);
        const ref = await embedCanvas(doc, piece.canvas);
        const w = piece.canvas.width * L.ptPerPx, h = piece.canvas.height * L.ptPerPx;
        placeImage(page, ref, L.x, pageH - L.top - h, w, h);
        if (shown && text) await text.addPage(page, shown.words, shown.links, { x: L.x, top: pageH - L.top, ptPerPx: L.ptPerPx, sliceTop: piece.y, sliceH: piece.canvas.height });
        if (font) {
          const size = 8, grey = rgb(0.35, 0.35, 0.35);
          const left = Math.max(L.x, 10), usable = L.pageW - 2 * left;
          const date = new Date(rec.createdAt).toLocaleString();
          const dateW = font.widthOfTextAtSize(latin(date), size);
          page.drawText(fit(rec.title || rec.domain, font, size, usable - dateW - 12), { x: left, y: pageH - L.top + 7, size, font, color: grey });
          page.drawText(latin(date), { x: L.pageW - left - dateW, y: pageH - L.top + 7, size, font, color: grey });
          const label = `Page ${done + 1} of ${total}`;
          const labelW = font.widthOfTextAtSize(label, size);
          const footY = pageH - L.top - (o.paper === 'long' ? h : pageH - 2 * L.top) - 13;
          page.drawText(fit(rec.url, font, size, usable - labelW - 12), { x: left, y: footY, size, font, color: grey });
          page.drawText(label, { x: L.pageW - left - labelW, y: footY, size, font, color: grey });
        }
        i++;
        done++;
        progress?.(done, total);
      }
    } finally { store.close(); }
  }
  await text?.finish();
  const bytes = await doc.save();
  return new Blob([bytes as BlobPart], { type: 'application/pdf' });
}
