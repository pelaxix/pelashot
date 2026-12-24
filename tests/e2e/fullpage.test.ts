import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Ext, bandColor, same, startServer, type Shot } from './harness';

const MAGENTA = [255, 0, 255], CYAN = [0, 255, 255], YELLOW = [255, 255, 0], ORANGE = [255, 128, 0];
let ext: Ext;
let server: { url: string; close: () => void };

beforeAll(async () => { server = await startServer(); ext = new Ext(); await ext.launch(); }, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });

/** Every band must be where the page put it: right colour in the middle, exact edges. */
function expectBands(shot: Shot, opts: { count: number; top?: number; x?: number; scale?: number; skipBottom?: number }) {
  const s = opts.scale ?? 1, top = opts.top ?? 0, x = Math.round((opts.x ?? 300) * s);
  const limit = shot.height - (opts.skipBottom ?? 0) * s;
  const bad: string[] = [];
  for (let k = 0; k < opts.count; k++) {
    const mid = Math.round((top + k * 200 + 100) * s);
    if (mid < limit && !same(shot.px(x, mid), bandColor(k))) bad.push(`band ${k} middle is ${shot.px(x, mid)}`);
    const edge = Math.round((top + k * 200) * s);
    if (k > 0 && edge + 2 < limit) {
      if (!same(shot.px(x, edge - 2), bandColor(k - 1))) bad.push(`above edge of band ${k} is ${shot.px(x, edge - 2)}`);
      if (!same(shot.px(x, edge + 1), bandColor(k))) bad.push(`below edge of band ${k} is ${shot.px(x, edge + 1)}`);
    }
  }
  expect(bad.slice(0, 5)).toEqual([]);
}

function rowsOf(shot: Shot, x: number, color: number[]): number {
  let n = 0;
  for (let y = 0; y < shot.height; y++) if (same(shot.px(x, y), color)) n++;
  return n;
}

async function pageState(page: import('puppeteer-core').Page) {
  return page.evaluate(() => ({
    x: scrollX, y: scrollY,
    attrs: document.querySelectorAll('[data-pelashot-hide],[data-pelashot-sticky],[data-pelashot-ui]').length,
    style: !!document.getElementById('pelashot-capture-style'),
    html: document.documentElement.getAttribute('style'), body: document.body.getAttribute('style'),
  }));
}

describe('full page capture', () => {
  it('captures a 20,000 px page with a sticky header, cookie bar and chat bubble once each', async () => {
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=100&sticky&cookie&chat`);
    await page.evaluate(() => scrollTo(0, 700));
    const before = await pageState(page);
    const vw = await page.evaluate(() => innerWidth);
    const t0 = Date.now();
    const shot = await ext.capture(tabId, 'full');
    console.log(`20,060 px page: ${shot.width}x${shot.height} in ${Date.now() - t0} ms`);
    expect(shot.width).toBe(vw);
    expect(shot.height).toBe(60 + 100 * 200);
    expectBands(shot, { count: 100, top: 60, skipBottom: 50 });
    expect(same(shot.px(300, 30), MAGENTA)).toBe(true);
    expect(rowsOf(shot, 300, MAGENTA)).toBe(60);
    expect(rowsOf(shot, 300, CYAN)).toBe(50);
    expect(same(shot.px(300, shot.height - 25), CYAN)).toBe(true);
    expect(rowsOf(shot, shot.width - 50, YELLOW)).toBe(60);
    expect(await pageState(page)).toEqual(before);
  }, 120000);

  it('finishes a 10,000 px page in under 10 seconds', async () => {
    const { tabId } = await ext.open(`${server.url}/bands.html?n=50&sticky`);
    const t0 = Date.now();
    const shot = await ext.capture(tabId, 'full');
    const ms = Date.now() - t0;
    console.log(`10,060 px page in ${ms} ms`);
    expect(shot.height).toBe(10060);
    expect(ms).toBeLessThan(10000);
  }, 60000);

  it('hides a fixed top bar after the first screen', async () => {
    const { tabId } = await ext.open(`${server.url}/bands.html?n=30&topbar`);
    const shot = await ext.capture(tabId, 'full');
    expect(rowsOf(shot, 300, ORANGE)).toBe(40);
    expectBands(shot, { count: 30 });
  }, 60000);

  it('keeps pinned elements in every frame when the setting is off', async () => {
    await ext.set({ hideFixed: false });
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=30&topbar`);
    const vh = await page.evaluate(() => innerHeight);
    const shot = await ext.capture(tabId, 'full');
    await ext.set({ hideFixed: true });
    expect(rowsOf(shot, 300, ORANGE)).toBeGreaterThanOrEqual(40 * Math.floor(6000 / vh));
  }, 60000);

  it('loads lazy images before capturing them', async () => {
    const { tabId } = await ext.open(`${server.url}/lazy.html`);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.height).toBe(8000);
    const missing: number[] = [];
    for (let i = 0; i < 20; i++) if (!same(shot.px(150, i * 400 + 150), bandColor(i))) missing.push(i);
    expect(missing).toEqual([]);
  }, 60000);

  it('captures content that scrolls inside a div, with the page chrome around it', async () => {
    const { page, tabId } = await ext.open(`${server.url}/inner.html?n=30`);
    await page.evaluate(() => { document.getElementById('main')!.scrollTop = 900; });
    const vh = await page.evaluate(() => innerHeight);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.height).toBe(50 + 6000 + 30);
    expectBands(shot, { count: 30, top: 50, x: 500 });
    expect(same(shot.px(500, 25), MAGENTA)).toBe(true);
    expect(same(shot.px(500, shot.height - 15), CYAN)).toBe(true);
    expect(rowsOf(shot, 500, MAGENTA)).toBe(50);
    expect(rowsOf(shot, 500, CYAN)).toBe(30);
    expect(same(shot.px(100, 3000), [40, 40, 40])).toBe(true);
    expect(await page.evaluate(() => document.getElementById('main')!.scrollTop)).toBe(900);
    expect(vh).toBeGreaterThan(300);
  }, 60000);

  it('handles smooth scrolling, a 100vh hero, parallax and scroll animations', async () => {
    const { page, tabId } = await ext.open(`${server.url}/effects.html`);
    const vh = await page.evaluate(() => innerHeight);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.height).toBe(vh + 600 + 2000 + 300 + 200 + 2000);
    expect(same(shot.px(300, vh - 5), [10, 120, 60])).toBe(true);
    expectBands(shot, { count: 10, top: vh + 600 });
    // The reveal block must be fully faded in, not caught mid-transition.
    expect(same(shot.px(300, vh + 600 + 2000 + 150), [220, 30, 30])).toBe(true);
    expect(same(shot.px(300, vh + 600 + 2000 + 5), [220, 30, 30])).toBe(true);
  }, 60000);

  it('captures a page wider than the window', async () => {
    const { tabId } = await ext.open(`${server.url}/bands.html?n=12&w=3500`);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.width).toBe(3500);
    expect(shot.height).toBe(2400);
    expectBands(shot, { count: 12, x: 300 });
    expectBands(shot, { count: 12, x: 1900 });
    expectBands(shot, { count: 12, x: 3400 });
  }, 60000);

  it('splits a 60,000 px page into tiles without losing rows', async () => {
    const { tabId } = await ext.open(`${server.url}/bands.html?n=300`);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.height).toBe(60000);
    expect(shot.tiles.length).toBeGreaterThan(1);
    expectBands(shot, { count: 300 });
  }, 180000);

  it('keeps scrolling an endless feed until the height limit', async () => {
    await ext.set({ infiniteMaxHeight: 9000 });
    const { tabId } = await ext.open(`${server.url}/infinite.html`);
    const shot = await ext.capture(tabId, 'full', { infinite: true });
    expect(shot.height).toBe(9000);
    expectBands(shot, { count: 45 });
    expect(shot.record.notice).toMatch(/limit/);
  }, 120000);

  it('stops an endless feed capture when the feed runs out', async () => {
    await ext.set({ infiniteMaxHeight: 30000 });
    const { tabId } = await ext.open(`${server.url}/infinite.html?max=40`);
    const shot = await ext.capture(tabId, 'full', { infinite: true });
    expect(shot.height).toBe(8001);
    expectBands(shot, { count: 40 });
  }, 120000);

  it('captures just the visible area', async () => {
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=30`);
    await page.evaluate(() => scrollTo(0, 400));
    const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    const shot = await ext.capture(tabId, 'visible');
    expect([shot.width, shot.height]).toEqual([size.w, size.h]);
    expect(same(shot.px(300, 100), bandColor(2))).toBe(true);
    expect(await page.evaluate(() => scrollY)).toBe(400);
  }, 60000);

  it('falls back to the visible area on a browser page and says why', async () => {
    await ext.set({ iconAction: 'full', afterCapture: 'save' });
    const { page } = await ext.open('chrome://version/');
    const t0 = Date.now();
    await ext.clickIcon(page);
    const shot = await ext.latest(t0);
    await ext.set({ iconAction: 'popup', afterCapture: 'editor' });
    expect(shot.height).toBeGreaterThan(100);
    expect(shot.record.notice).toBe('The browser does not let extensions scroll its own pages or mark things on them, so PelaShot captured the visible area. To get more than what is on the screen, choose Follow my scrolling in the menu and scroll the page yourself.');
    // What was kept is what was taken: the visible area, whatever was asked for.
    expect(shot.record.mode).toBe('visible');
  }, 60000);

  it('restores the page when a capture is cancelled part-way', async () => {
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=100&sticky&cookie`);
    await page.evaluate(() => scrollTo(0, 1234));
    const before = await pageState(page);
    const pending = ext.capture(tabId, 'full').catch((e) => String(e));
    await new Promise((r) => setTimeout(r, 2500));
    await page.keyboard.press('Escape');
    expect(await pending).toMatch(/did not finish/);
    expect(await pageState(page)).toEqual(before);
    const left = await ext.frameCount();
    expect(left).toBe(0);
  }, 60000);

  it('puts the page back and says what went wrong when a capture fails', async () => {
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=40&sticky&cookie`);
    await page.evaluate(() => scrollTo(0, 800));
    const before = await pageState(page);
    // The third screenshot the browser is asked for fails, as it would if the window were closed or minimised.
    await ext.inWorker(() => {
      const real = chrome.tabs.captureVisibleTab.bind(chrome.tabs);
      let n = 0;
      (chrome.tabs as any).captureVisibleTab = (...a: unknown[]) => (++n === 3 ? Promise.reject(new Error('The window went away')) : (real as any)(...a));
      (globalThis as any).putBack = () => { (chrome.tabs as any).captureVisibleTab = real; };
    });
    expect(await ext.capture(tabId, 'full').catch((e) => String(e))).toMatch(/did not finish/);
    await ext.inWorker(() => (globalThis as any).putBack());
    expect(await ext.uiText(page)).toBe('PelaShot could not capture this page. The window went away');
    const state = await pageState(page);
    expect({ ...state, attrs: 0 }).toEqual({ ...before, attrs: 0 });
    expect(state.attrs).toBe(1); // only the message itself
    expect(await ext.frameCount()).toBe(0);
    expect(await ext.driver.evaluate(async () => [await chrome.action.getBadgeText({}), await chrome.action.getTitle({})])).toEqual(['!', 'PelaShot: capture failed. The window went away']);
    expect(ext.takeErrors().join()).toContain('Capture failed');
    ext.expectedListed.push(/Capture failed/);
    // The next capture works and clears the warning.
    const shot = await ext.capture(tabId, 'visible');
    expect(same(shot.px(300, 100), bandColor(4))).toBe(true);
    expect(await ext.driver.evaluate(() => chrome.action.getBadgeText({}))).toBe('');
  }, 60000);

  it('tidies up when the browser stops the background worker in the middle of a capture', async () => {
    await ext.set({ settleDelay: 700 });
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=60&sticky`);
    const before = await pageState(page);
    await ext.start(tabId, 'full');
    for (let i = 0; i < 100 && (await ext.frameCount()) < 2; i++) await new Promise((r) => setTimeout(r, 100));
    await ext.stopWorker();
    await ext.set({ settleDelay: 150 });
    // The capture died with the worker: the page is still prepared and frames are left behind.
    expect(await ext.frameCount()).toBeGreaterThan(0);
    expect((await pageState(page)).style).toBe(true);
    // Whatever wakes the worker next finds the note it left, puts the page back and drops the
    // leftovers, and does so before it starts anything new.
    const shot = await ext.capture(tabId, 'visible');
    expect(same(shot.px(300, 500), bandColor(2))).toBe(true);
    expect(rowsOf(shot, 300, MAGENTA)).toBe(60);
    expect(await pageState(page)).toEqual(before);
    expect(await ext.frameCount()).toBe(0);
    expect(await ext.driver.evaluate(async () => (await chrome.storage.session.get('active')).active)).toBeUndefined();
    expect((await ext.captures()).filter((c) => c.url.includes('n=60')).map((c) => c.mode)).toEqual(['visible']);
  }, 60000);
});
