// Sharper full page captures: the tab is zoomed in while its page is captured, and put back afterwards.
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Ext, MARKS, bandColor, misplaced, ruler, same, startServer, textOf, type Shot } from './harness';

const GREEN = [0, 160, 80], MAGENTA = [255, 0, 255];
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let ext: Ext;
let server: { url: string; close: () => void };

/** A tab's zoom, whose zoom that is, and whether PelaShot has a note that the tab is zoomed in. */
const zoomOf = (tabId: number) => ext.driver.evaluate(async (tabId) => {
  const s = await chrome.tabs.getZoomSettings(tabId);
  return { zoom: Math.round((await chrome.tabs.getZoom(tabId)) * 1000) / 1000, mode: s.mode, scope: s.scope, note: !!(await chrome.storage.local.get('zoomed')).zoomed };
}, tabId);
const AS_EVER = { zoom: 1, mode: 'automatic', scope: 'per-origin', note: false };
const ZOOMED_IN = { zoom: 2, mode: 'automatic', scope: 'per-tab', note: true };
const view = (page: Page) => page.evaluate(() => ({ w: innerWidth, h: innerHeight, dpr: devicePixelRatio, x: scrollX, y: scrollY }));
/** Every width the window was given since this was first asked: none means the page was never zoomed. */
const widths = (page: Page) => page.evaluate(() => {
  const w = window as unknown as { widths?: number[] };
  if (!w.widths) { const seen: number[] = w.widths = []; addEventListener('resize', () => seen.push(innerWidth)); }
  return w.widths;
});
/** The widths of all words together, in pixels of the picture. */
const across = (words: { 2: number }[]) => words.reduce((n, w) => n + w[2], 0);
const frames = async (n: number) => { for (let i = 0; i < 150 && (await ext.frameCount()) < n; i++) await wait(100); };

/** Every band of bands.html is where the page put it, and its pinned header shows once. */
function expectBands(shot: Shot, count: number) {
  const s = shot.record.scale as number;
  const x = Math.round(300 * s);
  const bad: string[] = [];
  for (let k = 0; k < count; k++) {
    const edge = (60 + k * 200) * s;
    if (!same(shot.px(x, Math.round(edge + 100 * s)), bandColor(k))) bad.push(`middle ${k}`);
    // A step that is not a whole number may leave an edge a pixel or two off, and no more.
    if (k > 0 && !same(shot.px(x, Math.round(edge) - 3), bandColor(k - 1))) bad.push(`above ${k}`);
    if (!same(shot.px(x, Math.round(edge) + 3), bandColor(k))) bad.push(`below ${k}`);
  }
  expect(bad).toEqual([]);
  let magenta = 0;
  for (let y = 0; y < shot.height; y++) if (same(shot.px(x, y), MAGENTA)) magenta++;
  expect(Math.abs(magenta - 60 * s)).toBeLessThanOrEqual(2);
  expect(Math.abs(shot.height - (60 + count * 200) * s)).toBeLessThanOrEqual(2);
}

describe('sharper full page captures in a wide window', () => {
  beforeAll(async () => { server = await startServer(); ext = new Ext(); await ext.launch(['--window-size=2100,900']); await ext.set({ sharper: true }); }, 60000);
  afterAll(async () => { const errors = ext?.takeErrors() ?? []; const requests = ext?.requests ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); expect(requests).toEqual([]); });

  it('captures a page with twice the detail in its usual layout, and puts the tab back as it was', async () => {
    const { page, tabId } = await ext.open(`${server.url}/sharper.html`);
    await page.evaluate(() => scrollTo(0, 300));
    const before = await view(page);
    expect(before).toMatchObject({ w: 2100, dpr: 1, y: 300 });
    await ext.set({ sharper: false });
    const plain = await ext.capture(tabId, 'full');
    expect(await widths(page)).toEqual([]);
    await ext.set({ sharper: true });
    const shot = await ext.capture(tabId, 'full');
    expect([plain.record.scale, shot.record.scale]).toEqual([1, 2]);
    // The picture is as wide as the window, as ever. It is the page that was laid out half as
    // wide for a while, so its text ran to about twice the lines, each of them twice as tall.
    expect(shot.width).toBe(plain.width);
    expect(await widths(page)).toEqual([1050, 2100]);
    expect(shot.height).toBeGreaterThan(plain.height * 3);
    // Half as wide was still wide enough for the page's usual layout.
    expect(same(shot.px(200, 40), GREEN)).toBe(true);
    // The same words in the same order, with twice the pixels to a letter.
    const a = (await ext.text(plain.record.id))!, b = (await ext.text(shot.record.id))!;
    expect(textOf(b.words)).toBe(textOf(a.words));
    expect(textOf(b.words)).toContain('Paragraph 16. ');
    expect(across(b.words) / across(a.words)).toBeCloseTo(2, 1);
    expect(shot.record.text).toMatchObject({ words: a.words.length });
    expect(shot.record.notice).toBeUndefined();
    // The tab is as it was: its zoom, whose zoom that is, and where the page stood.
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
    expect(await view(page)).toEqual(before);
  }, 90000);

  it('puts the page back where it stood, also when it was shorter while it was zoomed in', async () => {
    // Three windows tall, by the height of the window: zoomed in, the page cannot be scrolled as far down.
    const { page, tabId } = await ext.open(`${server.url}/sharper.html?n=2&vh=3`);
    await page.evaluate(() => scrollTo(0, 1500));
    const before = await view(page);
    expect(before.y).toBe(1500);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.record.scale).toBe(2);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(1500 + before.h);
    expect(await view(page)).toEqual(before);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
  }, 60000);

  it('zooms in before the countdown of a delayed capture, so what is opened meanwhile is still open in the picture', async () => {
    const { page, tabId } = await ext.open(`${server.url}/sharper.html`);
    const pending = ext.capture(tabId, 'full', { delay: 3 });
    // The countdown is showing: the page has its new width already, and nothing changes it from here on.
    for (let i = 0; i < 100 && !/^Capturing in \d/.test(await ext.uiText(page)); i++) await wait(50);
    expect(await ext.uiText(page)).toMatch(/^Capturing in [123]… \| Esc to cancel$/);
    expect(await widths(page)).toEqual([1050]);
    await page.evaluate(() => (window as unknown as { openMenu(): void }).openMenu());
    const shot = await pending;
    expect(shot.record.scale).toBe(2);
    const ORANGE = [250, 120, 0];
    expect([same(shot.px(800, 200), ORANGE), same(shot.px(590, 200), ORANGE), same(shot.px(800, 290), ORANGE)]).toEqual([true, false, false]);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
  }, 60000);

  it('keeps the page words on their pixels, on a page that is wider than the window while it is zoomed in', async () => {
    const { page, tabId } = await ext.open(`${server.url}/text.html`);
    const count = await page.evaluate(() => document.querySelectorAll('#ruler span').length);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.record.scale).toBe(2);
    // 1,140 px of page in a window that was 1,050 px wide for the while.
    expect(shot.width).toBeGreaterThan(2100);
    const layer = (await ext.text(shot.record.id))!;
    expect(misplaced(shot, layer.words, { ...ruler(1, count), ...MARKS }, 3)).toEqual([]);
    expect(layer.words.filter((w) => /SECRET|UNREAD/.test(w[4]))).toEqual([]);
    expect(textOf(layer.words)).toContain('Water is H2O, bold, a link. Code: foo(bar) ends.');
    expect(layer.links.map((l) => l[4]).sort()).toEqual(['https://example.com/card', 'https://example.com/dot', 'https://example.com/in-frame', 'https://example.com/picture', 'https://example.com/svg-link']);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
  }, 120000);

  it('shows a pinned header once and every part of the page in its place', async () => {
    const { tabId } = await ext.open(`${server.url}/bands.html?n=30&sticky`);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.record.scale).toBe(2);
    expect(shot.width).toBe(2100);
    expectBands(shot, 30);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
  }, 90000);

  it('zooms only the tab it captures, and leaves the zoom the browser keeps for the site alone', async () => {
    const { tabId } = await ext.open(`${server.url}/bands.html?n=30&sticky`);
    // A second tab on the same site: it would follow if the zoom kept for the site were changed.
    const other = await ext.driver.evaluate(async (tabId, url) => (await chrome.tabs.create({ url, active: false, windowId: (await chrome.tabs.get(tabId)).windowId })).id!, tabId, `${server.url}/bands.html?n=6`);
    // Every change of zoom the browser reports, in any tab.
    await ext.driver.evaluate(() => {
      const changes: unknown[] = (window as unknown as { zoomChanges: unknown[] }).zoomChanges = [];
      chrome.tabs.onZoomChange.addListener((c) => changes.push([c.tabId, Math.round(c.oldZoomFactor * 100) / 100, Math.round(c.newZoomFactor * 100) / 100, c.zoomSettings.scope]));
    });
    const seen: number[][] = [];
    let done = false;
    const pending = ext.capture(tabId, 'full').finally(() => { done = true; });
    while (!done) { seen.push(await ext.driver.evaluate(async (a, b) => [await chrome.tabs.getZoom(a), await chrome.tabs.getZoom(b)], tabId, other)); await wait(150); }
    expect((await pending).record.scale).toBe(2);
    expect(Math.max(...seen.map((z) => z[0]))).toBeCloseTo(2, 5);
    expect([...new Set(seen.map((z) => z[1]))]).toEqual([1]);
    // The tab went to 200% and back as a tab with a zoom of its own. Nothing else changed its
    // zoom, not for a moment, and the tab was at 100% again before it was handed back to the site's zoom.
    const changes = await ext.driver.evaluate(() => (window as unknown as { zoomChanges: [number, number, number, string][] }).zoomChanges);
    expect(changes.filter((c) => c[1] !== c[2])).toEqual([[tabId, 1, 2, 'per-tab'], [tabId, 2, 1, 'per-tab']]);
    expect(changes.filter((c) => c[3] === 'per-origin' && (c[1] !== 1 || c[2] !== 1))).toEqual([]);
    // Afterwards too: a page of the site that is opened now is shown at 100%.
    await ext.driver.evaluate((id) => chrome.tabs.remove(id), other);
    const fresh = await ext.driver.evaluate(async (tabId, url) => (await chrome.tabs.create({ url, active: false, windowId: (await chrome.tabs.get(tabId)).windowId })).id!, tabId, `${server.url}/bands.html?n=7`);
    await wait(500);
    expect(await zoomOf(fresh)).toEqual(AS_EVER);
    await ext.driver.evaluate((id) => chrome.tabs.remove(id), fresh);
  }, 90000);

  it('is for Full page only: other ways to capture leave the zoom alone', async () => {
    const { page, tabId } = await ext.open(`${server.url}/sharper.html`);
    expect(await widths(page)).toEqual([]);
    const visible = await ext.capture(tabId, 'visible');
    const endless = await ext.capture(tabId, 'full', { infinite: true });
    expect([visible.record.scale, visible.record.mode, endless.record.scale, endless.record.mode]).toEqual([1, 'visible', 1, 'infinite']);
    expect(await widths(page)).toEqual([]);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
  }, 90000);

  it('leaves a page that an app draws itself as it is, because zoomed in it would show less', async () => {
    // A sheet whose cells are drawn on a canvas, once in a frame from another site and once as a page of its own.
    for (const file of ['sheet.html', 'sheet-frame.html']) {
      const { page, tabId } = await ext.open(`${server.url}/${file}?rows=120`);
      for (let i = 0; i < 100 && !page.frames().some((f) => f.url().includes('sheet-frame.html')); i++) await wait(100);
      await page.frames().find((f) => f.url().includes('sheet-frame.html'))!.waitForFunction(() => typeof (window as unknown as { sheet: unknown }).sheet === 'function');
      expect(await widths(page)).toEqual([]);
      const shot = await ext.capture(tabId, 'full');
      expect([shot.record.scale, shot.width, shot.height]).toEqual([1, 2100, 813]);
      expect(shot.record.notice).toContain('does its own scrolling, so Full page could only take what is on the screen.');
      expect(await widths(page)).toEqual([]);
      expect(await zoomOf(tabId)).toEqual(AS_EVER);
    }
  }, 60000);

  it('takes a smaller step, or none, when the page is too long to finish in the time one capture may take', async () => {
    // 7.5 windows full. At twice the size that could be 30 pictures, and 20 seconds allow for 26.
    await ext.set({ maxCaptureSeconds: 20 });
    const first = await ext.open(`${server.url}/bands.html?n=30&sticky`);
    const shot = await ext.capture(first.tabId, 'full');
    expect(shot.record.scale).toBe(1.75);
    expectBands(shot, 30);
    expect(await zoomOf(first.tabId)).toEqual(AS_EVER);
    // 10 windows full. The smallest step could need 15 pictures, and 10 seconds allow for 13.
    await ext.set({ maxCaptureSeconds: 10 });
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=40&sticky`);
    expect(await widths(page)).toEqual([]);
    const plain = await ext.capture(tabId, 'full');
    expect(plain.record.scale).toBe(1);
    expectBands(plain, 40);
    expect(await widths(page)).toEqual([]);
    await ext.set({ maxCaptureSeconds: 120 });
  }, 120000);

  it('puts the tab back when a capture is cancelled part-way', async () => {
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=100&sticky&cookie`);
    await page.evaluate(() => scrollTo(0, 1234));
    const before = await view(page);
    const pending = ext.capture(tabId, 'full').catch((e) => String(e));
    await frames(2);
    expect(await zoomOf(tabId)).toEqual(ZOOMED_IN);
    await page.keyboard.press('Escape');
    expect(await pending).toMatch(/did not finish/);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
    expect(await view(page)).toEqual(before);
    expect(await page.evaluate(() => ({ style: !!document.getElementById('pelashot-capture-style'), marked: document.querySelectorAll('[data-pelashot-hide],[data-pelashot-sticky],[data-pelashot-ui]').length }))).toEqual({ style: false, marked: 0 });
    expect(await ext.frameCount()).toBe(0);
  }, 60000);

  it('puts the tab back after the browser stopped the background worker in the middle of a capture', async () => {
    await ext.set({ settleDelay: 700 });
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=30&sticky`);
    await page.evaluate(() => scrollTo(0, 900));
    const before = await view(page);
    await ext.start(tabId, 'full');
    await frames(2);
    await ext.stopWorker();
    // The capture died with the worker, and the tab is still zoomed in.
    expect(await zoomOf(tabId)).toEqual(ZOOMED_IN);
    // Whatever wakes the worker next finds the note and puts the tab back before it starts anything new.
    const shot = await ext.capture(tabId, 'visible');
    await ext.set({ settleDelay: 150 });
    expect(shot.record.scale).toBe(1);
    expect(shot.width).toBe(2100);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
    expect(await view(page)).toEqual(before);
    expect(await ext.frameCount()).toBe(0);
  }, 90000);

  it('does not touch the zoom kept for another site when the tab goes there in the middle of a capture', async () => {
    const elsewhere = server.url.replace('127.0.0.1', 'localhost');
    // The browser keeps 150% for the other site.
    const { page, tabId } = await ext.open(`${elsewhere}/bands.html?n=6`);
    await ext.driver.evaluate((tabId) => chrome.tabs.setZoom(tabId, 1.5), tabId);
    await ext.open(`${server.url}/bands.html?n=100&sticky`);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
    const pending = ext.capture(tabId, 'full').catch((e) => String(e));
    await frames(2);
    expect(await zoomOf(tabId)).toEqual(ZOOMED_IN);
    await page.goto(`${elsewhere}/bands.html?n=6`);
    expect(await pending).toMatch(/did not finish/);
    expect(await zoomOf(tabId)).toEqual({ ...AS_EVER, zoom: 1.5 });
    // And nothing was kept for the site that was being captured.
    await ext.open(`${server.url}/bands.html?n=6`);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
    await ext.open(`${elsewhere}/bands.html?n=6`);
    expect(await zoomOf(tabId)).toEqual({ ...AS_EVER, zoom: 1.5 });
    await ext.driver.evaluate((tabId) => chrome.tabs.setZoom(tabId, 1), tabId);
  }, 90000);

  it('leaves a tab alone whose zoom something else looks after', async () => {
    const { page, tabId } = await ext.open(`${server.url}/sharper.html`);
    expect(await widths(page)).toEqual([]);
    await ext.driver.evaluate((tabId) => chrome.tabs.setZoomSettings(tabId, { mode: 'manual' }), tabId);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.record.scale).toBe(1);
    expect(await widths(page)).toEqual([]);
    expect(await zoomOf(tabId)).toEqual({ zoom: 1, mode: 'manual', scope: 'per-tab', note: false });
    await ext.driver.evaluate((tabId) => chrome.tabs.setZoomSettings(tabId, { mode: 'automatic', scope: 'per-origin' }), tabId);
  }, 60000);

  it('keeps a tab\'s own zoom its own', async () => {
    // Another extension may have given the tab a zoom of its own. It gets that back, and keeps it as its own.
    const { page, tabId } = await ext.open(`${server.url}/sharper.html`);
    await ext.driver.evaluate(async (tabId) => { await chrome.tabs.setZoomSettings(tabId, { scope: 'per-tab' }); await chrome.tabs.setZoom(tabId, 1.1); }, tabId);
    await wait(300);
    expect((await view(page)).w).toBe(1909);
    const shot = await ext.capture(tabId, 'full');
    // 1,909 px is too narrow for twice, so it was 1.75 times: 1.925 in all.
    expect(shot.record.scale).toBeCloseTo(1.925, 2);
    expect(same(shot.px(200, 40), GREEN)).toBe(true);
    expect(await zoomOf(tabId)).toEqual({ zoom: 1.1, mode: 'automatic', scope: 'per-tab', note: false });
    await ext.driver.evaluate(async (tabId) => { await chrome.tabs.setZoom(tabId, 1); await chrome.tabs.setZoomSettings(tabId, { scope: 'per-origin' }); }, tabId);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
  }, 60000);
});

describe('sharper full page captures in a window of ordinary width', () => {
  beforeAll(async () => { server = await startServer(); ext = new Ext(); await ext.launch(); await ext.set({ sharper: true }); }, 60000);
  afterAll(async () => { const errors = ext?.takeErrors() ?? []; const requests = ext?.requests ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); expect(requests).toEqual([]); });

  it('zooms in by a quarter in a window 1,280 px wide, which leaves the page exactly wide enough for its usual layout', async () => {
    const { page, tabId } = await ext.open(`${server.url}/sharper.html`);
    expect((await view(page)).w).toBe(1280);
    expect(await widths(page)).toEqual([]);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.record.scale).toBe(1.25);
    expect(shot.width).toBe(1280);
    expect(await widths(page)).toEqual([1024, 1280]);
    expect(same(shot.px(200, 25), GREEN)).toBe(true);
    expect(textOf((await ext.text(shot.record.id))!.words)).toContain('Paragraph 16. ');
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
    const bands = await ext.open(`${server.url}/bands.html?n=30&sticky`);
    const banded = await ext.capture(bands.tabId, 'full');
    expect(banded.record.scale).toBe(1.25);
    expectBands(banded, 30);
  }, 90000);

  it('captures the page as it is in a narrower window', async () => {
    const { page, tabId } = await ext.open(`${server.url}/sharper.html`);
    // A pixel narrower is too narrow: zoomed in by the smallest step, the page would change its layout.
    const cdp = await page.createCDPSession();
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { width: 1279 } });
    await cdp.detach();
    await page.waitForFunction(() => innerWidth === 1279, { timeout: 10000 });
    await page.evaluate(() => { (window as unknown as { widths: number[] }).widths.length = 0; });
    const shot = await ext.capture(tabId, 'full');
    expect(shot.record.scale).toBe(1);
    expect(shot.width).toBe(1279);
    expect(await widths(page)).toEqual([]);
    expect(same(shot.px(200, 20), GREEN)).toBe(true);
    expect(await zoomOf(tabId)).toEqual(AS_EVER);
  }, 60000);
});
