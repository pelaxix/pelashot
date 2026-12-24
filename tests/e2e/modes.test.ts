import { readdirSync } from 'node:fs';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Ext, bandColor, same, startServer, type Shot } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
beforeAll(async () => { server = await startServer(); ext = new Ext(); await ext.launch(); }, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const ORANGE = [255, 128, 0];

/** Checks that column x of the shot shows bands as the page has them, starting at page offset y0 (band 0 at bandTop). */
function expectColumn(shot: Shot, x: number, y0: number, bandTop = 0, rows = Infinity) {
  const bad: string[] = [];
  for (let y = 0; y < Math.min(shot.height, rows); y += 7) {
    const pageY = y0 + y - bandTop;
    if (pageY < 0 || pageY % 200 < 3 || pageY % 200 > 196) continue;
    if (!same(shot.px(x, y), bandColor(Math.floor(pageY / 200)))) bad.push(`row ${y}: ${shot.px(x, y)}`);
  }
  expect(bad.slice(0, 5)).toEqual([]);
}

describe('capture modes', () => {
  it('captures a dragged region', async () => {
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=30`);
    const t0 = Date.now();
    await ext.start(tabId, 'region');
    await wait(400);
    await page.mouse.move(100, 150); await page.mouse.down(); await page.mouse.move(300, 300, { steps: 5 }); await page.mouse.move(500, 450, { steps: 5 }); await page.mouse.up();
    const shot = await ext.latest(t0);
    expect([shot.width, shot.height]).toEqual([400, 300]);
    expectColumn(shot, 200, 150);
    expect(await page.evaluate(() => document.querySelectorAll('[data-pelashot-ui]').length)).toBe(0);
  }, 60000);

  it('scrolls while dragging so a region can be taller than the screen', async () => {
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=30&topbar`);
    const vh = await page.evaluate(() => innerHeight);
    const t0 = Date.now();
    await ext.start(tabId, 'region');
    await wait(400);
    await page.mouse.move(100, 250); await page.mouse.down();
    await page.mouse.move(700, vh - 5, { steps: 5 });
    await wait(1800);
    await page.mouse.up();
    const shot = await ext.latest(t0);
    expect(shot.width).toBe(600);
    expect(shot.height).toBeGreaterThan(vh + 300);
    expectColumn(shot, 300, 250);
    // The fixed top bar must not be stamped into the later frames.
    let orange = 0;
    for (let y = 0; y < shot.height; y++) if (same(shot.px(300, y), ORANGE)) orange++;
    expect(orange).toBe(0);
    expect(await page.evaluate(() => !!document.getElementById('pelashot-capture-style'))).toBe(false);
  }, 60000);

  it('captures a small element exactly as shown', async () => {
    const { page, tabId } = await ext.open(`${server.url}/element.html`);
    const t0 = Date.now();
    await ext.start(tabId, 'element');
    await wait(400);
    await page.mouse.move(150, 400, { steps: 3 });
    await page.mouse.click(150, 400);
    const shot = await ext.latest(t0);
    expect([shot.width, shot.height]).toEqual([320, 120]);
    expect(same(shot.px(10, 10), [90, 20, 160])).toBe(true);
    expect(same(shot.px(310, 110), [90, 20, 160])).toBe(true);
  }, 60000);

  it('captures an element taller than the screen, using the parent step', async () => {
    const { page, tabId } = await ext.open(`${server.url}/element.html`);
    const t0 = Date.now();
    await ext.start(tabId, 'element');
    await wait(400);
    await page.mouse.move(300, 560, { steps: 3 }); // a band inside #card
    await page.keyboard.press('ArrowUp');
    await page.mouse.click(300, 560);
    const shot = await ext.latest(t0);
    expect([shot.width, shot.height]).toEqual([600, 2400]);
    expectColumn(shot, 200, 0);
    expect(await page.evaluate(() => scrollY)).toBe(0);
  }, 60000);

  it('captures the full content of a scrolling element', async () => {
    const { page, tabId } = await ext.open(`${server.url}/element.html`);
    await page.evaluate(() => scrollTo(0, 2700));
    const box = await page.evaluate(() => { const r = document.getElementById('box')!.getBoundingClientRect(); return { x: r.left, y: r.top }; });
    const t0 = Date.now();
    await ext.start(tabId, 'element');
    await wait(400);
    await page.mouse.move(box.x + 100, box.y + 100, { steps: 3 });
    await page.keyboard.press('ArrowUp'); await page.keyboard.press('ArrowUp');
    await page.mouse.click(box.x + 100, box.y + 100);
    const shot = await ext.latest(t0);
    // The box content is 800 px wide and 1600 px tall; the box itself shows 500 x 300 of it.
    expect([shot.width, shot.height]).toEqual([800, 1600]);
    const bad: number[] = [];
    for (let k = 0; k < 8; k++) for (const x of [100, 490, 510, 790]) if (!same(shot.px(x, k * 200 + 100), bandColor(100 + k))) bad.push(k);
    expect(bad).toEqual([]);
    expect(await page.evaluate(() => [scrollY, document.getElementById('box')!.scrollTop])).toEqual([2700, 0]);
  }, 60000);

  it('lets you pick the scroll area by hand', async () => {
    const { page, tabId } = await ext.open(`${server.url}/inner.html?n=20`);
    const t0 = Date.now();
    await ext.start(tabId, 'scrollarea');
    await wait(400);
    await page.mouse.move(600, 300, { steps: 3 });
    await page.mouse.click(600, 300);
    const shot = await ext.latest(t0);
    expect(shot.height).toBe(50 + 4000 + 30);
    expectColumn(shot, 500, 0, 50, 50 + 4000);
  }, 60000);

  it('cancels a pick with Esc and leaves nothing behind', async () => {
    const { page, tabId } = await ext.open(`${server.url}/element.html`);
    await ext.start(tabId, 'element');
    await wait(400);
    await page.mouse.move(150, 400, { steps: 3 });
    expect(await page.evaluate(() => document.querySelectorAll('[data-pelashot-ui]').length)).toBe(1);
    await page.keyboard.press('Escape');
    await wait(200);
    expect(await page.evaluate(() => document.querySelectorAll('[data-pelashot-ui]').length)).toBe(0);
  }, 60000);

  it('waits for the countdown and keeps it out of the picture', async () => {
    const { page, tabId } = await ext.open(`${server.url}/bands.html?n=2`);
    const t0 = Date.now();
    const shot = await ext.capture(tabId, 'visible', { delay: 3 });
    expect(Date.now() - t0).toBeGreaterThan(3000);
    const w = await page.evaluate(() => innerWidth);
    for (let x = w - 200; x < w - 20; x += 15) expect(same(shot.px(x, 28), bandColor(0))).toBe(true);
  }, 60000);

  it('captures what is visible of a PDF and says why, when more is asked for without the menu', async () => {
    const { page, tabId } = await ext.open(`${server.url}/doc.pdf`);
    await wait(800);
    const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight }));
    const shot = await ext.capture(tabId, 'full');
    expect([shot.width, shot.height]).toEqual([size.w, size.h]);
    expect([shot.record.mode, shot.record.notice]).toEqual(['visible', 'The browser does not let extensions scroll its PDF viewer or mark things in it, so PelaShot captured the visible area. To get more than what is on the screen, choose Follow my scrolling in the menu and scroll the page yourself.']);
    // Nothing in the viewer can be pointed at, so an element asked for there is cut out in the editor instead.
    const t0 = Date.now();
    const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await ext.start(tabId, 'element', { quiet: false });
    const editor = (await (await opened).page())!;
    await editor.waitForFunction(() => (window as any).pelashotEditor?.tool === 'crop', { timeout: 15000 });
    expect(await editor.$eval('#notice', (e) => e.textContent)).toBe('The browser does not let extensions scroll its PDF viewer or mark things in it, so PelaShot captured the visible area. Drag on the picture to mark the part you want, then choose Apply crop.');
    expect((await ext.latest(t0)).record.mode).toBe('visible');
    expect(await page.evaluate(() => document.querySelectorAll('[data-pelashot-ui]').length)).toBe(0);
    await editor.close();
  }, 60000);

  it('captures every tab in the window and saves the files', async () => {
    await ext.set({ allTabsMode: 'full', allTabsOutput: 'files' });
    const { page } = await ext.open(`${server.url}/bands.html?n=8`);
    // Three more tabs in the same window as the page under test. One is a page of the browser
    // itself, which may not be captured from another tab: it is left out without any fuss.
    await ext.driver.evaluate(async (urls) => {
      const me = (await chrome.windows.getCurrent()).id;
      const win = (await chrome.windows.getAll()).find((w) => w.id !== me)!;
      for (const url of urls) await chrome.tabs.create({ windowId: win.id, url, active: false });
    }, [`${server.url}/bands.html?n=15&sticky`, 'chrome://version/', `${server.url}/inner.html?n=10`]);
    await wait(1500);
    const before = readdirSync(ext.downloads).length;
    const t0 = Date.now();
    await ext.driver.evaluate(async () => {
      const me = (await chrome.windows.getCurrent()).id;
      const win = (await chrome.windows.getAll()).find((w) => w.id !== me)!;
      await chrome.runtime.sendMessage({ ns: 'pelashot', type: 'alltabs', windowId: win.id });
    });
    let heights: number[] = [];
    for (let i = 0; i < 100; i++) {
      await wait(500);
      heights = (await ext.captures(t0)).map((c) => c.height).sort((a, b) => a - b);
      if (heights.length >= 3 && readdirSync(ext.downloads).filter((f) => !f.endsWith('.crdownload')).length >= before + 3) break;
    }
    expect(heights).toEqual([1600, 2080, 3060]);
    expect(readdirSync(ext.downloads).length).toBe(before + 3);
    await wait(500);
    // History opens at the end to show what was captured.
    expect((await ext.browser.pages()).some((p) => p.url().endsWith('/history.html'))).toBe(true);
    for (const p of await ext.browser.pages()) if (p !== page && p !== ext.driver) await p.close();
  }, 120000);
});
