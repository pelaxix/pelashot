// Searchable PDFs: the words and links kept with a capture end up in the PDF, each on its own
// pixels, and nothing that was blurred, blacked out or cropped away ends up there at all. The PDFs
// are read back with PDF.js, which knows nothing of how they were written.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName } from 'pdf-lib';
import type { Page } from 'puppeteer-core';
import type { TextLayer } from '../../src/shared/textlayer';
import { readPdf, wordsOf, type PdfPageRead } from '../pdfread';
import { Ext, pad, readerWords, startServer } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
let page: Page;
let id = '';
let size = { w: 0, h: 0 };
let layer: TextLayer;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MM = 72 / 25.4;
const sorted = (a: string[]) => [...a].sort();

async function openEditor(captureId = id) {
  await page.goto(`chrome-extension://${ext.id}/editor.html?id=${captureId}`);
  await page.waitForFunction('window.pelashotEditor');
  await page.waitForSelector('#savePdf');
  await wait(300);
}
const ed = <T>(fn: string): Promise<T> => page.evaluate(`(() => { const E = window.pelashotEditor; return ${fn}; })()`) as Promise<T>;
async function drag(x0: number, y0: number, x1: number, y1: number) {
  const a = await ed<{ x: number; y: number }>(`E.toScreen(${x0}, ${y0})`), b = await ed<{ x: number; y: number }>(`E.toScreen(${x1}, ${y1})`);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}
const tick = (sel: string, on: boolean) => page.$eval(sel, (el, on) => { (el as HTMLInputElement).checked = on; el.dispatchEvent(new Event('change')); }, on);
const type = (sel: string, value: number) => page.$eval(sel, (el, v) => { (el as HTMLInputElement).value = String(v); el.dispatchEvent(new Event('change')); }, value);

/** Sets every PDF control in the editor, so that no test depends on what the one before it left behind. */
async function choose(o: { paper?: string; landscape?: boolean; header?: boolean; text?: boolean; margin?: number } = {}) {
  await page.select('#pdfPaper', o.paper ?? 'long');
  await tick('#pdfLandscape', o.landscape ?? false);
  await tick('#pdfHeader', o.header ?? false);
  await type('#pdfMargin', o.margin ?? 10);
  if (!(await page.$eval('#pdfText', (el) => (el as HTMLInputElement).disabled))) await tick('#pdfText', o.text ?? true);
}

/** Saves the capture in the editor as a PDF and reads the file back. */
async function savePdf(): Promise<{ file: string; pages: PdfPageRead[] }> {
  const [d] = await ext.saved(() => page.click('#savePdf'));
  return { file: d.file, pages: await readPdf(new Uint8Array(readFileSync(d.file))) };
}
/** The names of the fonts a PDF carries. */
async function fontsIn(file: string): Promise<string[]> {
  const doc = await PDFDocument.load(readFileSync(file));
  return doc.context.enumerateIndirectObjects().map(([, o]) => o)
    .filter((o): o is PDFDict => o instanceof PDFDict && o.get(PDFName.of('Type')) === PDFName.of('Font'))
    .map((d) => String(d.get(PDFName.of('BaseFont')))).sort();
}

const ruler = (i: number) => layer.words.find((w) => w[4] === `M${pad(i)}`)!;
/** Where a piece of text is on a PDF page, rounded to a hundredth of a point: left, baseline, width, height. */
const boxOf = (p: PdfPageRead, str: string) => {
  const hits = p.items.filter((it) => it.str === str);
  return hits.length === 1 ? [hits[0].x, hits[0].y, hits[0].w, hits[0].h].map((v) => Math.round(v * 100) / 100) : `${hits.length} times on the page`;
};
const near = (got: unknown, want: number[], tolerance = 0.06) => Array.isArray(got) && got.every((v, i) => Math.abs(v - want[i]) <= tolerance);

beforeAll(async () => {
  server = await startServer(); ext = new Ext(); await ext.launch();
  const opened = await ext.open(`${server.url}/text.html`);
  page = opened.page;
  const shot = await ext.capture(opened.tabId, 'full');
  id = shot.record.id;
  size = { w: shot.width, h: shot.height };
  layer = (await ext.text(id))!;
  await openEditor();
}, 90000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });

describe('searchable PDF', () => {
  it('offers searchable text, switched on, for a capture that has the page text', async () => {
    expect(layer.words.length).toBeGreaterThan(1000);
    expect(await page.$eval('#pdfText', (el) => [(el as HTMLInputElement).checked, (el as HTMLInputElement).disabled])).toEqual([true, false]);
    expect(await page.$eval('#pdfTextNote', (el) => (el as HTMLElement).hidden)).toBe(true);
  });

  it('puts every word into a one-page PDF, in reading order, on its own pixels', async () => {
    await choose();
    const { file, pages } = await savePdf();
    expect(pages.length).toBe(1);
    expect([pages[0].width, pages[0].height]).toEqual([size.w * 0.75, size.h * 0.75]);
    // The same words, in the same order, as the page had.
    expect(wordsOf(pages)).toEqual(readerWords(layer.words));
    expect(pages[0].lines.join('\n')).not.toMatch(/SECRET|UNREAD/);
    for (const line of ['Water is H2O, bold, a link. Code: foo(bar) ends.', 'שלום עולם', 'The last words of the page are LASTMARK zyzzyva.', 'COOKIE-BAR-SHOWN-ONCE']) expect(pages[0].lines).toContain(line);
    // Every word of the ruler down the side lies where its pixels are: three quarters of a point per pixel, measured up from the bottom.
    const wrong: string[] = [];
    for (let i = 1; i <= 104; i++) {
      const [x, y, w, h] = ruler(i);
      const got = boxOf(pages[0], `M${pad(i)}`);
      if (!near(got, [x * 0.75, (size.h - y - h) * 0.75, w * 0.75, h * 0.75])) wrong.push(`M${pad(i)}: ${got}`);
    }
    expect(wrong).toEqual([]);
    // The links can be clicked where they are in the picture, and nothing else can.
    expect(pages[0].links.map((l) => l.url)).toEqual(layer.links.map((l) => l[4]));
    pages[0].links.forEach((l, i) => {
      const [x, y, w, h] = layer.links[i];
      expect(near(l.rect, [x * 0.75, (size.h - y - h) * 0.75, (x + w) * 0.75, (size.h - y) * 0.75], 0.02), `link ${l.url} at ${l.rect}`).toBe(true);
    });
    // One small font, used for the unseen text only.
    expect(await fontsIn(file)).toEqual(['/PelaShotText', '/PelaShotText']);
  });

  it('gives each word to one page when the PDF is cut into A4 sheets', async () => {
    await choose({ paper: 'a4' });
    const { pages } = await savePdf();
    const m = 10 * MM, ptPerPx = (595.28 - 2 * m) / size.w, slice = Math.floor((841.89 - 2 * m) / ptPerPx);
    expect(pages.length).toBe(Math.ceil(size.h / slice));
    for (const p of pages) expect([p.width, p.height]).toEqual([595.28, 841.89]);
    // Every word once, on some page.
    expect(sorted(wordsOf(pages))).toEqual(sorted(readerWords(layer.words)));
    const wrong: string[] = [];
    let across = 0;
    for (let i = 1; i <= 104; i++) {
      const [x, y, w, h] = ruler(i);
      // The page that holds the middle of the word has it, and has the part of it that is on that page.
      const n = Math.floor((y + h / 2) / slice);
      const top = Math.max(y, n * slice), bottom = Math.min(y + h, (n + 1) * slice);
      if (bottom - top < h) across++;
      const got = boxOf(pages[n], `M${pad(i)}`);
      if (!near(got, [m + x * ptPerPx, 841.89 - m - (bottom - n * slice) * ptPerPx, w * ptPerPx, (bottom - top) * ptPerPx])) wrong.push(`M${pad(i)} on page ${n + 1}: ${got}`);
      for (let k = 0; k < pages.length; k++) if (k !== n && pages[k].items.some((it) => it.str === `M${pad(i)}`)) wrong.push(`M${pad(i)} also on page ${k + 1}`);
    }
    expect(wrong).toEqual([]);
    // The test page is laid out so that a page edge passes through one of the words.
    expect(across).toBeGreaterThan(0);
    // Links are on the page that shows them.
    expect(pages.flatMap((p) => p.links.map((l) => l.url))).toEqual(layer.links.map((l) => l[4]));
    const [x, y, w, h] = layer.links[0];
    expect(near(pages[0].links[0].rect, [m + x * ptPerPx, 841.89 - m - (y + h) * ptPerPx, m + (x + w) * ptPerPx, 841.89 - m - y * ptPerPx], 0.02)).toBe(true);
  });

  it('keeps the words in place on larger paper, on paper on its side and on a custom size, with header and footer', async () => {
    await choose({ paper: 'a3', landscape: true, header: true });
    let { pages, file } = await savePdf();
    const m = 10 * MM, ptPerPx = (1190.55 - 2 * m) / size.w;
    for (const p of pages) expect([p.width, p.height]).toEqual([1190.55, 841.89]);
    expect(pages.length).toBe(Math.ceil(size.h / Math.floor((841.89 - 2 * m) / ptPerPx)));
    const [x, y, w, h] = ruler(3);
    expect(near(boxOf(pages[0], 'M003'), [m + x * ptPerPx, 841.89 - m - (y + h) * ptPerPx, w * ptPerPx, h * ptPerPx])).toBe(true);
    // The header and footer are ordinary, visible text beside the page's own words.
    expect(pages[1].lines.some((l) => l.includes(`Page 2 of ${pages.length}`))).toBe(true);
    const words = wordsOf(pages);
    for (const word of readerWords(layer.words)) expect(words, word).toContain(word);
    expect(await fontsIn(file)).toEqual(['/Helvetica', '/PelaShotText', '/PelaShotText']);

    await choose({ paper: 'custom', margin: 0 });
    await type('#pdfCustomW', 120);
    await type('#pdfCustomH', 200);
    ({ pages, file } = await savePdf());
    for (const p of pages) expect([p.width, p.height].map((v) => Math.round(v * 100) / 100)).toEqual([340.16, 566.93]);
    const scale = 120 * MM / size.w;
    expect(near(boxOf(pages[0], 'M003'), [x * scale, 200 * MM - (y + h) * scale, w * scale, h * scale])).toBe(true);
    expect(sorted(wordsOf(pages))).toEqual(sorted(readerWords(layer.words)));
    // What was chosen is remembered for the next PDF.
    const s = await ext.driver.evaluate(() => chrome.storage.local.get(['pdfPaper', 'pdfCustomW', 'pdfCustomH', 'pdfMargin', 'pdfLandscape', 'pdfHeader']));
    expect(s).toEqual({ pdfPaper: 'custom', pdfCustomW: 120, pdfCustomH: 200, pdfMargin: 0, pdfLandscape: false, pdfHeader: false });
  });

  it('shows only the size controls that the chosen paper uses', async () => {
    const shown = () => page.evaluate(() => ['pdfCustomW', 'pdfLandscape', 'pdfMargin'].filter((n) => !(document.getElementById(n)!.closest('.row, label') as HTMLElement).hidden));
    await page.select('#pdfPaper', 'long');
    expect(await shown()).toEqual([]);
    await page.select('#pdfPaper', 'a4');
    expect(await shown()).toEqual(['pdfLandscape', 'pdfMargin']);
    await page.select('#pdfPaper', 'custom');
    expect(await shown()).toEqual(['pdfCustomW', 'pdfMargin']);
    await page.select('#pdfPaper', 'long');
  });

  it('makes a picture-only PDF when searchable text is switched off', async () => {
    await choose({ text: false });
    const { file, pages } = await savePdf();
    expect(pages.map((p) => [p.items.length, p.links.length])).toEqual([[0, 0]]);
    expect(await fontsIn(file)).toEqual([]);
    expect((await ext.driver.evaluate(() => chrome.storage.local.get('pdfText'))).pdfText).toBe(false);
  });

  it('leaves out the words and links under a black box or a blur, but not under a highlighter', async () => {
    await choose();
    // A black box over the third ruler word, a blur over the word "link" (which is a link), a highlighter over "MAGENTA".
    await page.keyboard.press('k');
    await drag(4, 84, 52, 111);
    await page.keyboard.press('b');
    await drag(311, 80, 343, 106);
    await page.keyboard.press('h');
    await drag(470, 64, 555, 64);
    await page.keyboard.press('v');
    expect(await ed<string[]>('E.edits.items.map((i) => i.type)')).toEqual(['blackout', 'blur', 'highlighter']);
    const { pages } = await savePdf();
    const words = wordsOf(pages);
    expect(words).not.toContain('M003');
    for (const kept of ['M002', 'M004', 'MAGENTA']) expect(words.filter((w) => w === kept), kept).toEqual([kept]);
    // The blurred word and the full stop that touched it are gone from the sentence, and so is the link's address.
    expect(pages[0].lines).toContain('Water is H2O, bold, a Code: foo(bar) ends.');
    expect(words.length).toBe(readerWords(layer.words).length - 2);
    expect(pages[0].links.map((l) => l.url)).toEqual(layer.links.slice(1).map((l) => l[4]));
    expect(readFileSync((await ext.downloadList())[0].file).includes('example.com/dot')).toBe(false);
  });

  it('leaves out what was cropped away, and any word the crop cuts through', async () => {
    await choose();
    await page.keyboard.press('c');
    await drag(0, 40, 520, 600);
    await page.keyboard.press('Enter');
    const crop = await ed<{ x: number; y: number; w: number; h: number }>('E.edits.crop');
    expect(Math.abs(crop.x) + Math.abs(crop.y - 40) + Math.abs(crop.w - 520) + Math.abs(crop.h - 560)).toBeLessThan(8);
    const { pages } = await savePdf();
    expect(pages.length).toBe(1);
    expect([pages[0].width, pages[0].height].map((v) => Math.round(v * 100) / 100)).toEqual([crop.w * 0.75, crop.h * 0.75].map((v) => Math.round(v * 100) / 100));
    const words = wordsOf(pages);
    // The ruler words inside the crop, without the one under the black box. The first is above the crop, the sixteenth below it.
    expect(words.filter((w) => /^M\d\d\d$/.test(w))).toEqual([2, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15].map((i) => `M${pad(i)}`));
    // The right edge of the crop passes through "MAGENTA": half of it shows, so none of it is in the text.
    expect(words).not.toContain('MAGENTA');
    expect(words).not.toContain('word.');
    expect(pages[0].lines).toContain('Plain words with bold and italic ones, then a');
    // Words are measured from the corner of the crop.
    const [x, y, w, h] = ruler(5);
    expect(near(boxOf(pages[0], 'M005'), [(x - crop.x) * 0.75, (crop.h - (y + h - crop.y)) * 0.75, w * 0.75, h * 0.75])).toBe(true);
    // Links outside the crop are gone; the one inside is where it now is.
    expect(pages[0].links.map((l) => l.url)).toEqual([]);

    // Exporting at half size changes the pixels, not where things are on the page.
    await page.click('button[title="Change the exported size"]');
    await page.$eval('.pop input', (el, v) => { (el as HTMLInputElement).value = String(v); el.dispatchEvent(new Event('input')); }, Math.round(crop.w / 2));
    await page.click('.pop button.primary');
    const half = (await savePdf()).pages;
    expect(Math.abs(half[0].width - crop.w * 0.75)).toBeLessThan(1);
    expect(wordsOf(half)).toEqual(words);
    expect(near(boxOf(half[0], 'M005'), [(x - crop.x) * 0.75, (crop.h - (y + h - crop.y)) * 0.75, w * 0.75, h * 0.75], 0.8)).toBe(true);
  });

  it('says so, and makes a picture-only PDF, for a capture taken without the page text', async () => {
    await ext.set({ captureText: false });
    const opened = await ext.open(`${server.url}/text.html`);
    const shot = await ext.capture(opened.tabId, 'visible');
    await ext.set({ captureText: true });
    expect(shot.record.text).toBeUndefined();
    await openEditor(shot.record.id);
    expect(await page.$eval('#pdfText', (el) => [(el as HTMLInputElement).checked, (el as HTMLInputElement).disabled])).toEqual([false, true]);
    expect(await page.$eval('#pdfTextNote', (el) => [(el as HTMLElement).hidden, el.textContent])).toEqual([false, 'No page text was kept with this capture, so its PDF is a picture only.']);
    await choose();
    const { file, pages } = await savePdf();
    expect(pages.map((p) => [p.items.length, p.links.length])).toEqual([[0, 0]]);
    expect(await fontsIn(file)).toEqual([]);
    // The setting itself is untouched: the next capture with text gets searchable PDFs again.
    expect((await ext.driver.evaluate(() => chrome.storage.local.get('pdfText'))).pdfText).toBe(true);
  });

  it('puts the words of every tab into the PDF made from all tabs', async () => {
    await ext.set({ allTabsMode: 'full', allTabsOutput: 'pdf', pdfPaper: 'long', pdfHeader: false, pdfText: true });
    const opened = await ext.open(`${server.url}/article.html`);
    await ext.driver.evaluate(async (url) => {
      const me = (await chrome.windows.getCurrent()).id;
      const win = (await chrome.windows.getAll()).find((w) => w.id !== me)!;
      await chrome.tabs.create({ windowId: win.id, url, active: false });
    }, `${server.url}/text.html`);
    await wait(1500);
    const t0 = Date.now();
    const [d] = await ext.saved(() => ext.driver.evaluate(async () => {
      const me = (await chrome.windows.getCurrent()).id;
      const win = (await chrome.windows.getAll()).find((w) => w.id !== me)!;
      await chrome.runtime.sendMessage({ ns: 'pelashot', type: 'alltabs', windowId: win.id });
    }), 120000);
    expect(d.file).toMatch(/\.pdf$/);
    const pages = await readPdf(new Uint8Array(readFileSync(d.file)));
    const shots = (await ext.captures(t0)).sort((a, b) => a.createdAt - b.createdAt);
    expect(shots.map((c) => new URL(c.url).pathname)).toEqual(['/article.html', '/text.html']);
    expect(pages.length).toBe(2);
    for (let i = 0; i < 2; i++) {
      const text = (await ext.text(shots[i].id))!;
      expect(wordsOf([pages[i]]), shots[i].url).toEqual(readerWords(text.words));
      expect(pages[i].links.map((l) => l.url)).toEqual(text.links.map((l) => l[4]));
    }
    expect(wordsOf([pages[0]]).join(' ')).toContain('How a small team kept its documentation honest');
    await ext.set({ allTabsOutput: 'files' });
    await wait(500);
    for (const p of await ext.browser.pages()) if (p !== opened.page && p !== ext.driver) await p.close();
  }, 180000);
});
