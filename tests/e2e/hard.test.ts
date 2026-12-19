// Pages that are awkward to capture: content that moves between frames, pinned things that are
// hard to spot, parts that only appear or load once they are seen, pages that change length.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Page } from 'puppeteer-core';
import { Ext, bandColor, same, startServer, type Shot } from './harness';

const MAGENTA = [255, 0, 255], CYAN = [0, 255, 255], YELLOW = [255, 255, 0], ORANGE = [255, 128, 0], RED = [255, 0, 0], NAVY = [10, 20, 60];
let ext: Ext;
let server: { url: string; close: () => void };

beforeAll(async () => { server = await startServer(); ext = new Ext(); await ext.launch(); }, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });

const hard = (query: string) => `${server.url}/hard.html?case=${query}`;

/**
 * Checks bands `from` to `to - 1`, the first of them starting at `top`: each must show its own
 * colour just inside its top edge, in its middle and just inside its bottom edge. So a strip that
 * is missing, doubled or moved by more than a pixel or two shows up. Returns what is wrong.
 */
function wrongBands(shot: Shot, from: number, to: number, top: number, opts: { x?: number; h?: number; skipBottom?: number } = {}): string[] {
  const h = opts.h ?? 200, x = opts.x ?? 300;
  const limit = shot.height - (opts.skipBottom ?? 0);
  const bad: string[] = [];
  for (let k = from; k < to; k++) {
    for (const dy of [1, Math.round(h / 2), h - 2]) {
      const y = top + (k - from) * h + dy;
      if (y >= limit) continue;
      if (!same(shot.px(x, y), bandColor(k))) { bad.push(`band ${k}, ${dy} px down, is ${shot.px(x, y)}`); break; }
    }
  }
  return bad.slice(0, 5);
}

function rowsOf(shot: Shot, x: number, color: number[], from = 0, to = shot.height): number {
  let n = 0;
  for (let y = from; y < to; y++) if (same(shot.px(x, y), color)) n++;
  return n;
}

/** What a capture could leave behind on a page. */
async function pageState(page: Page) {
  return page.evaluate(() => ({
    x: scrollX, y: scrollY,
    attrs: document.querySelectorAll('[data-pelashot-hide],[data-pelashot-sticky],[data-pelashot-shown],[data-pelashot-ui]').length,
    style: !!document.getElementById('pelashot-capture-style'),
    html: document.documentElement.getAttribute('style'), body: document.body.getAttribute('style'),
    height: document.documentElement.scrollHeight,
  }));
}

describe('content that moves while the page is captured', () => {
  it('carries on seamlessly past a header that is pinned once the page has scrolled, leaving a hole where it was', async () => {
    const { page, tabId } = await ext.open(hard('fixhdr'));
    const before = await pageState(page);
    const shot = await ext.capture(tabId, 'full');
    // The header shows once, where it sits when the page is at the top. Nothing below it is lost or doubled.
    expect(shot.height).toBe(100 + 60 + 40 * 200);
    expect(rowsOf(shot, 300, MAGENTA)).toBe(60);
    expect(rowsOf(shot, 300, MAGENTA, 100, 160)).toBe(60);
    expect(wrongBands(shot, 0, 40, 160)).toEqual([]);
    expect(await pageState(page)).toEqual(before);
  }, 60000);

  for (const [what, query, settle, height, top] of [
    ['grows', 'by=150&after=100', 150, 8000, 200],
    ['folds away', 'by=-120&after=100', 150, 8120, 320],
    // With no pause after scrolling, the change comes after the page was first looked at and before its picture is taken.
    ['grows at the last moment', 'by=150&after=150', 0, 8000, 200],
  ] as const) {
    it(`carries on seamlessly when a block further up ${what} in the middle of the capture`, async () => {
      await ext.set({ settleDelay: settle });
      const { page, tabId } = await ext.open(hard(`grow&${query}`));
      const shot = await ext.capture(tabId, 'full');
      await ext.set({ settleDelay: 150 });
      // The page says when its block changed: it has to have been during the capture, well down the page, for this to test anything.
      const changed = await page.evaluate(() => (window as any).changed as { y: number; capturing: boolean } | null);
      expect(changed?.capturing).toBe(true);
      expect(changed!.y).toBeGreaterThan(1000);
      // The picture is the page as it was when its top was taken, and every band after that follows on.
      expect(shot.height).toBe(height);
      expect(wrongBands(shot, 0, 1, 0)).toEqual([]);
      expect(rowsOf(shot, 300, ORANGE)).toBe(top - 200);
      expect(wrongBands(shot, 1, 40, top)).toEqual([]);
      expect(shot.record.notice).toBeUndefined();
    }, 60000);
  }

  it('lays out late parts of the page before it starts, so the page keeps one length', async () => {
    const { page, tabId } = await ext.open(hard('cv'));
    const before = await pageState(page);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.height).toBe(12000);
    expect(wrongBands(shot, 0, 60, 0)).toEqual([]);
    expect(await pageState(page)).toEqual(before);
  }, 60000);

  for (const [what, query] of [['', 'virtual'], [' and carry no text', 'virtual&text']] as const) {
    it(`leaves alone a long list whose rows are moved and used again${what}`, async () => {
      const { tabId } = await ext.open(hard(query));
      const shot = await ext.capture(tabId, 'full');
      expect(shot.height).toBe(12000);
      expect(wrongBands(shot, 0, 120, 0, { x: 900, h: 100 })).toEqual([]);
    }, 60000);
  }
});

describe('pinned things that are hard to spot', () => {
  it('finds bars, a sticking heading and a lazy picture inside web components, and puts them back as they were', async () => {
    const { page, tabId } = await ext.open(hard('shadow'));
    const inside = () => page.evaluate(() => (window as any).insideTrees() as string);
    const before = { state: await pageState(page), inside: await inside() };
    const shot = await ext.capture(tabId, 'full');
    expect(shot.height).toBe(2000 + 30 + 2000 + 400 + 2000);
    // The bar at the top shows once, at the top.
    expect(rowsOf(shot, 300, ORANGE)).toBe(40);
    expect(rowsOf(shot, 300, ORANGE, 0, 40)).toBe(40);
    // The heading shows once, above its own section.
    expect(rowsOf(shot, 300, YELLOW)).toBe(30);
    expect(rowsOf(shot, 300, YELLOW, 2000, 2030)).toBe(30);
    // The bar at the bottom shows once, at the very bottom.
    expect(rowsOf(shot, 300, CYAN)).toBe(50);
    expect(rowsOf(shot, 300, CYAN, shot.height - 50)).toBe(50);
    expect(same(shot.px(150, 2000 + 30 + 2000 + 150), bandColor(7))).toBe(true);
    expect(wrongBands(shot, 1, 10, 200)).toEqual([]);
    expect(wrongBands(shot, 10, 20, 2030)).toEqual([]);
    expect(wrongBands(shot, 20, 30, 4430, { skipBottom: 50 })).toEqual([]);
    // Inside the components, styles were set on the elements themselves. They are as they were.
    expect({ state: await pageState(page), inside: await inside() }).toEqual(before);
    expect(before.inside).toContain('position:fixed;top:0');
  }, 60000);

  it('shows section headings, a side column and a bottom bar that stick once each, and keeps a "fixed" badge that travels with the page', async () => {
    const { page, tabId } = await ext.open(hard('stickies'));
    const vw = await page.evaluate(() => innerWidth);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.height).toBe(6 * 1030 + 200 + 50);
    expect(rowsOf(shot, 300, YELLOW)).toBe(6 * 30);
    for (let s = 0; s < 6; s++) {
      expect(rowsOf(shot, 300, YELLOW, s * 1030, s * 1030 + 30)).toBe(30);
      expect(wrongBands(shot, s * 5, s * 5 + 5, s * 1030 + 30)).toEqual([]);
    }
    expect(rowsOf(shot, vw - 100, [40, 40, 40])).toBe(300);
    expect(rowsOf(shot, vw - 100, [40, 40, 40], 0, 300)).toBe(300);
    expect(rowsOf(shot, 300, CYAN, shot.height - 50)).toBe(50);
    expect(rowsOf(shot, 300, CYAN)).toBe(50);
    // The badge is "fixed" inside a transformed card, so the browser moves it with the card: it is part of the page.
    expect(rowsOf(shot, 100, RED)).toBe(100);
    expect(rowsOf(shot, 100, RED, 6180 + 50, 6180 + 150)).toBe(100);
  }, 60000);

  for (const [what, query] of [['', 'fixedbg&z=0'], [' and takes no clicks', 'fixedbg&z=none']] as const) {
    it(`keeps a background that is fixed behind the page${what} in every part of the picture`, async () => {
      const { tabId } = await ext.open(hard(query));
      const shot = await ext.capture(tabId, 'full');
      expect(shot.height).toBe(6000);
      const wrong: string[] = [];
      for (let i = 0; i < 30; i++) {
        if (!same(shot.px(300, i * 200 + 50), bandColor(i))) wrong.push(`stripe ${i} is ${shot.px(300, i * 200 + 50)}`);
        if (!same(shot.px(300, i * 200 + 150), NAVY)) wrong.push(`the gap after stripe ${i} is ${shot.px(300, i * 200 + 150)}`);
      }
      expect(wrong.slice(0, 5)).toEqual([]);
    }, 60000);
  }

  it('shows a layer fixed in front of the page once, and the background behind the page throughout', async () => {
    const { page, tabId } = await ext.open(hard('fixedbg&z=0&overlay'));
    const vh = await page.evaluate(() => innerHeight);
    const shot = await ext.capture(tabId, 'full');
    expect(shot.height).toBe(6000);
    const wrong: string[] = [];
    for (let i = 0; i < 30; i++) {
      // The first screen is as it looks in the browser, with the layer over it. After that the page is clear.
      const first = (i + 1) * 200 <= vh;
      const stripe = shot.px(300, i * 200 + 50), gap = shot.px(300, i * 200 + 150);
      if (first ? same(stripe, bandColor(i)) && !same(bandColor(i), [255, 255, 255], 40) : !same(stripe, bandColor(i))) wrong.push(`stripe ${i} is ${stripe}`);
      if (first ? same(gap, NAVY) : !same(gap, NAVY)) wrong.push(`the gap after stripe ${i} is ${gap}`);
    }
    expect(wrong.slice(0, 5)).toEqual([]);
  }, 60000);
});

describe('parts that only appear or load once they are seen', () => {
  for (const [what, line] of [['120 px', () => 120], ['a fifth of the window', (vh: number) => Math.floor(vh * 0.2)]] as const) {
    it(`shows blocks that fade in ${what} inside the window and fade out again below that line`, async () => {
      const { page, tabId } = await ext.open(hard('reveal'));
      const vh = await page.evaluate(() => innerHeight);
      await page.goto(hard(`reveal&line=${line(vh)}`), { waitUntil: 'load' });
      const before = await pageState(page);
      const shot = await ext.capture(tabId, 'full');
      expect(shot.height).toBe(8400);
      expect(wrongBands(shot, 0, 40, 0)).toEqual([]);
      expect(await pageState(page)).toEqual(before);
    }, 60000);
  }

  it('waits for pictures that are only fetched once the page has stood still', async () => {
    const { tabId } = await ext.open(hard('debounce'));
    const shot = await ext.capture(tabId, 'full');
    expect(shot.height).toBe(8000);
    const missing: number[] = [];
    for (let i = 0; i < 20; i++) if (!same(shot.px(150, i * 400 + 150), bandColor(i))) missing.push(i);
    expect(missing).toEqual([]);
  }, 60000);
});

describe('pages that change length', () => {
  it('follows a page whose sections only take their full height once they are seen', async () => {
    const { tabId } = await ext.open(hard('lazygrow'));
    const shot = await ext.capture(tabId, 'full');
    // Three times the length it had when the capture began, and all of it is there.
    expect(shot.height).toBe(7200);
    expect(wrongBands(shot, 0, 36, 0)).toEqual([]);
    expect(shot.record.notice).toBeUndefined();
  }, 60000);

  it('stops on a page that never ends when only the full page was asked for, and says how to get more', async () => {
    const { page, tabId } = await ext.open(`${server.url}/infinite.html`);
    const shot = await ext.capture(tabId, 'full');
    // It follows the feed a little way and then ends where the feed ended at that moment: on a whole batch.
    expect(shot.height).toBeGreaterThanOrEqual(4001);
    expect(shot.height).toBeLessThanOrEqual(8001);
    expect((shot.height - 1) % 2000).toBe(0);
    expect(wrongBands(shot, 0, Math.floor(shot.height / 200), 0)).toEqual([]);
    expect(shot.record.notice).toBe(`This page kept getting longer while it was captured, so the picture stops at ${shot.height} px. Endless page in the menu follows a page that loads more as you scroll.`);
    expect(await page.evaluate(() => document.documentElement.scrollHeight)).toBeGreaterThan(shot.height);
  }, 60000);
});
