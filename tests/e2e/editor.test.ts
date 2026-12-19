import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PNG } from 'pngjs';
import type { Page } from 'puppeteer-core';
import { Ext, bandColor, same, startServer } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
let page: Page;
let id = '';
let size = { w: 0, h: 0 };

const ed = <T>(fn: string): Promise<T> => page.evaluate(`(() => { const E = window.pelashotEditor; return ${fn}; })()`) as Promise<T>;
const count = () => ed<number>('E.edits.items.length');
async function at(x: number, y: number) { return ed<{ x: number; y: number }>(`E.toScreen(${x}, ${y})`); }
async function dragImage(x0: number, y0: number, x1: number, y1: number) {
  const a = await at(x0, y0), b = await at(x1, y1);
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 4 });
  await page.mouse.move(b.x, b.y, { steps: 4 });
  await page.mouse.up();
}
async function exported(format = 'png'): Promise<PNG[]> {
  const parts = await ed<string[]>(`E.exportBase64('${format}')`);
  return parts.map((b) => PNG.sync.read(Buffer.from(b, 'base64')));
}
const px = (img: PNG, x: number, y: number) => { const o = (y * img.width + x) * 4; return [img.data[o], img.data[o + 1], img.data[o + 2]]; };

async function openEditor() {
  await page.goto(`chrome-extension://${ext.id}/editor.html?id=${id}`);
  await page.waitForFunction('window.pelashotEditor');
  await new Promise((r) => setTimeout(r, 300));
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

describe('editor', () => {
  it('shows the capture with its URL and size', async () => {
    expect(await page.$eval('#url', (e) => e.textContent)).toContain('/bands.html');
    expect(await page.$eval('#dims', (e) => e.textContent)).toContain(`${size.w} × ${size.h}`);
    const img = (await exported())[0];
    expect([img.width, img.height]).toEqual([size.w, size.h]);
    expect(same(px(img, 300, 100), bandColor(0))).toBe(true);
  });

  it('draws with every drag tool, and each can be undone and redone', async () => {
    const tools: [string, string][] = [['a', 'arrow'], ['l', 'line'], ['r', 'rect'], ['e', 'ellipse'], ['p', 'pen'], ['h', 'highlighter'], ['b', 'blur'], ['x', 'pixelate'], ['k', 'blackout']];
    let y = 20;
    for (const [key, type] of tools) {
      const before = await count();
      await page.keyboard.press(key as any);
      await dragImage(100, y, 260, y + 50);
      expect(await count(), type).toBe(before + 1);
      expect(await ed<string>('E.edits.items.at(-1).type')).toBe(type);
      await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
      expect(await count(), `${type} undo`).toBe(before);
      await page.keyboard.down('Control'); await page.keyboard.down('Shift'); await page.keyboard.press('z'); await page.keyboard.up('Shift'); await page.keyboard.up('Control');
      expect(await count(), `${type} redo`).toBe(before + 1);
      y += 62;
    }
    expect(await ed<number>('E.undoCount()')).toBe(tools.length);
  });

  it('places steps, stamps and text', async () => {
    const before = await count();
    await page.keyboard.press('n');
    for (const x of [700, 760]) { const p = await at(x, 100); await page.mouse.click(p.x, p.y); }
    expect(await ed<number[]>('E.edits.items.filter(i => i.type === "step").map(i => i.n)')).toEqual([1, 2]);
    await page.keyboard.press('s');
    await page.keyboard.press('Escape');
    const s = await at(700, 300); await page.mouse.click(s.x, s.y);
    await page.keyboard.press('t');
    const t = await at(700, 420); await page.mouse.click(t.x, t.y);
    await page.waitForSelector('#textedit');
    await page.keyboard.type('Hello there');
    await page.keyboard.down('Control'); await page.keyboard.press('Enter'); await page.keyboard.up('Control');
    expect(await count()).toBe(before + 4);
    expect(await ed<string>('E.edits.items.at(-1).text')).toBe('Hello there');
    // Empty text is thrown away.
    const t2 = await at(700, 520); await page.mouse.click(t2.x, t2.y);
    await page.waitForSelector('#textedit');
    await page.keyboard.press('Escape');
    expect(await count()).toBe(before + 4);
  });

  it('exports exactly what is on screen', async () => {
    const img = (await exported())[0];
    expect([img.width, img.height]).toEqual([size.w, size.h]);
    const item = (type: string) => ed<any>(`E.edits.items.find(i => i.type === '${type}')`);
    const black = await item('blackout');
    expect(px(img, Math.round(black.x + black.w / 2), Math.round(black.y + black.h / 2))).toEqual([0, 0, 0]);
    const rect = await item('rect');
    expect(same(px(img, Math.round(rect.x + rect.w / 2), Math.round(rect.y)), [225, 29, 72], 6)).toBe(true);
    expect(same(px(img, Math.round(rect.x + rect.w / 2), Math.round(rect.y + rect.h / 2)), bandColor(0))).toBe(true);
    const step = await item('step');
    expect(same(px(img, Math.round(step.x - 10), Math.round(step.y - 10)), [225, 29, 72], 6)).toBe(true);
    const text = await item('text');
    expect(same(px(img, Math.round(text.x + 3), Math.round(text.y + text.h / 2)), [225, 29, 72], 6)).toBe(true);
    // The pixelated block is one flat colour where the page had text or an edge.
    const pix = await item('pixelate');
    const a = px(img, Math.round(pix.x + 2), Math.round(pix.y + 2)), b = px(img, Math.round(pix.x + 6), Math.round(pix.y + 6));
    expect(a).toEqual(b);
    // Untouched areas are unchanged.
    expect(same(px(img, 300, 2300), bandColor(11))).toBe(true);
    const jpg = await ed<string[]>(`E.exportBase64('jpeg')`);
    expect(Buffer.from(jpg[0], 'base64').subarray(0, 3).toString('hex')).toBe('ffd8ff');
  });

  it('selects, moves, restyles and deletes an annotation', async () => {
    await page.keyboard.press('v');
    const black = await ed<any>(`E.edits.items.find(i => i.type === 'blackout')`);
    const n = await count();
    await dragImage(black.x + 10, black.y + 10, black.x + 410, black.y + 10);
    const moved = await ed<any>(`E.edits.items.find(i => i.type === 'blackout')`);
    expect(Math.round(moved.x - black.x)).toBe(400);
    expect(await ed<string>('E.selected.type')).toBe('blackout');
    await page.keyboard.press('Delete');
    expect(await count()).toBe(n - 1);
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
    expect(await count()).toBe(n);
  });

  it('crops without touching the original, and can undo the crop', async () => {
    await page.keyboard.press('c');
    await dragImage(200, 200, 600, 500);
    await page.keyboard.press('Enter');
    const img = (await exported())[0];
    expect([img.width, img.height]).toEqual([400, 300]);
    expect(same(px(img, 100, 50), bandColor(1))).toBe(true);
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
    expect((await exported())[0].height).toBe(size.h);
    const stored = await ext.read(id);
    expect(stored.height).toBe(size.h);
    expect(same(stored.px(150, 40), bandColor(0))).toBe(true);
  });

  it('resizes the export', async () => {
    await page.click('button[title="Change the exported size"]');
    await page.$eval('.pop input', (el, w) => { (el as HTMLInputElement).value = String(w); el.dispatchEvent(new Event('input')); }, size.w / 2);
    await page.click('.pop button.primary');
    const img = (await exported())[0];
    expect([img.width, img.height]).toEqual([size.w / 2, size.h / 2]);
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.up('Control');
  });

  it('keeps edits when the editor is reopened', async () => {
    const n = await count();
    await new Promise((r) => setTimeout(r, 700));
    await openEditor();
    expect(await count()).toBe(n);
    expect(n).toBeGreaterThan(10);
  });

  it('keeps the last change even when the page is left straight after it', async () => {
    const n = await count();
    await page.keyboard.press('r');
    await dragImage(700, 500, 820, 560);
    expect(await count()).toBe(n + 1);
    // Through a link at the top of the page, without waiting.
    await page.click('#top a[href="history.html"]');
    await page.waitForSelector('#grid');
    await openEditor();
    expect(await count()).toBe(n + 1);
    // And when the tab is closed straight after a change.
    const other = await ext.browser.newPage();
    await other.goto(`chrome-extension://${ext.id}/editor.html?id=${id}`);
    await other.waitForFunction('window.pelashotEditor');
    await new Promise((r) => setTimeout(r, 300));
    await other.keyboard.press('k');
    const [a, b] = await other.evaluate(() => { const E = (window as any).pelashotEditor; return [E.toScreen(700, 600), E.toScreen(800, 650)]; });
    await other.mouse.move(a.x, a.y); await other.mouse.down(); await other.mouse.move(b.x, b.y, { steps: 4 }); await other.mouse.up();
    await other.close({ runBeforeUnload: true });
    await new Promise((r) => setTimeout(r, 500));
    await openEditor();
    expect(await count()).toBe(n + 2);
  });

  it('copies a PNG to the clipboard', async () => {
    await ext.browser.defaultBrowserContext().overridePermissions(`chrome-extension://${ext.id}`, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
    await page.bringToFront();
    await page.click('button[title="Copy to clipboard (Ctrl+C)"]');
    await page.waitForFunction(() => document.querySelector('.toast')?.textContent?.includes('Copied'), { timeout: 10000 });
    const dims = await page.evaluate(async () => {
      const items = await navigator.clipboard.read();
      const blob = await items[0].getType('image/png');
      const bmp = await createImageBitmap(blob);
      return [bmp.width, bmp.height];
    });
    expect(dims).toEqual([size.w, size.h]);
  });

  it('zooms and still maps the pointer to the right place', async () => {
    await page.click('#zoomIn');
    await page.keyboard.press('k');
    const n = await count();
    await dragImage(300, 300, 400, 380);
    expect(await count()).toBe(n + 1);
    await page.screenshot({ path: '.tmp/editor.png' });
    const it2 = await ed<any>('E.edits.items.at(-1)');
    expect([Math.round(it2.x), Math.round(it2.y), Math.round(it2.w), Math.round(it2.h)]).toEqual([300, 300, 100, 80]);
  });

  it('switches between fit and true size with a click on the picture, and moves the view with a drag', async () => {
    const cursor = () => page.$eval('#view', (c) => (c as HTMLElement).style.cursor);
    const scrollTop = () => page.$eval('#stage', (s) => s.scrollTop);
    await page.keyboard.press('v');
    await page.keyboard.press('Escape');
    await page.keyboard.press('0');
    expect(await ed<boolean>('E.fit')).toBe(true);
    const fit = await ed<number>('E.zoom');
    expect(fit).toBeLessThan(1);
    // A spot with no annotation on it.
    const spot = await at(1000, 250);
    await page.mouse.move(spot.x, spot.y);
    expect(await cursor()).toBe('zoom-in');
    await page.mouse.click(spot.x, spot.y);
    expect(await ed<number>('E.zoom')).toBe(1);
    const after = await at(1000, 250);
    expect(Math.abs(after.x - spot.x)).toBeLessThan(2);
    expect(Math.abs(after.y - spot.y)).toBeLessThan(2);
    await page.mouse.move(spot.x + 1, spot.y);
    expect(await cursor()).toBe('zoom-out');
    // A drag moves the view and does not zoom.
    const top = await scrollTop();
    await page.mouse.down();
    await page.mouse.move(spot.x + 1, spot.y - 120, { steps: 5 });
    await page.mouse.up();
    expect(Math.abs((await scrollTop()) - (top + 120))).toBeLessThan(2);
    expect(await ed<number>('E.zoom')).toBe(1);
    await page.mouse.click(spot.x + 1, spot.y - 120);
    expect(await ed<number>('E.zoom')).toBeCloseTo(fit, 6);
    expect(await ed<boolean>('E.fit')).toBe(true);
    // A click on an annotation selects it, and the next click on the picture only lets go of it.
    const black = await ed<any>(`E.edits.items.find(i => i.type === 'blackout')`);
    const on = await at(black.x + black.w / 2, black.y + black.h / 2);
    await page.mouse.click(on.x, on.y);
    expect(await ed<string>('E.selected.type')).toBe('blackout');
    const free = await at(1000, 250);
    await page.mouse.click(free.x, free.y);
    expect(await ed<any>('E.selected')).toBe(null);
    expect(await ed<boolean>('E.fit')).toBe(true);
  });

  it('keeps fitting the picture when the window changes size, without raising errors', async () => {
    const cdp = await page.createCDPSession();
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    const resize = async (width: number, height: number) => {
      await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width, height } });
      await new Promise((r) => setTimeout(r, 400));
    };
    const wide = await ed<number>('E.zoom');
    await resize(900, 600);
    const narrow = await ed<number>('E.zoom');
    expect(narrow).toBeLessThan(wide);
    expect(await ed<boolean>('E.fit')).toBe(true);
    // The fitted picture leaves the same margin on both sides.
    const stage = await page.$eval('#stage', (s) => s.clientWidth);
    expect(Math.round(size.w * narrow)).toBe(stage - 72);
    await resize(1280, 900);
    expect(await ed<number>('E.zoom')).toBeCloseTo(wide, 6);
    await cdp.detach();
    expect(ext.takeErrors()).toEqual([]);
  });

  it('opens cleanly: no errors while the capture is still loading', async () => {
    // Several fresh loads, since the fault this guards against depended on timing.
    for (let i = 0; i < 4; i++) {
      await page.goto(`chrome-extension://${ext.id}/editor.html?id=${id}`);
      await page.waitForFunction('window.pelashotEditor');
      await new Promise((r) => setTimeout(r, 150));
    }
    expect(ext.takeErrors()).toEqual([]);
  });

  it('says so when the capture is gone, and stays quiet when used', async () => {
    await page.goto(`chrome-extension://${ext.id}/editor.html?id=no-such-capture`);
    await page.waitForSelector('#missing');
    expect(await page.$eval('#missing', (e) => e.textContent)).toContain('no longer in history');
    expect(await page.$eval('#side', (e) => (e as HTMLElement).hidden)).toBe(true);
    // Everything a person might do on this page must be harmless.
    const cdp = await page.createCDPSession();
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: 1000, height: 700 } });
    await new Promise((r) => setTimeout(r, 300));
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: 1280, height: 900 } });
    await cdp.detach();
    for (const key of ['a', 'c', 'Enter', 'Escape', 'Delete', '0', '+', '-']) await page.keyboard.press(key as any);
    await page.keyboard.down('Control'); await page.keyboard.press('z'); await page.keyboard.press('s'); await page.keyboard.press('c'); await page.keyboard.up('Control');
    await page.mouse.move(400, 300); await page.mouse.down(); await page.mouse.move(500, 380); await page.mouse.up();
    await page.mouse.wheel({ deltaY: 200 });
    await new Promise((r) => setTimeout(r, 300));
    expect(ext.takeErrors()).toEqual([]);
    expect(await page.$eval('#missing a', (a) => (a as HTMLAnchorElement).href)).toContain('/history.html');
  });
});
