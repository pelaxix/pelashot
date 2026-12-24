// "Follow my scrolling": the page is scrolled by hand (here, by a real mouse wheel), PelaShot takes
// pictures while that happens and joins them. Tried on a page built the way Excel shows a sheet on
// the web: a frame from another site, in which a script draws only the cells on screen. Nothing
// there scrolls as far as the browser is concerned, so no other way of capturing gets past the
// first screen.
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Frame, Page } from 'puppeteer-core';
import { Ext, same, startServer, type Shot } from './harness';
import { FOLLOW_GAP_TITLE, FOLLOW_HINT, FOLLOW_LOST_TITLE, FOLLOW_PANEL_NOTE, FOLLOW_STEPS, FOLLOW_TITLE } from '../../src/shared/followwords';

let server: { url: string; close: () => void };
beforeAll(async () => { server = await startServer(); });
afterAll(() => server?.close());
const GAP_NOTICE = 'The page moved too far between two pictures once, so the picture has a gap there. Scrolling a little slower avoids that, and scrolling back to before a gap while PelaShot is following closes it.';
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
async function until(what: string, fn: () => Promise<boolean>, ms = 15000): Promise<void> {
  const t0 = Date.now();
  while (!(await fn())) { if (Date.now() - t0 > ms) throw new Error(`waited in vain for ${what}`); await wait(80); }
}

/** The colour of the mark that row (or column) i of the sheet carries in its header, as sheet-frame.html draws it. */
const mark = (i: number): [number, number, number] => [30 + (i % 6) * 40, 30 + (Math.floor(i / 6) % 6) * 40, 30 + (Math.floor(i / 36) % 6) * 40];
const rowOf = (c: number[]): number => { const v = c.map((x) => (x - 30) / 40); return v.every((x) => Number.isInteger(x) && x >= 0 && x < 6) ? v[0] + v[1] * 6 + v[2] * 36 : -1; };

/**
 * The rows (or, along a row of pixels, the columns) a picture shows, read off the marks from one
 * end to the other, and how many pixels each mark is long. A row that is missing, doubled or out
 * of place shows up in the list, a row that was cut or stretched in the lengths.
 */
function marksAlong(shot: Shot, at: number, down: boolean): { seen: number[]; lengths: number[] } {
  const seen: number[] = [], lengths: number[] = [];
  let last = -1;
  const end = down ? shot.height : shot.width;
  for (let i = 0; i < end; i++) {
    const r = rowOf(down ? shot.px(at, i) : shot.px(i, at));
    if (r >= 0 && r === last) lengths[lengths.length - 1]++;
    else if (r >= 0) { seen.push(r); lengths.push(1); }
    last = r;
  }
  return { seen, lengths };
}
const upTo = (n: number) => Array.from({ length: n }, (_, i) => i);

interface SheetInfo { top: number; left: number; maxTop: number; maxLeft: number; ROWS: number; COLS: number; ROW: number; COL: number; HEAD_H: number; HEAD_W: number; BAR: number; W: number; H: number; dpr: number; x: number; y: number }

/** Opens the page with the sheet and waits until the sheet is drawn. `inFrame` is the sheet's own document. */
async function openSheet(ext: Ext, query: string, file = 'sheet.html'): Promise<{ page: Page; tabId: number; inFrame: Frame; info: () => Promise<SheetInfo> }> {
  const { page, tabId } = await ext.open(`${server.url}/${file}?${query}`);
  await until('the sheet', async () => !!page.frames().find((f) => f.url().includes('sheet-frame.html')));
  const inFrame = page.frames().find((f) => f.url().includes('sheet-frame.html'))!;
  await inFrame.waitForFunction(() => typeof (window as any).sheet === 'function');
  // The mouse rests over the cells, which is where the wheel has to be for the sheet to move.
  await page.mouse.move(640, 480);
  return { page, tabId, inFrame, info: () => inFrame.evaluate(() => (window as any).sheet()) };
}

const badge = (ext: Ext) => ext.driver.evaluate(() => chrome.action.getBadgeText({}));
const title = (ext: Ext) => ext.driver.evaluate(() => chrome.action.getTitle({}));
const menuOf = (ext: Ext) => ext.driver.evaluate(() => chrome.action.getPopup({}));

/**
 * Notes what the toolbar button is told to show from now on: every count or sign, with the colour
 * behind it and the words under the mouse. A state that lasts half a second is easily missed by
 * looking at the button now and then.
 */
async function watchButton(ext: Ext): Promise<() => Promise<{ text: string; colour: string; title: string }[]>> {
  await ext.inWorker(() => {
    const g = globalThis as any;
    g.buttonLog = [];
    if (g.buttonWatched) return;
    g.buttonWatched = true;
    let colour = '', text = '';
    const a = chrome.action as any;
    const setColour = a.setBadgeBackgroundColor.bind(a), setText = a.setBadgeText.bind(a), setTitle = a.setTitle.bind(a);
    a.setBadgeBackgroundColor = (d: any) => { colour = String(d.color); return setColour(d); };
    a.setBadgeText = (d: any) => { text = String(d.text); return setText(d); };
    // PelaShot sets the colour, the text and the words in that order, so the words complete a state.
    a.setTitle = (d: any) => { g.buttonLog.push({ text, colour, title: String(d.title) }); return setTitle(d); };
  });
  return () => ext.inWorker(() => (globalThis as any).buttonLog);
}

/** Ends what an earlier test may have left running, so that a test that fails does not take the next one with it. */
async function letGo(ext: Ext): Promise<void> {
  const state = async () => ((await ext.driver.evaluate(() => chrome.runtime.sendMessage({ ns: 'pelashot', type: 'following' }))) as { state: string }).state;
  if ((await state()) === 'none') return;
  await ext.driver.evaluate(() => chrome.runtime.sendMessage({ ns: 'pelashot', type: 'done' }));
  await until('the test before to let go', async () => (await state()) === 'none', 20000);
}

/** Waits until PelaShot has taken its first picture and is following. */
const following = (ext: Ext) => until('following to begin', async () => (await badge(ext)) === '1');

/** Turns the wheel once and waits until PelaShot has taken that in: the count on its button goes up, or it says it lost track. */
async function wheel(ext: Ext, page: Page, by: { deltaY?: number; deltaX?: number }): Promise<string> {
  const before = await badge(ext);
  await page.mouse.wheel(by);
  await until('the next picture', async () => (await badge(ext)) !== before, 8000);
  return badge(ext);
}

/** Turns the wheel until the sheet is at its end, a part of a screen at a time. */
async function wheelToEnd(ext: Ext, page: Page, info: () => Promise<SheetInfo>, step: number, sideways = false): Promise<void> {
  for (let i = 0; i < 80; i++) {
    const s = await info();
    if (sideways ? s.left >= s.maxLeft : s.top >= s.maxTop) return;
    await wheel(ext, page, sideways ? { deltaX: step } : { deltaY: step });
  }
  throw new Error('the sheet never came to its end');
}

describe('following a sheet that is scrolled by hand', () => {
  let ext: Ext;
  beforeAll(async () => { ext = new Ext(); await ext.launch(); }, 60000);
  beforeEach(() => letGo(ext), 30000);
  afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); expect(errors).toEqual([]); });

  it('joins what it sees into one picture: every row once and in order, the bars around the sheet once', async () => {
    const { page, tabId, inFrame, info } = await openSheet(ext, 'rows=120');
    const s = await info();
    expect([s.maxTop, s.dpr]).toEqual([1840, 1]);
    const t0 = Date.now();
    await ext.start(tabId, 'follow');
    await following(ext);
    await wheelToEnd(ext, page, info, 300);
    await ext.start(tabId, 'visible');
    const shot = await ext.latest(t0);
    expect([shot.record.mode, shot.record.notice]).toEqual(['follow', undefined]);
    // As tall as the window and what was scrolled through, to the pixel.
    expect([shot.width, shot.height]).toEqual([1280, 813 + s.maxTop]);
    const rows = marksAlong(shot, 7, true);
    expect(rows.seen).toEqual(upTo(120));
    expect(new Set(rows.lengths)).toEqual(new Set([10]));
    // Row k of the sheet lies where a window that tall would show it.
    const firstRow = 48 + s.y + s.HEAD_H;
    for (const k of [0, 1, 57, 119]) expect(shot.px(7, firstRow + k * s.ROW + 10)).toEqual(mark(k));
    // The bar of the page on top, the letters over the columns, and at the bottom the sheet's own bars: once each.
    const GREEN = [24, 92, 55];
    expect(same(shot.px(400, 20), GREEN)).toBe(true);
    expect(marksAlong(shot, 48 + s.y + 10, false).seen).toEqual(upTo(13));
    expect(same(shot.px(400, shot.height - 8), GREEN)).toBe(true);
    let greenRows = 0;
    for (let y = 0; y < shot.height; y++) if (same(shot.px(400, y), GREEN)) greenRows++;
    expect(greenRows).toBe(48 + 22);
    // The sheet's scrollbar is no part of what moves: it shows beside the first screen and nowhere else.
    expect(same(shot.px(1273, firstRow + 4), [161, 159, 157])).toBe(true);
    for (const y of [1200, 1800, 2400]) expect(shot.px(1273, y)).toEqual([255, 255, 255]);
    // Nothing was put into the page or left in it, and the sheet is where the wheel left it.
    expect(await page.evaluate(() => document.querySelectorAll('[data-pelashot-ui]').length)).toBe(0);
    expect(await inFrame.evaluate(() => document.querySelectorAll('[data-pelashot-ui]').length)).toBe(0);
    expect((await info()).top).toBe(s.maxTop);
    expect([await badge(ext), await title(ext)]).toEqual(['', 'PelaShot']);
    expect(await menuOf(ext)).toMatch(/popup\.html$/);
    expect(await ext.frameCount()).toBe(0);
  }, 120000);

  it('follows the sheet sideways too', async () => {
    const { page, tabId, info } = await openSheet(ext, 'rows=40&cols=30');
    const s = await info();
    const t0 = Date.now();
    await ext.start(tabId, 'follow');
    await following(ext);
    await wheelToEnd(ext, page, info, 384, true);
    await ext.start(tabId, 'visible');
    const shot = await ext.latest(t0);
    expect(shot.record.notice).toBeUndefined();
    expect([shot.width, shot.height]).toEqual([1280 + s.maxLeft, 813]);
    const cols = marksAlong(shot, 48 + s.y + 10, false);
    expect(cols.seen).toEqual(upTo(30));
    expect(new Set(cols.lengths)).toEqual(new Set([10]));
    // The numbers of the rows stay at the left, once.
    expect(marksAlong(shot, 7, true).seen).toEqual(upTo(28));
  }, 120000);

  it('takes the later picture where the sheet filled in its cells a moment after it stopped', async () => {
    // Cells that come into view stay empty for 700 ms here, as they do while a sheet fetches them.
    const { page, tabId, info } = await openSheet(ext, 'rows=100&lazy=700');
    const s = await info();
    const t0 = Date.now();
    await ext.start(tabId, 'follow');
    await following(ext);
    // The first screen has to have filled in too: what scrolls away empty is never seen any other way.
    await wait(1500);
    for (let i = 0; i < 4; i++) { await wheel(ext, page, { deltaY: 300 }); await wait(1500); }
    await ext.start(tabId, 'visible');
    const shot = await ext.latest(t0);
    expect(shot.record.notice).toBeUndefined();
    expect(shot.height).toBe(813 + 1200);
    expect(marksAlong(shot, 7, true).seen).toEqual(upTo(60 + 28));
    // The first column has words in every row: none of the rows that were seen is left empty.
    const firstRow = 48 + s.y + s.HEAD_H;
    const empty: number[] = [];
    for (let k = 0; k < 85; k++) {
      let ink = 0;
      for (let x = s.HEAD_W + 6; x < s.HEAD_W + 60; x++) for (let y = firstRow + k * s.ROW + 4; y < firstRow + k * s.ROW + 16; y++) if (shot.px(x, y)[0] < 120) ink++;
      if (ink < 8) empty.push(k);
    }
    expect(empty).toEqual([]);
  }, 120000);

  it('says so while it has lost track, and leaves a gap where the sheet moved further than a screen', async () => {
    const { page, tabId, inFrame, info } = await openSheet(ext, 'rows=260');
    const t0 = Date.now();
    const shown = await watchButton(ext);
    await ext.start(tabId, 'follow');
    await following(ext);
    expect(await title(ext)).toBe(FOLLOW_TITLE);
    expect(await wheel(ext, page, { deltaY: 300 })).toBe('2');
    // The sheet jumps a long way at once, as it does when someone drags its scrollbar.
    await inFrame.evaluate(() => (window as any).sheetTo(3000));
    // First PelaShot says that it lost track. The sheet stays where it is, so half a second later
    // that view begins a new part: the count is back, on amber, and says that there is a gap.
    await until('the count to return', async () => (await badge(ext)) === '3', 8000);
    expect(await title(ext)).toBe(FOLLOW_GAP_TITLE);
    // (The button is told again at every picture, so each state is in the list many times over.)
    const states = (await shown()).filter((b, i, all) => b.text !== '…' && (i === 0 || b.text !== all[i - 1].text));
    expect(states.map((b) => b.text)).toEqual(['1', '2', '!', '3']);
    expect(states[2]).toEqual({ text: '!', colour: '#dc2626', title: FOLLOW_LOST_TITLE });
    expect(states[3]).toEqual({ text: '3', colour: '#b45309', title: FOLLOW_GAP_TITLE });
    expect(states[1]).toEqual({ text: '2', colour: '#452560', title: FOLLOW_TITLE });
    // Scrolled on from there, it goes on counting.
    expect(await wheel(ext, page, { deltaY: 300 })).toBe('4');
    expect(await title(ext)).toBe(FOLLOW_GAP_TITLE);
    await ext.start(tabId, 'visible');
    const shot = await ext.latest(t0);
    expect(shot.record.notice).toBe(GAP_NOTICE);
    // Two runs of rows, each in order, and between them a strip of nothing.
    const s = await info();
    const rows = marksAlong(shot, 7, true).seen;
    const from = 3000 / s.ROW, view = s.H - s.BAR - s.HEAD_H, seen = Math.floor(view / s.ROW);
    expect(rows).toEqual([...upTo(15 + seen), ...upTo(15 + seen).map((k) => k + from)]);
    // The part that scrolls is found to within a row, so the height is right to within one.
    expect(Math.abs(shot.height - (813 + 300 + 24 + view + 300))).toBeLessThanOrEqual(s.ROW);
  }, 120000);

  it('closes the gap when the sheet is scrolled back to where it had been', async () => {
    const { page, tabId, inFrame, info } = await openSheet(ext, 'rows=260');
    const s = await info();
    const t0 = Date.now();
    await ext.start(tabId, 'follow');
    await following(ext);
    await wheel(ext, page, { deltaY: 300 });
    await inFrame.evaluate(() => (window as any).sheetTo(3000));
    await until('the count to return', async () => (await badge(ext)) === '3', 8000);
    expect(await title(ext)).toBe(FOLLOW_GAP_TITLE);
    // Back up with the wheel, 15 rows at a time. The gap is still there on the way...
    for (let i = 0; i < 6; i++) await wheel(ext, page, { deltaY: -300 });
    expect((await info()).top).toBe(1200);
    expect([await badge(ext), await title(ext)]).toEqual(['9', FOLLOW_GAP_TITLE]);
    // ...and closes once the rows seen before the jump are on the screen again.
    await wheel(ext, page, { deltaY: -300 });
    await wheel(ext, page, { deltaY: -300 });
    expect((await info()).top).toBe(600);
    expect([await badge(ext), await title(ext)]).toEqual(['11', FOLLOW_TITLE]);
    expect(await ext.driver.evaluate(() => chrome.action.getBadgeBackgroundColor({}))).toEqual([69, 37, 96, 255]);
    await ext.start(tabId, 'visible');
    const shot = await ext.latest(t0);
    // One picture of everything from the first row to the furthest one seen, no gap, nothing twice.
    expect(shot.record.notice).toBeUndefined();
    expect([shot.width, shot.height]).toEqual([1280, 813 + 3000]);
    const rows = marksAlong(shot, 7, true);
    expect(rows.seen).toEqual(upTo(150 + Math.floor((s.H - s.BAR - s.HEAD_H) / s.ROW)));
    expect(new Set(rows.lengths)).toEqual(new Set([10]));
  }, 120000);

  it('ends by itself when another tab comes to the front, and keeps what it had', async () => {
    const { page, tabId } = await openSheet(ext, 'rows=120');
    const t0 = Date.now();
    await ext.start(tabId, 'follow');
    await following(ext);
    await wheel(ext, page, { deltaY: 300 });
    await wheel(ext, page, { deltaY: 300 });
    // Another tab of the same window comes to the front.
    const other = await ext.driver.evaluate(async (id: number, url: string) => (await chrome.tabs.create({ windowId: (await chrome.tabs.get(id)).windowId, url, active: true })).id!, tabId, `${server.url}/bands.html?n=3`);
    const shot = await ext.latest(t0);
    await ext.driver.evaluate(async (gone: number, back: number) => { await chrome.tabs.remove(gone); await chrome.tabs.update(back, { active: true }); }, other, tabId);
    await page.bringToFront();
    expect(shot.record.notice).toBe('Following ended when you switched to another tab.');
    expect(shot.height).toBe(813 + 600);
    expect(marksAlong(shot, 7, true).seen).toEqual(upTo(30 + 28));
    // No picture of the other tab got into it: that page is all bands of colour.
    expect(same(shot.px(400, 20), [24, 92, 55])).toBe(true);
    await until('the button to be itself again', async () => (await badge(ext)) === '' && /popup\.html$/.test(await menuOf(ext)));
  }, 120000);

  it('shows on its button that a click there ends it, and puts the button back after', async () => {
    const { page, tabId } = await openSheet(ext, 'rows=120');
    // What the button is told to show, as the centre and the rim of the picture it is given.
    await ext.inWorker(() => {
      const g = globalThis as any;
      g.shown = [];
      const real = chrome.action.setIcon.bind(chrome.action);
      (chrome.action as any).setIcon = (d: any) => {
        const pic = d.imageData?.[32];
        g.shown.push(pic ? { centre: Array.from(pic.data.slice((16 * 32 + 16) * 4, (16 * 32 + 16) * 4 + 4)), rim: Array.from(pic.data.slice((16 * 32 + 3) * 4, (16 * 32 + 3) * 4 + 4)), corner: pic.data[3], sizes: Object.keys(d.imageData) } : { path: d.path });
        return real(d);
      };
    });
    const t0 = Date.now();
    await ext.start(tabId, 'follow', { quiet: false });
    await following(ext);
    // A white square on red, in the three sizes a toolbar asks for, and round: its corners are clear.
    expect(await ext.inWorker(() => (globalThis as any).shown)).toEqual([{ centre: [255, 255, 255, 255], rim: [220, 38, 38, 255], corner: 0, sizes: ['16', '32', '48'] }]);
    // The click has to reach PelaShot, so the menu is out of the way for now.
    expect(await menuOf(ext)).toBe('');
    await wheel(ext, page, { deltaY: 300 });
    const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await ext.clickIcon(page);
    const editor = (await (await opened).page())!;
    const shot = await ext.latest(t0);
    expect([shot.record.mode, shot.height]).toEqual(['follow', 813 + 300]);
    expect(new URL(editor.url()).search).toBe(`?id=${shot.record.id}`);
    await editor.close();
    expect(await ext.inWorker(() => (globalThis as any).shown[1])).toEqual({ path: { 16: 'icons/icon16.png', 32: 'icons/icon32.png' } });
    expect(await menuOf(ext)).toMatch(/popup\.html$/);
    expect([await badge(ext), await title(ext)]).toEqual(['', 'PelaShot']);
  }, 120000);

  it('gives the visible area and says why when nothing was scrolled', async () => {
    const { tabId } = await openSheet(ext, 'rows=120');
    const t0 = Date.now();
    await ext.start(tabId, 'follow');
    await following(ext);
    await wait(1200);
    await ext.start(tabId, 'visible');
    const shot = await ext.latest(t0);
    expect([shot.width, shot.height]).toEqual([1280, 813]);
    expect(shot.record.notice).toBe('Nothing on the page moved while PelaShot was following, so this is the visible area. Scroll the page after you press Start, and press Done when you have reached the end.');
  }, 60000);

  it('is not started twice, and is not ended by its own start', async () => {
    const { page, tabId } = await openSheet(ext, 'rows=120');
    const t0 = Date.now();
    await ext.start(tabId, 'follow');
    await following(ext);
    await wheel(ext, page, { deltaY: 300 });
    // Asked to follow again while it follows: that is the same as saying "that is all".
    await ext.start(tabId, 'follow');
    const shot = await ext.latest(t0);
    expect(shot.height).toBe(813 + 300);
    await wait(1500);
    expect((await ext.captures(t0)).length).toBe(1);
    expect(await badge(ext)).toBe('');
  }, 60000);
});

describe('Full page on a page that scrolls in its own way', () => {
  let ext: Ext;
  beforeAll(async () => { ext = new Ext(); await ext.launch(); }, 60000);
  afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); expect(errors).toEqual([]); });

  it('says why it got no further than the screen, and what to use instead', async () => {
    const { tabId } = await openSheet(ext, 'rows=120');
    const framed = await ext.capture(tabId, 'full');
    expect([framed.width, framed.height]).toEqual([1280, 813]);
    expect(framed.record.notice).toBe(`Most of this page is shown inside a frame that does its own scrolling, so Full page could only take what is on the screen. ${FOLLOW_HINT}`);
    // The same sheet as a page of its own: no frame, but an app that draws what it shows.
    const { tabId: alone } = await openSheet(ext, 'rows=120', 'sheet-frame.html');
    const drawn = await ext.capture(alone, 'full');
    expect(drawn.record.notice).toBe(`This page is drawn by an app that does its own scrolling, so Full page could only take what is on the screen. ${FOLLOW_HINT}`);
    expect(FOLLOW_HINT).toBe('To get more than what is on the screen, choose Follow my scrolling in the menu and scroll the page yourself.');
  }, 60000);

  it('says nothing of the kind on a page that simply fits the window, or that scrolls as pages do', async () => {
    const short = await ext.open(`${server.url}/bands.html?n=3`);
    expect((await ext.capture(short.tabId, 'full')).record.notice).toBeUndefined();
    const long = await ext.open(`${server.url}/bands.html?n=12`);
    const shot = await ext.capture(long.tabId, 'full');
    expect(shot.height).toBeGreaterThan(2000);
    expect(shot.record.notice).toBeUndefined();
  }, 60000);
});

describe('following at a zoom where rows fall between screen pixels', () => {
  let ext: Ext;
  // 137.5%: a row of 20 px comes to 27.5 screen pixels, so rows are drawn 27 and 28 pixels high in turn.
  beforeAll(async () => { ext = new Ext(); await ext.launch(['--force-device-scale-factor=1.375']); }, 60000);
  afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); expect(errors).toEqual([]); });

  it('still joins every row once and in order', async () => {
    const { page, tabId, info } = await openSheet(ext, 'rows=100');
    const s = await info();
    expect(s.dpr).toBe(1.375);
    const t0 = Date.now();
    await ext.start(tabId, 'follow');
    await following(ext);
    // Five rows at a time: an odd number, after which half of the rows have moved a pixel further than the rest.
    await wheelToEnd(ext, page, info, 100);
    await ext.start(tabId, 'visible');
    const shot = await ext.latest(t0);
    expect(shot.record.notice).toBeUndefined();
    const rows = marksAlong(shot, Math.round(7 * s.dpr), true);
    expect(rows.seen).toEqual(upTo(100));
    // A mark is 14 screen pixels high. Where two pictures meet, a line may be doubled or missing.
    for (const h of rows.lengths) expect(Math.abs(h - 14)).toBeLessThanOrEqual(1);
    const view = await page.evaluate(() => innerHeight);
    expect(Math.abs(shot.height - Math.round((view + s.maxTop) * s.dpr))).toBeLessThanOrEqual(s.maxTop / 100 + 2);
  }, 120000);
});

describe('following through the menu of the build that ships', () => {
  let ext: Ext;
  beforeAll(async () => { ext = new Ext(); await ext.launch([], 'dist'); }, 60000);
  beforeEach(() => letGo(ext), 30000);
  afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); expect(errors).toEqual([]); });

  /** Opens the menu on the page in front and chooses Follow my scrolling. */
  async function choose(page: Page): Promise<Page> {
    const popup = await ext.openPopup(page);
    await popup.evaluate(() => [...document.querySelectorAll<HTMLButtonElement>('button.mode')].find((b) => b.querySelector('b')!.textContent === 'Follow my scrolling')!.click());
    await popup.waitForSelector('#follow:not([hidden])');
    return popup;
  }
  const shows = (popup: Page) => popup.evaluate(() => Object.fromEntries(['menu', 'follow-how', 'follow-status', 'follow-hint', 'follow-start', 'follow-done', 'follow-back'].map((id) => [id, !document.getElementById(id)!.hidden])));
  const said = (popup: Page) => popup.$eval('#follow-status', (e) => e.textContent);

  it('says how it works before it starts, and can be backed out of', async () => {
    const { page } = await openSheet(ext, 'rows=120');
    const t0 = Date.now();
    const popup = await choose(page);
    expect(await shows(popup)).toEqual({ menu: false, 'follow-how': true, 'follow-status': false, 'follow-hint': false, 'follow-start': true, 'follow-done': false, 'follow-back': true });
    expect(await popup.$eval('#follow-title', (e) => e.textContent)).toBe('Follow my scrolling');
    expect(await popup.$$eval('#follow-steps li', (els) => els.map((e) => e.textContent))).toEqual(FOLLOW_STEPS);
    expect(await popup.$eval('#follow-note', (e) => e.textContent)).toBe(FOLLOW_PANEL_NOTE);
    // It fits the menu as it is, with nothing to scroll to.
    expect(await popup.evaluate(() => document.documentElement.scrollHeight <= 600 && document.documentElement.scrollWidth <= window.innerWidth)).toBe(true);
    await popup.click('#follow-back');
    expect(await shows(popup)).toMatchObject({ menu: true });
    expect(await popup.$eval('#follow', (e) => (e as HTMLElement).hidden)).toBe(true);
    await wait(800);
    // Nothing has begun: no picture, the button as it was.
    expect(await ext.captures(t0)).toEqual([]);
    expect([await badge(ext), await menuOf(ext)]).toEqual(['', `chrome-extension://${ext.id}/popup.html`]);
    await popup.close();
  }, 60000);

  it('stays open as a panel that counts the pictures, and ends with its Done button', async () => {
    const { page, info } = await openSheet(ext, 'rows=120');
    const s = await info();
    const t0 = Date.now();
    const popup = await choose(page);
    await popup.click('#follow-start');
    await following(ext);
    await until('the panel to say so', async () => (await said(popup)) === 'Scroll the page now, about half a screen a second.');
    expect(await shows(popup)).toEqual({ menu: false, 'follow-how': false, 'follow-status': true, 'follow-hint': true, 'follow-start': false, 'follow-done': true, 'follow-back': false });
    expect(await popup.$eval('#follow-title', (e) => e.textContent)).toBe('Following your scrolling');
    expect(await popup.$eval('#follow-hint', (e) => e.textContent)).toBe('Press Done when you have reached the end.');
    expect(await popup.$eval('#follow-note', (e) => e.textContent)).toBe(FOLLOW_PANEL_NOTE);
    // Nothing in the panel has the keyboard, so a key meant for the page cannot end it by accident.
    expect(await popup.evaluate(() => document.activeElement === document.body)).toBe(true);
    await wheelToEnd(ext, page, info, 400);
    const kept = Number(await badge(ext));
    await until('the count in the panel', async () => (await said(popup)) === `${kept} pictures joined so far.`);
    const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await popup.click('#follow-done');
    const editor = (await (await opened).page())!;
    const shot = await ext.latest(t0);
    expect([shot.record.mode, shot.record.notice, shot.width, shot.height]).toEqual(['follow', undefined, 1280, 813 + s.maxTop]);
    expect(marksAlong(shot, 7, true).seen).toEqual(upTo(120));
    expect(new URL(editor.url()).search).toBe(`?id=${shot.record.id}`);
    // The panel goes away by itself, and the button opens the menu again.
    await until('the panel to close', async () => popup.isClosed());
    expect([await badge(ext), await menuOf(ext)]).toEqual(['', `chrome-extension://${ext.id}/popup.html`]);
    // History calls it by its name.
    await editor.goto(`chrome-extension://${ext.id}/history.html`);
    await editor.waitForSelector('.item');
    expect(await editor.$eval('.item', (e) => e.textContent)).toContain('Followed scrolling');
    await editor.close();
  }, 120000);

  it('says in the panel when it has lost track, and when the picture has a gap', async () => {
    const { page, inFrame, info } = await openSheet(ext, 'rows=400');
    const s = await info();
    const t0 = Date.now();
    const popup = await choose(page);
    await popup.click('#follow-start');
    await following(ext);
    await wheel(ext, page, { deltaY: 300 });
    // The sheet keeps jumping about, as it does while someone drags its scrollbar: no two pictures show the same place.
    let lost = false;
    for (let i = 0; i < 40 && !lost; i++) {
      await inFrame.evaluate((top) => (window as any).sheetTo(top), 1500 + ((i * 2600) % 5600));
      await wait(250);
      lost = (await said(popup)) === 'That was too fast to follow. Scroll back to where you were, or go on from here and the picture gets a gap.';
    }
    expect(lost).toBe(true);
    expect(await popup.$eval('#follow-status', (e) => e.className)).toBe('lost');
    // Back where it was, the count returns and nothing is amiss.
    await inFrame.evaluate(() => (window as any).sheetTo(300));
    await until('the count to return', async () => (await said(popup)) === '2 pictures joined so far.');
    expect(await popup.$eval('#follow-status', (e) => e.className)).toBe('');
    // A jump after which the sheet stays put: PelaShot goes on from there, and the panel says what that means.
    await inFrame.evaluate(() => (window as any).sheetTo(3000));
    await until('the panel to speak of the gap', async () => (await said(popup)) === '3 pictures so far, with a gap where the page moved too fast. Scroll back to before the gap to close it.');
    expect(await popup.$eval('#follow-status', (e) => e.className)).toBe('gap');
    await popup.click('#follow-done');
    const shot = await ext.latest(t0);
    expect(shot.record.notice).toBe(GAP_NOTICE);
    expect(Math.abs(shot.height - (813 + 300 + 24 + (s.H - s.BAR - s.HEAD_H)))).toBeLessThanOrEqual(s.ROW);
    await until('the editor', async () => (await ext.browser.pages()).some((p) => p.url().includes('/editor.html?id=')));
    for (const p of await ext.browser.pages()) if (p.url().includes('/editor.html?id=')) await p.close();
  }, 120000);

  it('goes on when the panel is closed, and ends with a click on the toolbar button', async () => {
    const { page } = await openSheet(ext, 'rows=120');
    const t0 = Date.now();
    const popup = await choose(page);
    await popup.click('#follow-start');
    await following(ext);
    await wheel(ext, page, { deltaY: 300 });
    // A click on the page closes a menu. PelaShot is still following after it.
    await popup.close();
    await page.bringToFront();
    expect(await wheel(ext, page, { deltaY: 300 })).toBe('3');
    expect(await ext.captures(t0)).toEqual([]);
    const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await ext.clickIcon(page);
    const editor = (await (await opened).page())!;
    const shot = await ext.latest(t0);
    expect([shot.record.notice, shot.height]).toEqual([undefined, 813 + 600]);
    expect(marksAlong(shot, 7, true).seen).toEqual(upTo(30 + 28));
    await editor.close();
    expect([await badge(ext), await menuOf(ext)]).toEqual(['', `chrome-extension://${ext.id}/popup.html`]);
  }, 120000);

  it('follows a PDF in the browser\'s viewer, where nothing else gets past the first screen', async () => {
    const { page } = await ext.open(`${server.url}/marks.pdf`);
    await wait(1200);
    await page.mouse.move(640, 480);
    const t0 = Date.now();
    const popup = await choose(page);
    await popup.click('#follow-start');
    await following(ext);
    for (let i = 0; i < 6; i++) await wheel(ext, page, { deltaY: 300 });
    const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await popup.click('#follow-done');
    const shot = await ext.latest(t0);
    await (await (await opened).page())!.close();
    expect([shot.record.mode, shot.record.notice, shot.width, shot.height]).toEqual(['follow', undefined, 1280, 813 + 1800]);
    // The viewer's toolbar is at the top once: further down there is paper and print where it would be.
    const toolbar = shot.px(640, 20);
    let like = 0;
    for (let y = 60; y < shot.height; y += 7) if (same(shot.px(640, y), toolbar, 0)) like++;
    expect(like).toBe(0);
  }, 120000);

  it('follows one of the browser\'s own pages, on which no script may run', async () => {
    const { page } = await ext.open('chrome://credits/');
    await wait(800);
    await page.mouse.move(640, 480);
    const t0 = Date.now();
    const popup = await choose(page);
    await popup.click('#follow-start');
    await following(ext);
    for (let i = 0; i < 4; i++) await wheel(ext, page, { deltaY: 300 });
    const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id='), { timeout: 30000 });
    await popup.click('#follow-done');
    const shot = await ext.latest(t0);
    await (await (await opened).page())!.close();
    expect([shot.record.mode, shot.record.notice, shot.width, shot.height]).toEqual(['follow', undefined, 1280, 813 + 1200]);
  }, 120000);

  it('is not offered where the browser lets nothing be captured at all', async () => {
    const { page } = await ext.open('about:blank');
    const popup = await ext.openPopup(page);
    expect(await popup.$$eval('button.mode', (els) => els.filter((b) => !(b as HTMLButtonElement).disabled).map((b) => b.querySelector('b')!.textContent))).toEqual(['All tabs in this window']);
    expect(await popup.$eval('#note', (e) => e.textContent)).toBe('The browser does not let extensions capture this page at all.');
    await popup.close();
  }, 60000);

  it('says why in the panel when the browser refuses the page after all', async () => {
    // A page can turn into one the browser keeps to itself between the menu opening and Start:
    // here the tab is taken to a blank page while the menu explains how following works.
    const { page } = await openSheet(ext, 'rows=120');
    const t0 = Date.now();
    const popup = await choose(page);
    await page.goto('about:blank');
    await popup.click('#follow-start');
    await until('the panel to say so', async () => (await said(popup)) === 'The browser does not let extensions capture this page at all.');
    expect(await shows(popup)).toMatchObject({ 'follow-done': false, 'follow-hint': false, 'follow-back': true });
    expect(await ext.captures(t0)).toEqual([]);
    expect(await menuOf(ext)).toBe(`chrome-extension://${ext.id}/popup.html`);
    await popup.close();
  }, 60000);

  it('never talks to the network', async () => {
    expect(ext.requests).toEqual([]);
  });
});
