import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Ext, MARKS, bandColor, misplaced, ruler, same, startServer, textOf } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
beforeAll(async () => { server = await startServer(); ext = new Ext(); await ext.launch(['--force-device-scale-factor=2']); }, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });

async function run(zoom: number) {
  const { page, tabId } = await ext.open(`${server.url}/bands.html?n=30&sticky`);
  await ext.driver.evaluate((tabId, zoom) => chrome.tabs.setZoom(tabId, zoom), tabId, zoom);
  await new Promise((r) => setTimeout(r, 500));
  const m = await page.evaluate(() => ({ w: innerWidth, dpr: devicePixelRatio }));
  const shot = await ext.capture(tabId, 'full');
  await ext.driver.evaluate((tabId) => chrome.tabs.setZoom(tabId, 1), tabId);
  const s = shot.record.scale as number;
  expect(s).toBeCloseTo(m.dpr, 1);
  expect(Math.abs(shot.width - m.w * m.dpr)).toBeLessThanOrEqual(1);
  expect(Math.abs(shot.height - 6060 * s)).toBeLessThanOrEqual(2);
  const x = Math.round(300 * s);
  const bad: string[] = [];
  for (let k = 0; k < 30; k++) {
    const edge = (60 + k * 200) * s;
    if (!same(shot.px(x, Math.round(edge + 100 * s)), bandColor(k))) bad.push(`middle ${k}`);
    // Allow a 2 px wobble at the edges for fractional zoom, but no more.
    if (k > 0 && !same(shot.px(x, Math.round(edge) - 3), bandColor(k - 1))) bad.push(`above ${k}`);
    if (!same(shot.px(x, Math.round(edge) + 3), bandColor(k))) bad.push(`below ${k}`);
  }
  expect(bad).toEqual([]);
  let magenta = 0;
  for (let y = 0; y < shot.height; y++) if (same(shot.px(x, y), [255, 0, 255])) magenta++;
  expect(Math.abs(magenta - 60 * s)).toBeLessThanOrEqual(2);
  return { shot, m };
}

/** The page's words must sit on their pixels at any scale, also where the page is wider than the window. */
async function runText(zoom: number) {
  const { page, tabId } = await ext.open(`${server.url}/text.html`);
  await ext.driver.evaluate((tabId, zoom) => chrome.tabs.setZoom(tabId, zoom), tabId, zoom);
  await new Promise((r) => setTimeout(r, 500));
  const count = await page.evaluate(() => document.querySelectorAll('#ruler span').length);
  const shot = await ext.capture(tabId, 'full');
  await ext.driver.evaluate((tabId) => chrome.tabs.setZoom(tabId, 1), tabId);
  const layer = (await ext.text(shot.record.id))!;
  const s = shot.record.scale as number;
  expect(misplaced(shot, layer.words, { ...ruler(1, count), ...MARKS }, 1 + s)).toEqual([]);
  expect(layer.words.filter((w) => /SECRET|UNREAD/.test(w[4]))).toEqual([]);
  expect(textOf(layer.words)).toContain('Water is H2O, bold, a link. Code: foo(bar) ends.');
  expect(layer.words.filter((w) => w[4].startsWith('FLOW-LINE-')).length).toBe(120);
  expect(layer.links.map((l) => l[4]).sort()).toEqual(['https://example.com/card', 'https://example.com/dot', 'https://example.com/in-frame', 'https://example.com/picture', 'https://example.com/svg-link']);
  return shot;
}

describe('sharpness on high-DPI screens and at browser zoom', () => {
  it('captures at 2x', async () => { const { m } = await run(1); expect(m.dpr).toBe(2); }, 60000);
  it('captures at 150% zoom', async () => { const { m } = await run(1.5); expect(m.dpr).toBe(3); }, 60000);
  it('captures at 67% zoom', async () => { await run(0.67); }, 60000);
  it('keeps the page text on its pixels at 2x', async () => { await runText(1); }, 60000);
  it('keeps the page text on its pixels at 150% zoom, on a page then wider than the window', async () => {
    const shot = await runText(1.5);
    expect(shot.width).toBeGreaterThan(1280 * 2);
  }, 90000);
  it('keeps the page text on its pixels at 67% zoom', async () => { await runText(0.67); }, 60000);
});
