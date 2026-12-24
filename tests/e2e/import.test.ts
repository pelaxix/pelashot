// Opening a picture that is not a capture: from a file, the clipboard or a drop.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import type { Page } from 'puppeteer-core';
import { Ext, bandColor, same, startServer } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
let page: Page;
const dir = mkdtempSync(path.join(tmpdir(), 'pelashot-open-'));
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
type Rgba = [number, number, number, number];

function png(w: number, h: number, at: (x: number, y: number) => Rgba, deflateLevel = 6): Buffer {
  const p = new PNG({ width: w, height: h });
  for (let y = 0, o = 0; y < h; y++) for (let x = 0; x < w; x++, o += 4) { const c = at(x, y); p.data[o] = c[0]; p.data[o + 1] = c[1]; p.data[o + 2] = c[2]; p.data[o + 3] = c[3]; }
  return PNG.sync.write(p, { deflateLevel });
}
function file(name: string, bytes: Buffer | string): string {
  const full = path.join(dir, name);
  writeFileSync(full, bytes);
  return full;
}
const QUADS: Record<string, [number, number, number]> = { tl: [255, 0, 0], tr: [0, 0, 255], bl: [0, 255, 0], br: [255, 255, 0] };
const quad = (x: number, y: number): Rgba => [...QUADS[`${y < 200 ? 't' : 'b'}${x < 320 ? 'l' : 'r'}`], 255];

const ed = <T>(fn: string): Promise<T> => page.evaluate(`(() => { const E = window.pelashotEditor; return ${fn}; })()`) as Promise<T>;
const editorPages = async () => (await ext.browser.pages()).filter((p) => p.url().includes('/editor.html'));
const message = () => page.$eval('#importMsg', (e) => e.textContent);

async function openScreen(): Promise<void> {
  await page.goto(`chrome-extension://${ext.id}/editor.html`);
  await page.waitForSelector('#importPick');
}
/** Waits until the page shows a capture in the editor, and returns that capture's id. */
async function opened(p: Page = page): Promise<string> {
  await p.waitForFunction('location.search.includes("id=") && window.pelashotEditor', { timeout: 30000 });
  await wait(300);
  return new URL(p.url()).searchParams.get('id')!;
}
/** Drops files on the page the way the desktop does, through the browser itself. */
async function drop(p: Page, files: string[], x = 500, y = 300): Promise<void> {
  await p.bringToFront();
  const cdp = await p.createCDPSession();
  const data = { items: [], files, dragOperationsMask: 1 };
  try {
    await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x, y, data });
    await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x, y, data });
    await cdp.send('Input.dispatchDragEvent', { type: 'drop', x, y, data });
  } finally { await cdp.detach().catch(() => {}); }
}
/** Puts a picture on the clipboard: a plain colour, w by h. */
async function copyPicture(p: Page, w: number, h: number, colour: string): Promise<void> {
  await p.bringToFront();
  await p.evaluate(async (w, h, colour) => {
    const c = new OffscreenCanvas(w, h);
    const x = c.getContext('2d')!;
    x.fillStyle = colour; x.fillRect(0, 0, w, h);
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': await c.convertToBlob({ type: 'image/png' }) })]);
  }, w, h, colour);
}
async function paste(p: Page): Promise<void> {
  await p.bringToFront();
  await p.keyboard.down('Control'); await p.keyboard.press('v'); await p.keyboard.up('Control');
}
/** Does something that opens a picture in a new editor tab, and returns that tab. */
async function newEditorTab(action: () => Promise<void>): Promise<Page> {
  const known = new Set(ext.browser.targets());
  await action();
  const target = await ext.browser.waitForTarget((t) => !known.has(t) && t.url().includes('/editor.html?id='), { timeout: 30000 });
  return (await target.page())!;
}
/** The stored image of a capture as the bytes of its first tile, and its history thumbnail's top-left pixel. */
async function stored(id: string): Promise<{ tile: Buffer; thumb: number[] }> {
  const out = await ext.driver.evaluate(async (id) => {
    const db: IDBDatabase = await (window as any).fsdb();
    const get = (store: string, key: IDBValidKey) => new Promise<any>((res, rej) => { const r = db.transaction(store).objectStore(store).get(key); r.onsuccess = () => res(r.result); r.onerror = () => rej(r.error); });
    const rec = await get('captures', id);
    const tile = await get('tiles', [id, 0]);
    db.close();
    const b64 = await new Promise<string>((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(tile.blob); });
    const bmp = await createImageBitmap(rec.thumb);
    const c = new OffscreenCanvas(bmp.width, bmp.height);
    const x = c.getContext('2d')!;
    x.drawImage(bmp, 0, 0);
    return { b64, thumb: [...x.getImageData(4, 4, 1, 1).data] };
  }, id);
  return { tile: Buffer.from(out.b64, 'base64'), thumb: out.thumb };
}
async function exported(format = 'png'): Promise<Buffer[]> {
  return (await ed<string[]>(`E.exportBase64('${format}')`)).map((b) => Buffer.from(b, 'base64'));
}
const px = (img: PNG, x: number, y: number) => { const o = (y * img.width + x) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2], img.data[o + 3]]; };

beforeAll(async () => {
  server = await startServer(); ext = new Ext(); await ext.launch();
  await ext.browser.defaultBrowserContext().overridePermissions(`chrome-extension://${ext.id}`, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  page = (await ext.open(`${server.url}/bands.html?n=4`)).page;
}, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; const requests = ext?.requests ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); expect(requests).toEqual([]); });

describe('opening an image', () => {
  it('shows the open screen when the editor is opened without a capture', async () => {
    await openScreen();
    expect(await page.title()).toBe('Open an image · PelaShot');
    expect(await page.$eval('#what', (e) => e.textContent)).toBe('Open an image');
    expect(await page.$eval('#import h2', (e) => e.textContent)).toBe('Open an image');
    expect(await page.$eval('#import', (e) => e.textContent)).toContain('paste a picture with Ctrl+V');
    // The drawing tools and the save panel belong to a capture, so none are on show.
    expect(await page.$$eval('#tools, #styles, #side', (els) => els.map((e) => (e as HTMLElement).hidden))).toEqual([true, true, true]);
    expect(await page.evaluate(() => (window as any).pelashotEditor)).toBeUndefined();
  });

  it('opens a picture chosen with the button, pixel for pixel', async () => {
    const chart = file('Quarterly chart.png', png(640, 400, quad));
    const t0 = Date.now();
    const [chooser] = await Promise.all([page.waitForFileChooser(), page.click('#importPick')]);
    expect(chooser.isMultiple()).toBe(true);
    await chooser.accept([chart]);
    const id = await opened();
    const shot = await ext.read(id);
    expect(shot.record).toMatchObject({ mode: 'image', title: 'Quarterly chart', url: '', domain: '', scale: 1, width: 640, height: 400 });
    expect(shot.record.createdAt).toBeGreaterThanOrEqual(t0);
    expect(shot.record.notice).toBeUndefined();
    expect(shot.record.text).toBeUndefined();
    expect(shot.tiles.length).toBe(1);
    expect([shot.px(10, 10), shot.px(630, 10), shot.px(10, 390), shot.px(630, 390), shot.px(319, 199), shot.px(320, 200)]).toEqual([QUADS.tl, QUADS.tr, QUADS.bl, QUADS.br, QUADS.tl, QUADS.br]);
    // The editor says what it is showing in words that fit a picture, not a page.
    expect(await page.title()).toBe('Quarterly chart · PelaShot');
    expect(await page.$eval('#what', (e) => e.textContent)).toBe('Quarterly chart');
    expect(await page.$$eval('#urlLabel, #url, #whenLabel, #dims', (els) => els.map((e) => e.textContent))).toEqual(['Picture', 'Quarterly chart', 'Opened', '640 × 400 px']);
    expect(await page.$eval('#pdfText', (e) => (e as HTMLInputElement).disabled)).toBe(true);
    expect(await page.$eval('#pdfTextNote', (e) => e.textContent)).toContain('An opened picture has no page text');
    const out = PNG.sync.read((await exported())[0]);
    expect([out.width, out.height]).toEqual([640, 400]);
    expect([px(out, 10, 10), px(out, 630, 390)]).toEqual([[...QUADS.tl, 255], [...QUADS.br, 255]]);
  });

  it('lets the opened picture be drawn on and saved under its own name', async () => {
    await ext.set({ filenameTemplate: '{domain}_{mode}', subfolder: '' });
    await page.evaluate(() => {
      const real = chrome.downloads.download.bind(chrome.downloads);
      (window as any).asked = [];
      (chrome.downloads as any).download = (o: chrome.downloads.DownloadOptions) => { (window as any).asked.push(o.filename); return real(o); };
    });
    await page.keyboard.press('k');
    const a = await ed<{ x: number; y: number }>('E.toScreen(40, 40)'), b = await ed<{ x: number; y: number }>('E.toScreen(200, 160)');
    await page.mouse.move(a.x, a.y); await page.mouse.down(); await page.mouse.move(b.x, b.y, { steps: 5 }); await page.mouse.up();
    expect(await ed<string[]>('E.edits.items.map((i) => i.type)')).toEqual(['blackout']);
    const [d] = await ext.saved(() => page.click('button[title="Save the image (Ctrl+S)"]'));
    expect(await page.evaluate(() => (window as any).asked)).toEqual(['Quarterly chart_image.png']);
    expect(d.mime).toBe('image/png');
    const out = PNG.sync.read((await exported())[0]);
    expect([px(out, 100, 100), px(out, 300, 100)]).toEqual([[0, 0, 0, 255], [...QUADS.tl, 255]]);
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
    expect(await ed<number>('E.edits.items.length')).toBe(0);
    await ext.set({ filenameTemplate: '{domain}_{date}_{time}', subfolder: 'PelaShot' });
  });

  it('opens a picture pasted from the clipboard', async () => {
    await openScreen();
    // With only words on the clipboard there is nothing to open, and the page says so.
    await page.evaluate(() => navigator.clipboard.writeText('just some words'));
    await paste(page);
    await page.waitForFunction(() => document.getElementById('importMsg')!.textContent !== '');
    expect(await message()).toBe('There is no picture on the clipboard. Copy one, then press Ctrl+V here.');
    await copyPicture(page, 120, 80, '#ff00ff');
    await paste(page);
    const shot = await ext.read(await opened());
    expect(shot.record).toMatchObject({ mode: 'image', title: 'Pasted image', width: 120, height: 80 });
    expect(shot.px(60, 40)).toEqual([255, 0, 255]);
    expect(await page.$eval('#what', (e) => e.textContent)).toBe('Pasted image');
  });

  it('opens a file dropped on the page', async () => {
    await openScreen();
    const cdp = await page.createCDPSession();
    const data = { items: [], files: [file('dropped.png', png(300, 200, () => [10, 120, 200, 255]))], dragOperationsMask: 1 };
    await cdp.send('Input.dispatchDragEvent', { type: 'dragEnter', x: 500, y: 300, data });
    await cdp.send('Input.dispatchDragEvent', { type: 'dragOver', x: 500, y: 300, data });
    expect(await page.$eval('#import', (e) => e.classList.contains('over'))).toBe(true);
    await cdp.send('Input.dispatchDragEvent', { type: 'drop', x: 500, y: 300, data });
    await cdp.detach();
    const shot = await ext.read(await opened());
    expect(shot.record).toMatchObject({ mode: 'image', title: 'dropped', width: 300, height: 200 });
    expect(shot.px(150, 100)).toEqual([10, 120, 200]);
  });

  it('deals with a picture dragged from a web page, which may come as no more than its address', async () => {
    const dragged = async (p: Page, url: string, html: string) => {
      const cdp = await p.createCDPSession();
      const data = { items: [{ mimeType: 'text/uri-list', data: url }, { mimeType: 'text/html', data: html }], dragOperationsMask: 1 };
      for (const type of ['dragEnter', 'dragOver', 'drop'] as const) await cdp.send('Input.dispatchDragEvent', { type, x: 500, y: 300, data });
      await cdp.detach();
    };
    await openScreen();
    const tabs = (await ext.browser.pages()).length, before = (await ext.captures()).length;
    const online = `${server.url}/img?c=3`;
    await dragged(page, online, `<img src="${online}">`);
    await page.waitForFunction(() => document.getElementById('importMsg')!.textContent !== '');
    expect(await message()).toBe('The browser passed on only the address of that picture, and PelaShot does not go online to get it. Right-click the picture on its page, choose Copy image, then press Ctrl+V here.');
    await dragged(page, 'https://a.example/page', '<a href="https://a.example/page">words</a>');
    await page.waitForFunction(() => document.getElementById('importMsg')!.textContent!.startsWith('That is not a picture'));
    await wait(700);
    // The browser has not opened any of it in a tab of its own, and nothing was kept.
    expect((await ext.browser.pages()).length).toBe(tabs);
    expect((await ext.captures()).length).toBe(before);
    // A small picture whose address holds all of it opens like a file.
    const whole = `data:image/png;base64,${png(60, 40, () => [10, 120, 200, 255]).toString('base64')}`;
    await dragged(page, whole, `<img src="${whole}">`);
    const shot = await ext.read(await opened());
    expect(shot.record).toMatchObject({ mode: 'image', title: 'Image', width: 60, height: 40 });
    expect(shot.px(30, 20)).toEqual([10, 120, 200]);
  });

  it('turns a phone photo the right way up and keeps nothing of the file but its pixels', async () => {
    // A JPEG stored on its side, with a note in the file (as phones write) saying how to turn it.
    const b64 = await ext.driver.evaluate(async () => {
      const c = new OffscreenCanvas(300, 200);
      const x = c.getContext('2d')!;
      x.fillStyle = '#ff0000'; x.fillRect(0, 0, 150, 200);
      x.fillStyle = '#0000ff'; x.fillRect(150, 0, 150, 200);
      const blob = await c.convertToBlob({ type: 'image/jpeg', quality: 0.95 });
      return new Promise<string>((res) => { const fr = new FileReader(); fr.onload = () => res(String(fr.result).split(',')[1]); fr.readAsDataURL(blob); });
    });
    const jpeg = Buffer.from(b64, 'base64');
    const exif = Buffer.from([0xff, 0xe1, 0x00, 0x22, 0x45, 0x78, 0x69, 0x66, 0x00, 0x00, 0x4d, 0x4d, 0x00, 0x2a, 0x00, 0x00, 0x00, 0x08, 0x00, 0x01, 0x01, 0x12, 0x00, 0x03, 0x00, 0x00, 0x00, 0x01, 0x00, 0x06, 0x00, 0x00, 0x00, 0x00, 0x00, 0x00]);
    const photo = Buffer.concat([jpeg.subarray(0, 2), exif, jpeg.subarray(2)]);
    expect(photo.includes('Exif')).toBe(true);
    await openScreen();
    await drop(page, [file('IMG_2041.JPG', photo)]);
    const id = await opened();
    const shot = await ext.read(id);
    expect(shot.record).toMatchObject({ title: 'IMG_2041', width: 200, height: 300 });
    expect(shot.record.notice).toBeUndefined();
    // Turned as the note asked: what was stored on the left is at the top.
    expect(same(shot.px(100, 60), [255, 0, 0], 12)).toBe(true);
    expect(same(shot.px(100, 240), [0, 0, 255], 12)).toBe(true);
    // What is kept, and what is saved from it, carries none of the file's own details.
    expect((await stored(id)).tile.includes('Exif')).toBe(false);
    for (const format of ['png', 'jpeg']) expect((await exported(format))[0].includes('Exif'), format).toBe(false);
  });

  it('shows see-through areas as white, and says so', async () => {
    // Left third fully clear, middle third half clear red, right third solid blue.
    const logo = file('logo.png', png(300, 100, (x) => (x < 100 ? [0, 0, 0, 0] : x < 200 ? [255, 0, 0, 128] : [0, 0, 255, 255])));
    await openScreen();
    await drop(page, [logo]);
    const id = await opened();
    const shot = await ext.read(id);
    expect(shot.record.notice).toBe('This picture had see-through areas. They are shown and saved as white.');
    expect(await page.$eval('#notice', (e) => [(e as HTMLElement).hidden, e.textContent])).toEqual([false, shot.record.notice]);
    expect(shot.px(50, 50)).toEqual([255, 255, 255]);
    expect(same(shot.px(150, 50), [255, 127, 127], 2)).toBe(true);
    expect(shot.px(250, 50)).toEqual([0, 0, 255]);
    const out = PNG.sync.read((await exported())[0]);
    expect(px(out, 50, 50)).toEqual([255, 255, 255, 255]);
    // The small picture for history is white there too, not black.
    expect(same((await stored(id)).thumb.slice(0, 3), [255, 255, 255], 6)).toBe(true);
  });

  it('says so when a file is not a picture, and keeps nothing of it', async () => {
    await openScreen();
    const before = (await ext.captures()).length;
    await drop(page, [file('notes.txt', 'These are words, not a picture.')]);
    await page.waitForFunction(() => document.getElementById('importMsg')!.textContent !== '');
    expect(await message()).toBe('That is not a picture PelaShot can open. It opens PNG, JPEG, WebP, GIF, BMP and AVIF files.');
    // A file that only claims to be a picture is tried, and refused.
    await drop(page, [file('broken.png', 'These are words in a file named like a picture.')]);
    await page.waitForFunction(() => document.getElementById('importMsg')!.textContent!.startsWith('PelaShot could not read'));
    expect(await message()).toBe('PelaShot could not read this file as a picture. It opens PNG, JPEG, WebP, GIF, BMP and AVIF files.');
    expect(await page.$eval('#importPick', (e) => (e as HTMLButtonElement).disabled)).toBe(false);
    expect(page.url()).toBe(`chrome-extension://${ext.id}/editor.html`);
    expect((await ext.captures()).length).toBe(before);
    expect(await ext.driver.evaluate(async () => (await (window as any).fsAll('tiles')).length)).toBe(before);
  });

  it('opens several pictures at once and lists them in history', async () => {
    await openScreen();
    const t0 = Date.now();
    await drop(page, [file('one.png', png(64, 48, () => [200, 30, 30, 255])), file('notes2.txt', 'words'), file('two.png', png(80, 60, () => [30, 200, 30, 255]))]);
    await page.waitForFunction(() => location.pathname === '/history.html', { timeout: 30000 });
    await page.waitForSelector('.item');
    expect((await ext.captures(t0)).map((c) => [c.title, c.mode, c.width, c.height]).sort()).toEqual([['one', 'image', 64, 48], ['two', 'image', 80, 60]]);
    const cards = await page.$$eval('.item', (els) => els.slice(0, 2).map((e) => e.textContent ?? ''));
    expect(cards.map((c) => /^(one|two)/.exec(c)?.[1]).sort()).toEqual(['one', 'two']);
    for (const c of cards) expect(c).toContain('Opened image');
    // History has its own way in to the open screen.
    await page.click('#openImage');
    await page.waitForSelector('#importPick');
  });

  it('opens a picture pasted or dropped on the History page', async () => {
    await page.goto(`chrome-extension://${ext.id}/history.html`);
    await page.waitForSelector('.item');
    await copyPicture(page, 70, 50, '#102030');
    await paste(page);
    const shot = await ext.read(await opened());
    expect(shot.record).toMatchObject({ mode: 'image', title: 'Pasted image', width: 70, height: 50 });
    expect(shot.px(35, 25)).toEqual([16, 32, 48]);
    // It opened in the same tab, so Back returns to the list.
    await page.goBack();
    await page.waitForSelector('.item');
    const count = () => page.$$eval('.item', (els) => els.length);
    const before = await count();
    await drop(page, [file('first.png', png(40, 30, () => [9, 9, 9, 255])), file('second.png', png(30, 40, () => [90, 90, 90, 255]))]);
    await page.waitForFunction((n) => document.querySelectorAll('.item').length === n, { timeout: 30000 }, before + 2);
    expect(new URL(page.url()).pathname).toBe('/history.html');
    expect(await page.$eval('.toast', (e) => e.textContent)).toBe('Opened 2 pictures');
    expect(await page.$$eval('.item .title', (els) => els.slice(0, 2).map((e) => e.textContent).sort())).toEqual(['first', 'second']);
    // Words pasted into the search box are a search, nothing more.
    await page.evaluate(() => navigator.clipboard.writeText('second'));
    await page.click('#q');
    await paste(page);
    await page.waitForFunction(() => document.querySelectorAll('.item').length === 1);
    expect(await page.$eval('#q', (e) => (e as HTMLInputElement).value)).toBe('second');
  }, 60000);

  it('opens a pasted picture in a tab of its own while a capture is being edited', async () => {
    const tab = await ext.open(`${server.url}/bands.html?n=4`);
    const capture = await ext.capture(tab.tabId, 'visible');
    await page.goto(`chrome-extension://${ext.id}/editor.html?id=${capture.record.id}`);
    await opened();
    // A mark on the capture, to see that it is still there afterwards.
    await page.keyboard.press('n');
    const p = await ed<{ x: number; y: number }>('E.toScreen(200, 200)');
    await page.mouse.click(p.x, p.y);
    expect(await ed<number>('E.edits.items.length')).toBe(1);
    const before = (await editorPages()).length;
    await copyPicture(page, 90, 70, '#00ffff');
    const fresh = await newEditorTab(() => paste(page));
    const shot = await ext.read(await opened(fresh));
    expect(shot.record).toMatchObject({ mode: 'image', title: 'Pasted image', width: 90, height: 70 });
    expect(shot.px(45, 35)).toEqual([0, 255, 255]);
    expect((await editorPages()).length).toBe(before + 1);
    // The capture that was being edited has not moved or changed.
    expect(page.url()).toContain(capture.record.id);
    expect(await ed<number>('E.edits.items.length')).toBe(1);
    // Pasting into a text note is still just typing.
    await page.bringToFront();
    await page.evaluate(() => navigator.clipboard.writeText('pasted words'));
    await page.keyboard.press('t');
    const q = await ed<{ x: number; y: number }>('E.toScreen(400, 300)');
    await page.mouse.click(q.x, q.y);
    await page.waitForFunction(() => document.activeElement?.id === 'textedit');
    await paste(page);
    await page.waitForFunction(() => (document.getElementById('textedit') as HTMLTextAreaElement | null)?.value === 'pasted words');
    await page.keyboard.press('Escape');
    expect(await ed<string[]>('E.edits.items.filter((i) => i.type === "text").map((i) => i.text)')).toEqual(['pasted words']);
    expect((await editorPages()).length).toBe(before + 1);
    await fresh.close();
  }, 60000);

  it('does not take the picture being dragged out of the editor for a file to open', async () => {
    await page.bringToFront();
    const before = (await ext.captures()).length;
    await page.hover('#dragchip');
    await page.waitForFunction(() => document.querySelector('#dragchip span')!.textContent!.startsWith('Ready'), { timeout: 20000 });
    const taken = await page.evaluate(() => {
      const chip = document.getElementById('dragchip')!;
      const data = new DataTransfer();
      // In a real drag the browser puts the picture in.
      data.items.add(new File(['x'], 'out.png', { type: 'image/png' }));
      chip.dispatchEvent(new DragEvent('dragstart', { dataTransfer: data, bubbles: true, cancelable: true }));
      const over = new DragEvent('dragover', { dataTransfer: data, bubbles: true, cancelable: true });
      document.body.dispatchEvent(over);
      const drop = new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });
      document.body.dispatchEvent(drop);
      chip.dispatchEvent(new DragEvent('dragend', { dataTransfer: data, bubbles: true }));
      return { files: data.files.length, handled: drop.defaultPrevented };
    });
    // The drop did carry a picture file and the page did deal with it (so the browser will not open it), yet nothing was opened.
    expect(taken).toEqual({ files: 1, handled: true });
    await wait(1000);
    expect((await ext.captures()).length).toBe(before);
    // Once that drag is over, a file dropped from outside opens as usual.
    const tabs = (await editorPages()).length;
    const fresh = await newEditorTab(() => drop(page, [file('after.png', png(50, 40, () => [1, 2, 3, 255]))]));
    expect((await ext.read(await opened(fresh))).record).toMatchObject({ title: 'after', width: 50, height: 40 });
    expect((await editorPages()).length).toBe(tabs + 1);
    await fresh.close();
  }, 60000);

  it('keeps a very tall picture in tiles, like a very tall capture', async () => {
    // 2500 x 10000 is 25 megapixels, one more than a single tile holds.
    const tall = file('tall.png', png(2500, 10000, (_x, y) => [...bandColor(Math.floor(y / 500)), 255], 1));
    await openScreen();
    await drop(page, [tall]);
    const id = await opened();
    const shot = await ext.read(id);
    expect(shot.record).toMatchObject({ width: 2500, height: 10000 });
    expect(shot.record.tiles.map((t: { y: number; h: number }) => [t.y, t.h])).toEqual([[0, 9600], [9600, 400]]);
    for (const y of [10, 4990, 5010, 9590, 9610, 9990]) expect(shot.px(1250, y), `row ${y}`).toEqual(bandColor(Math.floor(y / 500)));
    expect(await page.$eval('#dims', (e) => e.textContent)).toBe('2500 × 10000 px · 2 tiles');
  }, 120000);
});
