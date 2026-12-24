// No light lines where the pieces of a picture meet: between frames in the saved picture, and
// between the tiles a tall picture is kept in when the editor draws them at an odd zoom.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'puppeteer-core';
import { Ext, startServer, type Shot } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
beforeAll(async () => { server = await startServer(); ext = new Ext(); await ext.launch(['--force-device-scale-factor=2']); }, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });

const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** Rows (or columns) of a picture of the dark page that are not the page's own colour. */
function light(shot: Shot): string[] {
  const off = (x: number, y: number) => Math.abs(shot.px(x, y)[0] - 16) > 1;
  const out: string[] = [];
  for (let y = 0; y < shot.height; y++) if (off(100, y)) out.push(`row ${y}`);
  for (let x = 0; x < shot.width; x++) if (off(x, 50)) out.push(`column ${x}`);
  return out;
}

describe('where frames meet', () => {
  // At these zooms the window is not a whole number of pixels high, so a frame can be a pixel short.
  for (const zoom of [1.1, 0.9, 1.25]) it(`leaves no light line at ${Math.round(zoom * 100)}% zoom, also with frames edge to edge`, async () => {
    const { tabId } = await ext.open(`${server.url}/dark.html`);
    await ext.driver.evaluate((tabId, zoom) => chrome.tabs.setZoom(tabId, zoom), tabId, zoom);
    await wait(400);
    try {
      for (const hideFixed of [true, false]) {
        await ext.set({ hideFixed });
        expect(light(await ext.capture(tabId, 'full')), `hideFixed ${hideFixed}`).toEqual([]);
      }
    } finally {
      await ext.set({ hideFixed: true });
      await ext.driver.evaluate((tabId) => chrome.tabs.setZoom(tabId, 1), tabId);
    }
  }, 60000);

  it('runs a colour gradient that stays with the window once down the whole page', async () => {
    const { page, tabId } = await ext.open(`${server.url}/dark.html?gradient`);
    const shot = await ext.capture(tabId, 'full');
    let jump = 0;
    for (let y = 1; y < shot.height; y++) jump = Math.max(jump, Math.abs(shot.px(100, y)[2] - shot.px(100, y - 1)[2]));
    expect(jump).toBeLessThanOrEqual(2);
    expect(shot.px(100, 100)[2]).toBeLessThan(5);
    expect(shot.px(100, shot.height - 5)[2]).toBeGreaterThan(245);
    // The page has its own way back afterwards.
    expect(await page.evaluate(() => [getComputedStyle(document.body).backgroundAttachment, document.body.getAttributeNames().join()])).toEqual(['fixed', 'class']);
  }, 60000);
});

describe('where tiles meet', () => {
  const ID = 'seam-test';
  /** Puts a dark picture of two tiles in history. */
  const store = () => ext.driver.evaluate(async (id) => {
    const db: IDBDatabase = await (window as any).fsdb();
    const dark = (h: number) => {
      const c = new OffscreenCanvas(2400, h);
      const x = c.getContext('2d')!;
      x.fillStyle = '#101820'; x.fillRect(0, 0, 2400, h);
      return c.convertToBlob();
    };
    const tiles = [{ y: 0, w: 2400, h: 3001 }, { y: 3001, w: 2400, h: 3000 }];
    const blobs = [await dark(3001), await dark(3000)];
    await new Promise<void>((res, rej) => {
      const tx = db.transaction(['tiles', 'captures'], 'readwrite');
      blobs.forEach((blob, index) => tx.objectStore('tiles').put({ captureId: id, index, blob }));
      tx.objectStore('captures').put({ id, url: '', title: 'Seam', domain: '', mode: 'full', createdAt: Date.now(), width: 2400, height: 6001, scale: 2, tiles, bytes: 1, thumb: blobs[0] });
      tx.oncomplete = () => res(); tx.onerror = () => rej(tx.error);
    });
    db.close();
  }, ID);

  /**
   * Some computers' graphics soften the edge of a picture that ends inside a pixel, and the ones
   * tests run on do not. This makes every canvas do so, by cutting pictures out with a clip.
   */
  const soften = (page: Page) => page.evaluate(() => {
    for (const proto of [CanvasRenderingContext2D.prototype, OffscreenCanvasRenderingContext2D.prototype] as any[]) {
      const real = proto.drawImage;
      proto.drawImage = function (...a: any[]) {
        if (a.length !== 9) { real.apply(this, a); return; }
        this.save(); this.beginPath(); this.rect(a[5], a[6], a[7], a[8]); this.clip();
        real.apply(this, a);
        this.restore();
      };
    }
  });

  it('shows no line at any zoom, and saves none when the size is changed', async () => {
    await store();
    const { page } = await ext.open(`chrome-extension://${ext.id}/editor.html?id=${ID}`);
    await page.waitForFunction('window.pelashotEditor');
    await soften(page);
    const seen = await page.evaluate(async () => {
      const E = (window as any).pelashotEditor;
      const stage = document.getElementById('stage')!, view = document.getElementById('view') as HTMLCanvasElement;
      const out: string[] = [];
      const frames = async () => { for (let i = 0; i < 3; i++) await new Promise((r) => requestAnimationFrame(r)); };
      for (const factor of [1.02, 1.0713, 0.77, 1.31]) {
        const b = stage.getBoundingClientRect();
        stage.dispatchEvent(new WheelEvent('wheel', { ctrlKey: true, bubbles: true, cancelable: true, deltaY: -Math.log(factor / 2 / E.zoom) / 0.0015, clientX: b.left + 300, clientY: b.top + 300 }));
        for (const off of [300, 301, 302.5]) {
          stage.scrollTop = 3001 * E.zoom + 36 - off;
          await new Promise((r) => setTimeout(r, 150)); await frames();
          const c = new OffscreenCanvas(1, view.height).getContext('2d', { willReadFrequently: true })!;
          c.drawImage(view, -600, 0);
          const d = c.getImageData(0, 0, 1, view.height).data;
          for (let y = 200; y < view.height - 200; y++) if (Math.abs(d[y * 4] - 16) > 1) out.push(`zoom ${factor} row ${y}: ${d[y * 4]}`);
        }
      }
      E.edits.outScale = 0.77;
      const [b64] = await E.exportBase64('jpeg');
      const bmp = await createImageBitmap(await (await fetch(`data:image/jpeg;base64,${b64}`)).blob());
      const c = new OffscreenCanvas(1, bmp.height).getContext('2d')!;
      c.drawImage(bmp, -100, 0);
      const d = c.getImageData(0, 0, 1, bmp.height).data;
      for (let y = 0; y < bmp.height - 2; y++) if (Math.abs(d[y * 4] - 16) > 4) out.push(`saved row ${y}: ${d[y * 4]}`);
      return out;
    });
    expect(seen).toEqual([]);
  }, 60000);

  it('says so when a part of the picture cannot be loaded, instead of only showing white', async () => {
    await store();
    await ext.driver.evaluate(async (id) => {
      const db: IDBDatabase = await (window as any).fsdb();
      await new Promise<void>((res) => { const tx = db.transaction('tiles', 'readwrite'); tx.objectStore('tiles').delete([id, 0]); tx.oncomplete = () => res(); });
      db.close();
    }, ID);
    const { page } = await ext.open(`chrome-extension://${ext.id}/editor.html?id=${ID}`);
    await page.waitForFunction(() => document.getElementById('notice')!.textContent!.startsWith('Part of this picture could not be loaded'));
    expect(await page.$eval('#notice', (e) => (e as HTMLElement).hidden)).toBe(false);
  }, 60000);
});
