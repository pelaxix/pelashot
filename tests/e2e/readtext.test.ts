// Reading the words off a picture, for what a page gave no words for: a picture opened from a
// file, and a page that draws part of its text itself. The words have to land where they are in
// the picture and go into the PDF, the page's own words have to stay as they were, and nothing
// may leave the browser while it happens (the harness counts every request, also from workers).
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'puppeteer-core';
import type { Word } from '../../src/shared/textlayer';
import { readPdf, wordsOf, type PdfPageRead } from '../pdfread';
import { Ext, startServer } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
let page: Page;
/** A screenshot of the test page as a file, and a capture of the same page with its own words. */
let picture = '';
let captured = '';
const dir = mkdtempSync(path.join(tmpdir(), 'pelashot-read-'));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** A word of the test page and where it is, in pixels from the top left of the page. */
type Known = [x: number, y: number, w: number, h: number, text: string];
/** The words the page has as text, and the ones it draws on its canvas. */
let own: Known[] = [];
let drawn: Known[] = [];

const plain = (s: string) => s.toLowerCase().replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, '');
const middleOn = (a: Word | Known, b: Word | Known) => {
  const x = a[0] + a[2] / 2, y = a[1] + a[3] / 2;
  return x >= b[0] - 3 && x <= b[0] + b[2] + 3 && y >= b[1] - 3 && y <= b[1] + b[3] + 3;
};
/** The known words that are among the read ones: the same letters, in the same place. */
const found = (known: Known[], words: Word[]) => known.filter((k) => words.some((r) => plain(r[4]) === plain(k[4]) && middleOn(r, k)));

async function openEditor(id: string): Promise<void> {
  await page.goto(`chrome-extension://${ext.id}/editor.html?id=${id}`);
  await page.waitForFunction('window.pelashotEditor');
  await page.waitForSelector('#savePdf');
  await wait(300);
}
/** Drops a file on the page the way the desktop does, and waits for the editor to show it. Returns the new capture's id. */
async function openPicture(file: string): Promise<string> {
  await page.goto(`chrome-extension://${ext.id}/editor.html`);
  await page.waitForSelector('#importPick');
  await page.bringToFront();
  const cdp = await page.createCDPSession();
  const data = { items: [], files: [file], dragOperationsMask: 1 };
  try {
    for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, x: 500, y: 300, data });
  } finally { await cdp.detach().catch(() => {}); }
  await page.waitForFunction('location.search.includes("id=") && window.pelashotEditor', { timeout: 30000 });
  await page.waitForSelector('#savePdf');
  await wait(300);
  return new URL(page.url()).searchParams.get('id')!;
}
const offer = () => page.$eval('#readText', (e) => [e.textContent, e.className, (e as HTMLElement).hidden]);
const tickBox = () => page.$eval('#pdfText', (e) => [(e as HTMLInputElement).checked, (e as HTMLInputElement).disabled]);
const note = () => page.$eval('#pdfTextNote', (e) => ((e as HTMLElement).hidden ? '' : e.textContent));
const about = async (id: string) => (await ext.captures()).find((c) => c.id === id)?.text;
/** Waits for a reading that was started to be over, however it ended. */
const readingOver = () => page.waitForFunction(() => (document.querySelector('#readRow') as HTMLElement).hidden, { timeout: 120000 });

async function savePdf(): Promise<PdfPageRead[]> {
  await page.select('#pdfPaper', 'long');
  await page.$eval('#pdfHeader', (el) => { (el as HTMLInputElement).checked = false; el.dispatchEvent(new Event('change')); });
  const [d] = await ext.saved(() => page.click('#savePdf'));
  return readPdf(new Uint8Array(readFileSync(d.file)));
}
/** Where a word that stands alone lies on a PDF page, in pixels of the picture from its top left: left, bottom, width. */
function placeOf(p: PdfPageRead, str: string): number[] | string {
  const hits = p.items.filter((it) => it.str.trim() === str);
  return hits.length === 1 ? [hits[0].x / 0.75, (p.height - hits[0].y) / 0.75, hits[0].w / 0.75] : `${hits.length} times on the page`;
}

beforeAll(async () => {
  server = await startServer(); ext = new Ext(); await ext.launch();
  const opened = await ext.open(`${server.url}/readable.html`);
  page = opened.page;
  ({ own, drawn } = await page.evaluate(() => {
    const own: [number, number, number, number, string][] = [];
    const walker = document.createTreeWalker(document.querySelector('main')!, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      for (const m of (node.nodeValue ?? '').matchAll(/\S+/g)) {
        range.setStart(node, m.index); range.setEnd(node, m.index + m[0].length);
        const r = range.getBoundingClientRect();
        // A full stop on its own after a link is not a word to look for.
        if (r.width > 0.5 && /[\p{L}\p{N}]/u.test(m[0])) own.push([r.left + scrollX, r.top + scrollY, r.width, r.height, m[0]]);
      }
    }
    return { own, drawn: (window as any).drawn as [number, number, number, number, string][] };
  }));
  picture = path.join(dir, 'garden.png');
  await page.screenshot({ path: picture as `${string}.png`, fullPage: true });
  captured = (await ext.capture(opened.tabId, 'full')).record.id;
}, 90000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; const requests = ext?.requests ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); expect(requests).toEqual([]); });

describe('reading the text off a picture', () => {
  it('knows the test page: words of its own, and words it draws', () => {
    expect(own.length).toBeGreaterThan(150);
    expect(drawn.length).toBeGreaterThan(70);
    expect(drawn.map((k) => k[4])).toContain('Beetroot');
  });

  it('reads an opened picture, and its PDF can then be searched', async () => {
    const id = await openPicture(picture);
    expect(await note()).toBe('An opened picture has no page text, so its PDF is a picture only.');
    expect(await offer()).toEqual(['Read the text from the picture', 'soft', false]);
    expect(await tickBox()).toEqual([false, true]);

    await page.click('#readText');
    await readingOver();
    expect(await note()).toBe('The words were read off the picture, so a letter may be wrong here and there, and there are no links.');
    expect((await offer())[2]).toBe(true);
    expect(await tickBox()).toEqual([true, false]);

    const layer = (await ext.text(id))!;
    expect(await about(id)).toEqual({ words: layer.words.length, links: 0, read: 'only' });
    expect(layer.links).toEqual([]);
    // Nearly all the words, each where it is in the picture: plain text, the table with its dark
    // header and tinted cells, and the sheet the page drew.
    const all = [...own, ...drawn];
    const got = found(all, layer.words);
    const lost = all.filter((k) => !got.includes(k)).map((k) => k[4]);
    expect(got.length, `not found: ${lost.join(' ')}`).toBeGreaterThanOrEqual(0.96 * all.length);
    for (const word of ['Member', 'Amount', 'Status', 'Overdue', 'Settled', 'Beetroot', 'Keeper', 'marquee']) expect(got.map((k) => k[4]), word).toContain(word);
    // And hardly anything that is not there.
    expect(layer.words.length).toBeLessThanOrEqual(1.06 * all.length);

    const [pdf] = await savePdf();
    const inPdf = wordsOf([pdf]).map(plain);
    const missing = layer.words.map((w) => plain(w[4])).filter((w) => w && !inPdf.includes(w));
    expect(missing).toEqual([]);
    expect(pdf.lines.join('\n')).toContain('Twelve members met in the village hall on Thursday evening.');
    // A word lies on its own pixels: its left edge, the bottom of its line and its width.
    for (const word of ['Overdue', 'Beetroot', 'Parsnips']) {
      const [x, y, w, h] = layer.words.find((r) => r[4] === word)!;
      const at = placeOf(pdf, word);
      expect(Array.isArray(at) && Math.abs(at[0] - x) < 0.5 && Math.abs(at[1] - (y + h)) < 0.5 && Math.abs(at[2] - w) < 0.5, `${word}: ${JSON.stringify(at)} against ${[x, y + h, w]}`).toBe(true);
      const known = [...own, ...drawn].find((k) => k[4] === word)!;
      expect(Math.abs(x - known[0]), `${word} starts at ${x}, on the page at ${known[0]}`).toBeLessThan(4);
    }
  }, 180000);

  it('adds what a page drew itself to the words the page gave, and changes none of those', async () => {
    await openEditor(captured);
    const before = (await ext.text(captured))!;
    expect(before.links.map((l) => l[4])).toEqual(['https://example.com/garden/archive']);
    expect(found(own, before.words).length).toBe(own.length);
    expect(found(drawn, before.words)).toEqual([]);
    expect(await note()).toBe('');
    expect(await offer()).toEqual(['Read the picture too', 'link', false]);
    expect(await tickBox()).toEqual([true, false]);

    await page.click('#readText');
    await readingOver();
    expect(await note()).toBe('Words read off the picture were added to the page\'s own. A letter may be wrong in those.');
    expect((await offer())[2]).toBe(true);

    const after = (await ext.text(captured))!;
    expect(after.words.slice(0, before.words.length)).toEqual(before.words);
    expect(after.links).toEqual(before.links);
    expect(await about(captured)).toEqual({ words: after.words.length, links: 1, read: 'too' });
    const added = after.words.slice(before.words.length);
    const got = found(drawn, added);
    expect(got.length, `not found: ${drawn.filter((k) => !got.includes(k)).map((k) => k[4]).join(' ')}`).toBeGreaterThanOrEqual(0.93 * drawn.length);
    // No word of the page was added a second time.
    expect(added.filter((r) => own.some((k) => middleOn(r, k))).map((r) => r[4])).toEqual([]);
    expect(added.length).toBeLessThanOrEqual(1.1 * drawn.length);

    const [pdf] = await savePdf();
    const text = pdf.lines.join('\n');
    expect(text).toContain('Twelve members met in the village hall on Thursday evening.');
    for (const word of ['Beetroot', 'Parsnips', 'Wilfred']) expect(text).toContain(word);
    expect(pdf.links.map((l) => l.url)).toEqual(['https://example.com/garden/archive']);
    // Opened again, the capture still says where its words came from, and does not offer to read it twice.
    await openEditor(captured);
    expect(await note()).toBe('Words read off the picture were added to the page\'s own. A letter may be wrong in those.');
    expect((await offer())[2]).toBe(true);
  }, 180000);

  it('can be stopped, and then nothing is kept', async () => {
    const id = await openPicture(picture);
    await page.click('#readText');
    await page.waitForFunction(() => !(document.querySelector('#readRow') as HTMLElement).hidden);
    expect((await offer())[2]).toBe(true);
    expect(await note()).toBe('Reading the words off the picture, here on this computer.');
    await page.click('#readStop');
    await readingOver();
    expect(await offer()).toEqual(['Read the text from the picture', 'soft', false]);
    expect(await note()).toBe('An opened picture has no page text, so its PDF is a picture only.');
    expect(await tickBox()).toEqual([false, true]);
    await wait(1500);
    expect(await about(id)).toBeUndefined();
    expect(await ext.text(id)).toBeUndefined();
    // And it can be started again afterwards.
    await page.click('#readText');
    await readingOver();
    expect((await about(id))?.read).toBe('only');
  }, 180000);

  it('says so when a picture has no words in it', async () => {
    const blank = path.join(dir, 'blank.png');
    await page.goto(`${server.url}/img?c=7`);
    await page.screenshot({ path: blank as `${string}.png` });
    const id = await openPicture(blank);
    await page.click('#readText');
    await readingOver();
    expect(await page.$eval('.toast', (e) => e.textContent)).toBe('No words were found in the picture.');
    expect(await offer()).toEqual(['Read the text from the picture', 'soft', false]);
    expect(await about(id)).toBeUndefined();
  }, 120000);
});
