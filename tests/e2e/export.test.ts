import { readFileSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PDFDict, PDFDocument, PDFName, PDFNumber, PDFRawStream } from 'pdf-lib';
import type { Page } from 'puppeteer-core';
import { Ext, bandColor, same, startServer } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
let page: Page;
let id = '';
let size = { w: 0, h: 0 };
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function openEditor(captureId = id) {
  await page.goto(`chrome-extension://${ext.id}/editor.html?id=${captureId}`);
  await page.waitForFunction('window.pelashotEditor');
  await page.waitForSelector('#savePdf');
  // Headless Chrome renames downloads on disk, so record the names the extension asks for.
  await page.evaluate(() => {
    const real = chrome.downloads.download.bind(chrome.downloads);
    (window as any).asked = [];
    (chrome.downloads as any).download = (o: chrome.downloads.DownloadOptions) => { (window as any).asked.push(o.filename); return real(o); };
  });
  await wait(300);
}
const asked = () => page.evaluate(() => (window as any).asked as string[]);
const downloads = () => ext.downloadList();
/** Clicks something that saves a file and returns the new download once it is complete. */
const saved = (click: () => Promise<unknown>, timeout = 60000) => ext.saved(click, timeout);

/** Reads back the pixels of every image in a PDF, undoing Flate and the PNG "Up" predictor. */
async function pdfInfo(file: string) {
  const doc = await PDFDocument.load(readFileSync(file));
  return doc.getPages().map((p) => {
    const res = p.node.Resources()!;
    const xobjects = res.lookup(PDFName.of('XObject'), PDFDict);
    const images = xobjects.entries().map(([, ref]) => {
      const stream = doc.context.lookup(ref) as PDFRawStream;
      const w = (stream.dict.get(PDFName.of('Width')) as PDFNumber).asNumber();
      const h = (stream.dict.get(PDFName.of('Height')) as PDFNumber).asNumber();
      const raw = inflateSync(Buffer.from(stream.contents));
      const row = w * 3 + 1;
      const px = (x: number, y: number) => {
        // "Up" filter: each byte is the difference from the byte above, so sum down the column.
        const out = [0, 0, 0];
        for (let r = 0; r <= y; r++) for (let c = 0; c < 3; c++) out[c] = (out[c] + raw[r * row + 1 + x * 3 + c]) & 255;
        return out;
      };
      return { w, h, bytes: raw.length, expected: row * h, px };
    });
    return { width: p.getWidth(), height: p.getHeight(), images };
  });
}

beforeAll(async () => {
  server = await startServer(); ext = new Ext(); await ext.launch();
  const opened = await ext.open(`${server.url}/bands.html?n=12`);
  page = opened.page;
  const shot = await ext.capture(opened.tabId, 'full');
  id = shot.record.id;
  size = { w: shot.width, h: shot.height };
  await openEditor();
}, 90000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });

describe('export and saving', () => {
  it('names files from the template and saves to the Downloads subfolder', async () => {
    await ext.set({ filenameTemplate: '{title}_{mode}_{domain}', subfolder: 'Shots/Team' });
    const [d] = await saved(() => page.click('button[title="Save the image (Ctrl+S)"]'));
    await ext.set({ filenameTemplate: '{domain}_{date}_{time}', subfolder: 'PelaShot' });
    expect((await asked()).at(-1)).toBe('Shots/Team/Bands test page_full_127.0.0.1.png');
    expect(d.mime).toBe('image/png');
    expect(readFileSync(d.file).subarray(1, 4).toString()).toBe('PNG');
  });

  it('saves JPEG and WebP with the chosen quality', async () => {
    await page.select('#actions select[title="File format"]', 'jpeg');
    const [jpg] = await saved(() => page.click('button[title="Save the image (Ctrl+S)"]'));
    expect((await asked()).at(-1)).toMatch(/^PelaShot\/127\.0\.0\.1_\d{4}-\d\d-\d\d_\d\d-\d\d-\d\d\.jpg$/);
    expect(readFileSync(jpg.file).subarray(0, 3).toString('hex')).toBe('ffd8ff');
    await page.select('#actions select[title="File format"]', 'webp');
    const [webp] = await saved(() => page.click('button[title="Save the image (Ctrl+S)"]'));
    await page.select('#actions select[title="File format"]', 'png');
    expect((await asked()).at(-1)).toMatch(/\.webp$/);
    expect(readFileSync(webp.file).subarray(8, 12).toString()).toBe('WEBP');
    await page.select('#actions select[title="File format"]', 'png');
  });

  it('saves a one-page PDF that holds the exact pixels', async () => {
    await page.select('#actions select[title="PDF page size"]', 'long');
    const [d] = await saved(() => page.click('#savePdf'));
    expect((await asked()).at(-1)).toMatch(/\.pdf$/);
    const pages = await pdfInfo(d.file);
    expect(pages.length).toBe(1);
    expect(pages[0].width).toBeCloseTo(size.w * 0.75, 1);
    expect(pages[0].height).toBeCloseTo(size.h * 0.75, 1);
    const img = pages[0].images[0];
    expect([img.w, img.h]).toEqual([size.w, size.h]);
    expect(img.bytes).toBe(img.expected);
    expect(same(img.px(300, 100), bandColor(0))).toBe(true);
    expect(same(img.px(300, 2300), bandColor(11))).toBe(true);
  });

  it('splits a PDF across A4 pages with margins, header and footer', async () => {
    await page.select('#actions select[title="PDF page size"]', 'a4');
    await page.$eval('#pdfHeader', (el) => { (el as HTMLInputElement).checked = true; el.dispatchEvent(new Event('change')); });
    const [d] = await saved(() => page.click('#savePdf'));
    const pages = await pdfInfo(d.file);
    // A4 at 10 mm side margins: 538.6 pt wide content; header and footer push top and bottom to 28.3 pt.
    const ptPerPx = (595.28 - 2 * 28.3465) / size.w;
    const slice = Math.floor((841.89 - 2 * 28.3465) / ptPerPx);
    expect(pages.length).toBe(Math.ceil(size.h / slice));
    for (const p of pages) { expect(p.width).toBeCloseTo(595.28, 1); expect(p.height).toBeCloseTo(841.89, 1); }
    expect(pages[0].images[0].h).toBe(slice);
    expect(pages.reduce((n, p) => n + p.images[0].h, 0)).toBe(size.h);
    expect(same(pages[1].images[0].px(300, 5), bandColor(Math.floor((slice + 5) / 200)))).toBe(true);
    const text = readFileSync(d.file).length;
    expect(text).toBeGreaterThan(1000);
    await page.$eval('#pdfHeader', (el) => { (el as HTMLInputElement).checked = false; el.dispatchEvent(new Event('change')); });
    await page.select('#actions select[title="PDF page size"]', 'long');
  });

  it('prints one page-shaped slice per sheet', async () => {
    await page.evaluate(() => { window.print = () => { (window as any).printed = document.querySelectorAll('#printArea img').length; window.dispatchEvent(new Event('afterprint')); }; });
    await page.click('#print');
    await page.waitForFunction('window.printed > 0', { timeout: 20000 });
    expect(await page.evaluate('window.printed')).toBe(Math.ceil(size.h / Math.round(size.w * 1.28)));
    expect(await page.evaluate(() => document.querySelectorAll('#printArea').length)).toBe(0);
  });

  it('offers the image for dragging into other apps', async () => {
    await page.hover('#dragchip');
    await page.waitForFunction(() => document.querySelector('#dragchip span')?.textContent?.startsWith('Ready'), { timeout: 20000 });
    // A real press and move, because only then does the browser itself put the picture into the drag.
    // What the browser puts in reaches other apps. A File added by a script would not, although
    // it looks the same from inside the page, so where the picture comes from is checked as well.
    await page.evaluate(() => {
      window.addEventListener('dragstart', (e) => {
        const dt = e.dataTransfer!, f = dt.files[0];
        (window as any).dragged = { from: (e.target as HTMLElement).id, types: [...dt.types].sort(), url: dt.getData('DownloadURL'), files: dt.files.length, type: f?.type, bytes: f?.arrayBuffer().then((b) => b.byteLength) };
      }, { once: true });
      const real = DataTransferItemList.prototype.add;
      (DataTransferItemList.prototype as any).add = function (...a: any[]) { (window as any).added = true; return (real as any).apply(this, a); };
    });
    const cdp = await page.createCDPSession();
    await cdp.send('Input.setInterceptDrags', { enabled: true });
    const at = await page.$eval('#dragchip', (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width * 0.7, y: r.y + r.height / 2 }; });
    await page.mouse.move(at.x, at.y);
    await page.mouse.down();
    await page.mouse.move(at.x - 40, at.y - 40, { steps: 5 });
    await page.waitForFunction('window.dragged');
    const data = await page.evaluate(async () => { const d = (window as any).dragged; return { ...d, bytes: await d.bytes, added: !!(window as any).added }; });
    await page.mouse.up();
    await page.evaluate(() => document.getElementById('dragpicture')!.dispatchEvent(new DragEvent('dragend', { bubbles: true })));
    await cdp.send('Input.setInterceptDrags', { enabled: false });
    await cdp.detach();
    expect(data).toMatchObject({ from: 'dragpicture', files: 1, type: 'image/png', added: false });
    // The picture and its name for a folder, and no address of this page.
    expect(data.types).toEqual(['Files', 'downloadurl']);
    expect(data.url).toMatch(/^image\/png:127\.0\.0\.1_[\d-]+_[\d-]+\.png:blob:chrome-extension:\/\//);
    const saved = Buffer.from((await page.evaluate(() => (window as any).pelashotEditor.exportBase64('png')))[0], 'base64');
    expect(data.bytes).toBe(saved.length);
  });

  it('saves into a chosen folder without overwriting, from the editor and from instant save', async () => {
    // The folder picker is a native dialog, so the test stands in a private folder handle for it.
    await page.evaluate(async () => {
      const root = await navigator.storage.getDirectory();
      const dir = await root.getDirectoryHandle('picked', { create: true });
      const db: IDBDatabase = await new Promise((res) => { const r = indexedDB.open('fullshot'); r.onsuccess = () => res(r.result); });
      await new Promise((res) => { const tx = db.transaction('kv', 'readwrite'); tx.objectStore('kv').put(dir, 'saveFolder'); tx.oncomplete = res; });
      db.close();
    });
    await ext.set({ useFolder: true, filenameTemplate: 'shot_{mode}' });
    const list = () => page.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked');
      const out: string[] = [];
      for await (const [name, handle] of (dir as any).entries()) out.push(`${name}:${(await handle.getFile()).size > 500}`);
      return out.sort();
    });
    await page.waitForFunction(() => document.getElementById('saveWhere')?.textContent?.includes('"picked"'));
    const before = (await downloads()).length;
    for (let i = 0; i < 2; i++) {
      await page.click('button[title="Save the image (Ctrl+S)"]');
      await page.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('Saved to the folder'), { timeout: 20000 });
      await page.evaluate(() => document.querySelector('.toast')?.remove());
    }
    expect(await list()).toEqual(['shot_full (1).png:true', 'shot_full.png:true']);
    await page.click('#savePdf');
    await page.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('Saved to the folder'), { timeout: 20000 });
    expect(await list()).toContain('shot_full.pdf:true');

    // Instant save (no editor) also lands in the folder.
    await ext.set({ afterCapture: 'save', format: 'jpeg' });
    const opened = await ext.open(`${server.url}/bands.html?n=3`);
    await ext.capture(opened.tabId, 'visible', { quiet: false });
    // Nothing opens in this mode, so the page itself says where the file went.
    expect(await ext.uiText(opened.page)).toBe('Saved to the folder "picked".');
    await wait(1000);
    expect(await ext.driver.evaluate(async () => {
      const dir = await (await navigator.storage.getDirectory()).getDirectoryHandle('picked');
      const out: string[] = [];
      for await (const name of (dir as any).keys()) out.push(name);
      return out.sort();
    })).toContain('shot_visible.jpg');
    expect((await downloads()).length).toBe(before);
    await ext.set({ useFolder: false, afterCapture: 'editor', format: 'png', filenameTemplate: '{domain}_{date}_{time}' });
  });

  it('starts its helper document once, however many saves ask for it at the same moment', async () => {
    await ext.driver.evaluate(() => chrome.offscreen.closeDocument());
    const before = (await downloads()).length;
    await ext.inWorker(async (captureId: string) => {
      const p = (globalThis as any).pelashot;
      const [rec, s] = [await p.getCapture(captureId), await p.getSettings()];
      await Promise.all([p.saveCapture(rec, s), p.saveCapture(rec, s), p.saveCapture(rec, s)]);
    }, id);
    for (let i = 0; i < 50 && (await downloads()).filter((d) => d.state === 'complete').length < before + 3; i++) await wait(200);
    const all = await downloads();
    expect(all.length).toBe(before + 3);
    expect(all.slice(0, 3).map((d) => d.state)).toEqual(['complete', 'complete', 'complete']);
    expect(await ext.driver.evaluate(async () => (await chrome.runtime.getContexts({ contextTypes: ['OFFSCREEN_DOCUMENT' as chrome.runtime.ContextType] })).length)).toBe(1);
  });

  it('exports a 60,000 px capture as a multi-page PDF and as joined image files', async () => {
    const opened = await ext.open(`${server.url}/bands.html?n=300`);
    const shot = await ext.capture(opened.tabId, 'full');
    expect(shot.tiles.length).toBeGreaterThan(1);
    await openEditor(shot.record.id);
    expect(await page.$eval('#dims', (e) => e.textContent)).toContain('60000');
    const [d] = await saved(() => page.click('#savePdf'), 120000);
    const pages = await pdfInfo(d.file);
    expect(pages.length).toBe(4);
    expect(pages.every((p) => p.height <= 14400.01)).toBe(true);
    expect(pages.reduce((n, p) => n + p.images[0].h, 0)).toBe(60000);
    for (let i = 0; i < 4; i++) for (const y of [100, Math.floor(pages[i].images[0].h / 2), pages[i].images[0].h - 100]) {
      expect(same(pages[i].images[0].px(300, y), bandColor(Math.floor((19200 * i + y) / 200))), `page ${i} row ${y}`).toBe(true);
    }
    // Stored as several small tiles, exported as the fewest files the browser's canvas limit allows.
    const files = await saved(() => page.click('button[title="Save the image (Ctrl+S)"]'), 120000);
    expect(files.length).toBe(2);
    expect((await asked()).slice(-2).map((n) => n.replace(/^.*(_part\d\.png)$/, '$1'))).toEqual(['_part1.png', '_part2.png']);
    expect(await page.$eval('.toast', (e) => e.textContent)).toBe('Saved to Downloads/PelaShot in 2 parts, because the picture is too tall for one file.');
    // Both parts together hold every row, in order.
    const { PNG } = await import('pngjs');
    const parts = files.map((f) => PNG.sync.read(readFileSync(f.file))).sort((a, b) => b.height - a.height);
    expect(parts.reduce((n, p) => n + p.height, 0)).toBe(60000);
    const at = (img: InstanceType<typeof PNG>, y: number) => { const o = (y * img.width + 300) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2]]; };
    const bad: number[] = [];
    for (let k = 0; k < 300; k++) {
      const y = k * 200 + 100;
      const px = y < parts[0].height ? at(parts[0], y) : at(parts[1], y - parts[0].height);
      if (!same(px, bandColor(k))) bad.push(k);
    }
    expect(bad).toEqual([]);

    // A WebP file can be 16,383 px tall at most, and the browser quietly drops the rows beyond
    // that. So this format gets more parts, and they too hold every row.
    const webp = await page.evaluate(async () => {
      const parts: string[] = await (window as any).pelashotEditor.exportBase64('webp');
      const heights: number[] = [], middles: number[][] = [];
      let top = 0;
      for (const b64 of parts) {
        const riff = atob(b64.slice(0, 16)).startsWith('RIFF');
        const bmp = await createImageBitmap(await (await fetch(`data:image/webp;base64,${b64}`)).blob());
        const strip = new OffscreenCanvas(1, bmp.height);
        const ctx = strip.getContext('2d')!;
        ctx.drawImage(bmp, 300, 0, 1, bmp.height, 0, 0, 1, bmp.height);
        const data = ctx.getImageData(0, 0, 1, bmp.height).data;
        // The colour in the middle of every band whose middle is in this part.
        for (let y = Math.ceil((top - 100) / 200) * 200 + 100; y < top + bmp.height; y += 200) middles.push([data[(y - top) * 4], data[(y - top) * 4 + 1], data[(y - top) * 4 + 2]]);
        heights.push(riff ? bmp.height : -1);
        top += bmp.height;
        bmp.close();
      }
      return { heights, middles };
    });
    expect(webp.heights).toEqual([16383, 16383, 16383, 10851]);
    expect(webp.middles.length).toBe(300);
    expect(webp.middles.map((c, k) => (same(c, bandColor(k), 16) ? -1 : k)).filter((k) => k >= 0)).toEqual([]);
  }, 300000);
});
