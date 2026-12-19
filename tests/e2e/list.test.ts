// Capturing a list of addresses: each page is opened in a tab of its own, captured and closed.
import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDocument } from 'pdf-lib';
import type { Page } from 'puppeteer-core';
import type { Batch } from '../../src/shared/types';
import { Ext, bandColor, same, startServer } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
let page: Page;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Nothing listens on this port, so the browser shows its own "cannot be reached" page. */
const DEAD = 'http://127.0.0.1:9/nobody-home';

const batch = () => ext.driver.evaluate(async () => (await chrome.storage.session.get('batch')).batch as Batch | undefined);
const status = () => page.$eval('#status', (e) => e.textContent);
const rows = () => page.$$eval('.res', (els) => els.map((e) => ({
  url: e.querySelector('.url')!.textContent, state: e.querySelector('.state')!.textContent, note: e.querySelector('.note')?.textContent ?? '', cls: e.className,
})));

async function openList(): Promise<void> {
  await page.goto(`chrome-extension://${ext.id}/list.html`);
  await page.waitForSelector('#go');
  await page.bringToFront();
  await wait(200);
}
/** Puts text in the list the way pasting does. */
async function fill(text: string): Promise<void> {
  await page.$eval('#urls', (el, text) => { (el as HTMLTextAreaElement).value = text; el.dispatchEvent(new Event('input', { bubbles: true })); }, text);
}
/** Waits for the list that is running to come to its end. The list page is in the background meanwhile, so the wait is done from outside it. */
async function finished(timeout = 90000): Promise<Batch> {
  const t0 = Date.now();
  for (;;) {
    const b = await batch();
    if (b && !b.running) { await wait(400); return b; }
    if (Date.now() - t0 > timeout) throw new Error(`the list did not finish: ${JSON.stringify(b)}`);
    await wait(250);
  }
}
/** The tabs of the window under test, by address. */
const tabs = () => ext.driver.evaluate(async () => {
  const me = (await chrome.windows.getCurrent()).id;
  return (await chrome.tabs.query({})).filter((t) => t.windowId !== me).map((t) => ({ url: t.url ?? '', active: t.active }));
});

beforeAll(async () => {
  server = await startServer(); ext = new Ext(); await ext.launch();
  page = (await ext.open(`${server.url}/bands.html?n=2`)).page;
  await ext.set({ allTabsMode: 'full', allTabsOutput: 'history', batchDelay: 0, subfolder: 'PelaShot', filenameTemplate: '{domain}_{mode}_{n}' });
}, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; const requests = ext?.requests ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); expect(requests).toEqual([]); });

describe('capturing a list of pages', () => {
  it('counts the pages on a pasted list and remembers the list', async () => {
    await openList();
    expect(await page.$eval('#go', (e) => [(e as HTMLButtonElement).disabled, e.textContent])).toEqual([true, 'Capture']);
    expect(await page.$eval('#done', (e) => (e as HTMLElement).hidden)).toBe(true);
    await fill(['Pages to check', `${server.url}/bands.html?n=3`, `- ${server.url}/article.html`, `${server.url}/bands.html?n=3`, 'example.org/about'].join('\n'));
    expect(await page.$eval('#count', (e) => e.textContent)).toBe('3 pages to capture. 1 line has no web address and will be left out. 1 address is on the list more than once and will be captured once.');
    expect(await page.$eval('#go', (e) => [(e as HTMLButtonElement).disabled, e.textContent])).toEqual([false, 'Capture 3 pages']);
    await fill('just some words');
    expect(await page.$eval('#count', (e) => e.textContent)).toBe('There is no web address on the list yet. 1 line has no web address and will be left out.');
    expect(await page.$eval('#go', (e) => (e as HTMLButtonElement).disabled)).toBe(true);
    await fill(`${server.url}/bands.html?n=3`);
    expect(await page.$eval('#go', (e) => e.textContent)).toBe('Capture 1 page');
    await wait(500);
    await page.reload();
    await page.waitForSelector('#go');
    expect(await page.$eval('#urls', (e) => (e as HTMLTextAreaElement).value)).toBe(`${server.url}/bands.html?n=3`);
    // The choices are the ones in Settings, and changing them here changes them there.
    expect(await page.$$eval('#mode, #output, #delay', (els) => els.map((e) => (e as HTMLSelectElement).value))).toEqual(['full', 'history', '0']);
    await page.select('#delay', '3');
    await wait(200);
    expect((await ext.driver.evaluate(() => chrome.storage.local.get('batchDelay'))).batchDelay).toBe(3);
    await ext.set({ batchDelay: 0 });
  });

  it('captures each page in turn, and says how each one went', async () => {
    await openList();
    const list = [`${server.url}/bands.html?n=3`, DEAD, `${server.url}/bands.html?n=30&sticky`];
    await fill(list.join('\n'));
    const t0 = Date.now();
    await page.click('#go');
    const b = await finished();
    expect(b.items.map((i) => i.state)).toEqual(['done', 'failed', 'done']);
    expect(b.stopped).toBeUndefined();
    expect(b.saved).toBe('');
    // Two captures, in the order of the list, each the whole of its page.
    const made = (await ext.captures(t0)).reverse();
    expect(made.map((c) => [c.url, c.mode])).toEqual([[list[0], 'full'], [list[2], 'full']]);
    expect(made.map((c) => c.id)).toEqual([b.items[0].id, b.items[2].id]);
    const tall = await ext.read(made[1].id);
    expect(tall.height).toBe(6060);
    for (const y of [300, 2900, 5900]) expect(same(tall.px(400, y), bandColor(Math.floor((y - 60) / 200)))).toBe(true);
    expect((await ext.read(made[0].id)).height).toBeGreaterThanOrEqual(600);
    // The tabs it opened are closed again, and the list page is back in front.
    const open = await tabs();
    expect(open.filter((t) => list.includes(t.url) || t.url.includes('nobody-home'))).toEqual([]);
    expect(open.find((t) => t.active)?.url).toBe(`chrome-extension://${ext.id}/list.html`);
    await page.bringToFront();
    await page.waitForFunction(() => document.getElementById('status')!.textContent!.startsWith('Captured'), { polling: 100 });
    expect(await status()).toBe('Captured 2 of 3 pages. They are in History.');
    expect(await page.$eval('#doneTitle', (e) => e.textContent)).toBe('How it went');
    expect(await rows()).toEqual([
      { url: list[0], state: 'Captured · Open', note: '', cls: 'res done' },
      { url: list[1], state: 'Not captured', note: 'The page could not be loaded.', cls: 'res failed' },
      { url: list[2], state: 'Captured · Open', note: '', cls: 'res done' },
    ]);
    expect(await page.$$eval('.res a', (els) => els.map((a) => (a as HTMLAnchorElement).getAttribute('href')))).toEqual(made.map((c) => `editor.html?id=${c.id}`));
    // The list can be run again: nothing is left switched off.
    expect(await page.$$eval('#urls, #mode, #output, #delay, #go', (els) => els.map((e) => (e as HTMLInputElement).disabled))).toEqual([false, false, false, false, false]);
    expect(await ext.driver.evaluate(() => chrome.action.getBadgeText({}))).toBe('');
  }, 120000);

  it('saves the captures as files, without asking where for each one', async () => {
    await ext.set({ allTabsOutput: 'files', allTabsMode: 'visible', saveAs: true });
    await ext.inWorker(() => {
      const g = globalThis as any;
      g.askedFor = [];
      if (g.hooked) return;
      g.hooked = true;
      const real = chrome.downloads.download.bind(chrome.downloads);
      (chrome.downloads as any).download = (o: chrome.downloads.DownloadOptions) => { g.askedFor.push([o.filename, !!o.saveAs]); return real(o); };
    });
    await openList();
    await fill(`${server.url}/bands.html?n=3\n${server.url}/article.html`);
    const t0 = Date.now();
    const files = await ext.saved(async () => { await page.click('#go'); await finished(); });
    expect(files.length).toBe(2);
    for (const f of files) expect(readFileSync(f.file).subarray(1, 4).toString()).toBe('PNG');
    expect(await ext.inWorker(() => (globalThis as any).askedFor)).toEqual([[expect.stringMatching(/^PelaShot\/127\.0\.0\.1_visible_\d+\.png$/), false], [expect.stringMatching(/^PelaShot\/127\.0\.0\.1_visible_\d+\.png$/), false]]);
    expect((await ext.captures(t0)).map((c) => c.mode)).toEqual(['visible', 'visible']);
    await page.bringToFront();
    await page.waitForFunction(() => document.getElementById('status')!.textContent!.startsWith('Captured'), { polling: 100 });
    expect(await status()).toBe('Captured all 2 pages. Saved 2 files to Downloads/PelaShot.');
    await ext.set({ saveAs: false, allTabsMode: 'full' });
  }, 120000);

  it('saves the captures as one PDF', async () => {
    await ext.set({ allTabsOutput: 'pdf', pdfPaper: 'long', pdfHeader: false });
    await ext.inWorker(() => { (globalThis as any).askedFor = []; });
    await openList();
    await fill(`${server.url}/bands.html?n=3\n${server.url}/bands.html?n=5`);
    const [pdf, ...others] = await ext.saved(async () => { await page.click('#go'); await finished(); });
    expect(others).toEqual([]);
    expect(pdf.mime).toBe('application/pdf');
    expect(await ext.inWorker(() => (globalThis as any).askedFor)).toEqual([[expect.stringMatching(/^PelaShot\/127\.0\.0\.1_list_\d+\.pdf$/), false]]);
    const doc = await PDFDocument.load(readFileSync(pdf.file));
    expect(doc.getPageCount()).toBe(2);
    expect(doc.getPages().map((p) => Math.round(p.getHeight() / p.getWidth() * 100) / 100)).toEqual(await ext.captures().then((all) => all.slice(0, 2).reverse().map((c) => Math.round(c.height / c.width * 100) / 100)));
    await page.bringToFront();
    await page.waitForFunction(() => document.getElementById('status')!.textContent!.startsWith('Captured'), { polling: 100 });
    expect(await status()).toBe('Captured all 2 pages. Saved one PDF to Downloads/PelaShot.');
    await ext.set({ allTabsOutput: 'history' });
  }, 120000);

  it('stops when someone comes back to the list, and keeps what it has', async () => {
    await ext.set({ batchDelay: 3 });
    await openList();
    const list = [`${server.url}/bands.html?n=3`, `${server.url}/bands.html?n=4`, `${server.url}/bands.html?n=5`];
    await fill(list.join('\n'));
    const t0 = Date.now();
    await page.click('#go');
    // Wait for the first page to be done and the second to be on its way, then come back to the list.
    for (let i = 0; i < 200; i++) { const b = await batch(); if (b?.items[0].state === 'done' && b.items[1].state === 'loading') break; await wait(100); }
    // While it runs, a second list is refused.
    expect(await ext.driver.evaluate(() => chrome.runtime.sendMessage({ ns: 'pelashot', type: 'urls', urls: ['https://example.com/'] }))).toEqual({ error: 'A list is already being captured.' });
    await page.bringToFront();
    const b = await finished();
    expect(b.items.map((i) => i.state)).toEqual(['done', 'waiting', 'waiting']);
    expect(b.stopped).toBe('You switched to another tab, so the list stopped there.');
    expect((await ext.captures(t0)).map((c) => c.url)).toEqual([list[0]]);
    expect((await tabs()).filter((t) => list.includes(t.url))).toEqual([]);
    await page.waitForFunction(() => document.getElementById('status')!.textContent!.startsWith('Captured'), { polling: 100 });
    expect(await status()).toBe('Captured 1 of 3 pages. You switched to another tab, so the list stopped there. It is in History.');
    expect((await rows()).map((r) => r.state)).toEqual(['Captured · Open', 'Waiting', 'Waiting']);
    expect(await page.$eval('#status', (e) => e.classList.contains('problem'))).toBe(true);
    await ext.set({ batchDelay: 0 });
  }, 120000);
});
