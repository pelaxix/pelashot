// Reads PDFs back in tests with PDF.js, the PDF engine of Firefox. It knows nothing of how
// PelaShot writes them, so what it finds is what a reader would find.
import { getDocument } from 'pdfjs-dist/legacy/build/pdf.mjs';

/** A piece of text as it lies on the page: left edge, baseline, width and height, in points from the bottom left. */
export interface PdfItem { str: string; x: number; y: number; w: number; h: number }
export interface PdfLink { rect: [number, number, number, number]; url: string }
export interface PdfPageRead {
  width: number;
  height: number;
  items: PdfItem[];
  /** The text line by line, as someone copying it out would get it. */
  lines: string[];
  links: PdfLink[];
}

export async function readPdf(data: Uint8Array): Promise<PdfPageRead[]> {
  // PDF.js keeps the bytes it is given, so it gets a copy of its own.
  const task = getDocument({ data: data.slice(), verbosity: 0 });
  const doc = await task.promise;
  const out: PdfPageRead[] = [];
  for (let n = 1; n <= doc.numPages; n++) {
    const page = await doc.getPage(n);
    const [x0, y0, x1, y1] = page.view;
    const content = await page.getTextContent();
    const items: PdfItem[] = [];
    const lines: string[] = [];
    let line = '';
    for (const it of content.items) {
      if (!('str' in it)) continue;
      if (it.str.trim()) items.push({ str: it.str, x: it.transform[4], y: it.transform[5], w: it.width, h: it.height });
      line += it.str;
      if (it.hasEOL) { lines.push(line); line = ''; }
    }
    if (line) lines.push(line);
    const links = (await page.getAnnotations()).filter((a) => a.subtype === 'Link')
      .map((a) => ({ rect: a.rect as [number, number, number, number], url: String(a.url ?? a.unsafeUrl ?? '') }));
    out.push({ width: x1 - x0, height: y1 - y0, items, lines, links });
  }
  await task.destroy();
  return out;
}

/** Every word of the pages, in order, without regard to how the lines were cut. */
export const wordsOf = (pages: PdfPageRead[]): string[] => pages.flatMap((p) => p.lines.join(' ').split(/\s+/).filter(Boolean));
