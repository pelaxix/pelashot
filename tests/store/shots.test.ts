// Makes the pictures for the Chrome Web Store listing from the extension itself. It loads the
// build that ships, uses it the way a person does (toolbar button, menu, a pick on the page) on a
// made-up web page, photographs the real menu, picker, editor and History, and sets each picture
// under a caption. The promo tiles are drawn from the icon and the colours of the extension.
//
//   npm run store        writes store/out/*.png
//
// Sizes are the store's: screenshots 1280 x 800, small tile 440 x 280, marquee 1400 x 560, all
// without an alpha channel.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Ext } from '../e2e/harness';

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'store/out');
// The made-up site is served from this computer. A name that ends in .localhost never leaves it:
// the browser looks such names up in itself and keeps them away from any proxy.
let DEMO = '';
const W = 1280, H = 800, BAND = 96, VIEW = H - BAND;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const b64 = (file: string) => readFileSync(path.join(ROOT, file)).toString('base64');
const png = (data: Uint8Array | Buffer | string) => `data:image/png;base64,${typeof data === 'string' ? data : Buffer.from(data).toString('base64')}`;

let ext: Ext;
let page: Page;
let site: http.Server;
/** The pictures taken along the way, by name, for the compositions at the end. */
const taken: Record<string, string> = {};
let fullSize = { w: 0, h: 0 };
let menuSize = { w: 0, h: 0 };

beforeAll(async () => {
  mkdirSync(OUT, { recursive: true });
  const html = readFileSync(path.join(ROOT, 'store/demo.html'));
  site = http.createServer((req, res) => {
    if (req.url?.startsWith('/favicon')) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
  });
  // Port 80 gives an address without a number in it, which reads better in the pictures. Where
  // that port cannot be used, any free one does.
  const port = await new Promise<number>((resolve) => {
    site.once('error', () => site.listen(0, '127.0.0.1', () => resolve((site.address() as { port: number }).port)));
    site.listen(80, '127.0.0.1', () => resolve(80));
  });
  DEMO = `http://herbshelf.localhost${port === 80 ? '' : `:${port}`}/windowsill-herbs`;
  ext = new Ext();
  await ext.launch([], 'dist');
  page = (await ext.open('about:blank')).page;
}, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); site?.close(); expect(errors).toEqual([]); });

// ---------- helpers ----------

const ICON = `<svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><rect width="16" height="16" rx="3.4" fill="#452560"/>
  <g fill="#f8df8d"><path id="c" d="M3 3h3.5v1.5h-2v2H3z"/><use href="#c" transform="matrix(-1 0 0 1 16 0)"/><use href="#c" transform="matrix(1 0 0 -1 0 16)"/><use href="#c" transform="matrix(-1 0 0 -1 16 16)"/></g>
  <circle cx="8" cy="8" r="1.75" fill="#fbfae6"/></svg>`;

const FONT = `@font-face{font-family:"Nunito";font-weight:200 1000;src:url(data:font/woff2;base64,${b64('dist/fonts/nunito-latin.woff2')}) format("woff2")}`;

/** Renders a page of our own making at an exact size and saves it as a PNG without an alpha channel. */
async function render(name: string, width: number, height: number, css: string, body: string): Promise<void> {
  const p = await ext.browser.newPage();
  try {
    await p.setViewport({ width, height, deviceScaleFactor: 1 });
    await p.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${FONT}
      *{box-sizing:border-box}html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden}
      body{font-family:"Nunito",sans-serif;color:#452560;background:#fbfae6;position:relative}${css}</style></head><body>${body}</body></html>`, { waitUntil: 'load' });
    await p.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
    const shot = PNG.sync.read(Buffer.from(await p.screenshot({ type: 'png' })));
    expect([shot.width, shot.height], name).toEqual([width, height]);
    writeFileSync(path.join(OUT, `${name}.png`), PNG.sync.write(shot, { colorType: 2, inputHasAlpha: true }));
  } finally { await p.close(); }
}

/** A store screenshot: the caption band of the extension's own pages, and under it what `body` shows in 1280 x 704. */
function screenshot(name: string, caption: string, body: string, css = ''): Promise<void> {
  return render(name, W, H, `
    .band{position:absolute;left:0;top:0;width:${W}px;height:${BAND}px;background:#f8df8d;display:flex;align-items:center;gap:20px;padding:0 44px}
    .band svg{width:54px;height:54px;flex:none}.band span{font-size:42px;font-weight:900;letter-spacing:.2px;white-space:nowrap}
    .view{position:absolute;left:0;top:${BAND}px;width:${W}px;height:${VIEW}px;overflow:hidden}${css}`,
  `<div class="band">${ICON}<span>${caption}</span></div><div class="view">${body}</div>`);
}

/** Opens the menu with a real click on the toolbar button and chooses its nth entry. */
async function choose(nth: number): Promise<void> {
  await page.bringToFront();
  const popup = await ext.openPopup(page);
  await popup.click(`button.mode:nth-of-type(${nth})`);
}

/** Runs a capture that opens the editor, and returns the editor's tab. */
async function captured(start: () => Promise<void>): Promise<{ editor: Page; id: string }> {
  const t0 = Date.now();
  const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id=') && !t.url().includes('undefined'), { timeout: 90000 });
  await start();
  const shot = await ext.latest(t0, 90000);
  const editor = (await (await opened).page())!;
  await editor.waitForFunction('window.pelashotEditor');
  return { editor, id: shot.record.id };
}

/** Where things are on the demo page, in the coordinates of a full page capture (which is taken with the scrollbar hidden). */
function places(): Promise<Record<string, { x: number; y: number; w: number; h: number }>> {
  return page.evaluate(() => {
    document.documentElement.style.scrollbarWidth = 'none';
    const box = (sel: string) => { const r = document.querySelector(sel)!.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; };
    const out = { cta: box('header.site .cta'), h1: box('h1'), lead: box('.hero p.lead'), art: box('#heroArt'), name: box('.byline b'), avatar: box('.byline .avatar') };
    document.documentElement.style.scrollbarWidth = '';
    return out;
  });
}

/** What the tab shows right now, cut to the height of a store picture. The cut is given in the page's own measure, so it starts where the page is scrolled to. */
async function seen(): Promise<string> {
  const at = await page.evaluate(() => ({ x: scrollX, y: scrollY }));
  return png(await page.screenshot({ type: 'png', captureBeyondViewport: false, clip: { x: at.x, y: at.y, width: W, height: VIEW } }));
}

// ---------- the pictures ----------

describe('store pictures', () => {
  it('takes the menu over a page', async () => {
    await ext.open(DEMO);
    await wait(400);
    taken.page = await seen();
    // The menu is small, so it is photographed in a browser that draws everything with twice the
    // pixels, as a high resolution screen does, and shown a little larger than life, still sharp.
    const fine = new Ext();
    // A browser without a window takes its screen to be 800 x 600 real pixels, and a menu is cut to
    // what fits on the screen. So the screen is described too, large enough for the whole menu.
    await fine.launch(['--force-device-scale-factor=2', '--screen-info={2560x1800 devicePixelRatio=2}'], 'dist');
    try {
      const opened = await fine.open(DEMO);
      const popup = await fine.openPopup(opened.page);
      await wait(400);
      const shot = Buffer.from(await popup.screenshot({ type: 'png' }));
      const size = PNG.sync.read(shot);
      menuSize = { w: size.width / 2, h: size.height / 2 };
      // All of the menu, with no scrollbar.
      expect(await popup.evaluate(() => document.documentElement.scrollHeight <= innerHeight)).toBe(true);
      taken.menu = png(shot);
      await popup.close();
      expect(fine.takeErrors()).toEqual([]);
    } finally { await fine.close(); }
  }, 60000);

  it('captures the full page and marks it up in the editor', async () => {
    await ext.open(DEMO);
    const at = await places();
    const { editor } = await captured(() => choose(1));
    await editor.setViewport({ width: W, height: VIEW, deviceScaleFactor: 1 });
    await editor.reload({ waitUntil: 'load' });
    await editor.waitForFunction('window.pelashotEditor');
    await wait(500);
    const dims = await editor.$eval('#dims', (e) => e.textContent ?? '');
    const m = /(\d+) × (\d+)/.exec(dims)!;
    fullSize = { w: Number(m[1]), h: Number(m[2]) };
    // The capture as it is saved, for the picture that shows a whole page.
    taken.full = png((await editor.evaluate(() => (window as any).pelashotEditor.exportBase64('png')))[0]);

    const screen = (x: number, y: number) => editor.evaluate((x, y) => (window as any).pelashotEditor.toScreen(x, y), x, y) as Promise<{ x: number; y: number }>;
    const drag = async (x0: number, y0: number, x1: number, y1: number) => {
      const a = await screen(x0, y0), b = await screen(x1, y1);
      await editor.mouse.move(a.x, a.y); await editor.mouse.down();
      await editor.mouse.move((a.x + b.x) / 2, (a.y + b.y) / 2, { steps: 6 }); await editor.mouse.move(b.x, b.y, { steps: 6 });
      await editor.mouse.up();
    };
    const click = async (x: number, y: number) => { const p = await screen(x, y); await editor.mouse.click(p.x, p.y); };

    // A highlighter over the promise in the opening lines.
    await editor.keyboard.press('h');
    await drag(at.lead.x + 2, at.lead.y + 15, at.lead.x + Math.min(at.lead.w, 470), at.lead.y + 15);
    // A box around the drawing.
    await editor.keyboard.press('r');
    await drag(at.art.x - 8, at.art.y - 4, at.art.x + at.art.w + 8, at.art.y + at.art.h + 8);
    // A note in the empty strip under the header, and an arrow from it to the button up there.
    const noteTop = at.cta.y + at.cta.h + 10;
    await editor.keyboard.press('t');
    await click(at.cta.x - 420, noteTop);
    await editor.waitForSelector('#textedit');
    await editor.keyboard.type('Make this stand out');
    await editor.keyboard.down('Control'); await editor.keyboard.press('Enter'); await editor.keyboard.up('Control');
    await editor.keyboard.press('a');
    await drag(at.cta.x - 150, noteTop + 18, at.cta.x + 2, at.cta.y + at.cta.h + 4);
    // The writer's name is blurred.
    await editor.keyboard.press('b');
    await drag(at.name.x - 6, at.name.y - 4, at.name.x + at.name.w + 8, at.name.y + at.name.h + 4);
    // Numbered steps beside the three things marked.
    await editor.keyboard.press('n');
    await click(at.lead.x - 26, at.lead.y + 15);
    await click(at.art.x - 8, at.art.y - 4);
    await click(at.avatar.x - 26, at.avatar.y + at.avatar.h / 2);
    await editor.keyboard.press('v');
    await editor.keyboard.press('Escape');
    await editor.mouse.move(W - 60, VIEW - 30);
    await wait(700);
    expect(await editor.evaluate(() => (window as any).pelashotEditor.edits.items.map((i: any) => i.type))).toEqual(['highlighter', 'rect', 'text', 'arrow', 'blur', 'step', 'step', 'step']);
    taken.editor = png(await editor.screenshot({ type: 'png' }));
    await editor.close();
  }, 120000);

  it('shows the element picker on a part of the page', async () => {
    await ext.open(DEMO);
    await page.evaluate(() => { document.getElementById('herbs')!.scrollIntoView({ block: 'start', behavior: 'instant' }); window.scrollBy({ top: -86, behavior: 'instant' }); });
    await wait(300);
    const card = await page.evaluate(() => { const r = document.querySelectorAll('.card')[1].getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height * 0.55 }; });
    await choose(4);
    await page.bringToFront();
    await page.waitForSelector('[data-pelashot-ui]');
    await page.mouse.move(card.x - 40, card.y - 30, { steps: 4 });
    await page.mouse.move(card.x, card.y, { steps: 4 });
    // From the picture inside the card up to the card itself.
    for (let i = 0; i < 6; i++) {
      const label = await ext.uiText(page);
      if (/^div\.card\b/.test(label)) break;
      await page.keyboard.press('ArrowUp');
      await wait(150);
    }
    expect(await ext.uiText(page)).toMatch(/^div\.card\s/);
    await wait(300);
    taken.picker = await seen();
    // And the click that takes it, for the history further on.
    const { editor } = await captured(() => page.mouse.click(card.x, card.y));
    await editor.close();
  }, 120000);

  it('fills the history with a few more captures and photographs it', async () => {
    // A region of one article, and the full page and the visible area of two others.
    await ext.open(`${DEMO}?page=salad`);
    await page.evaluate(() => document.querySelector('table')!.scrollIntoView({ block: 'center', behavior: 'instant' }));
    await wait(300);
    const table = await page.evaluate(() => { const r = document.querySelector('table')!.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    let made = await captured(async () => {
      await choose(3);
      await page.bringToFront();
      await page.waitForSelector('[data-pelashot-ui]');
      await page.mouse.move(table.x - 12, table.y - 60); await page.mouse.down();
      await page.mouse.move(table.x + table.w / 2, table.y + table.h / 2, { steps: 6 });
      await page.mouse.move(table.x + table.w + 12, table.y + table.h + 14, { steps: 6 });
      await page.mouse.up();
    });
    await made.editor.close();
    await ext.open(`${DEMO}?page=salad`);
    made = await captured(() => choose(1));
    await made.editor.close();
    await ext.open(`${DEMO}?page=balcony`);
    made = await captured(() => choose(2));
    await made.editor.close();
    await ext.open(`${DEMO}?page=balcony`);
    made = await captured(() => choose(1));
    await made.editor.close();

    const history = await ext.browser.newPage();
    await history.setViewport({ width: W, height: VIEW, deviceScaleFactor: 1 });
    await history.goto(`chrome-extension://${ext.id}/history.html`);
    await history.waitForSelector('#grid .thumb');
    await wait(800);
    taken.history = png(await history.screenshot({ type: 'png' }));
    await history.close();
  }, 240000);

  it('sets each picture under its caption', async () => {
    const img = (name: string, style = '') => `<img src="${taken[name]}" style="${style}">`;

    // The menu a little larger than life, as far as the picture's height allows.
    const zoom = Math.min(1.2, (VIEW - 56) / menuSize.h);
    await screenshot('screenshot-1-menu', 'Capture a whole page, a region or one element',
      `${img('page', 'display:block')}<div class="menu">${img('menu', `display:block;width:${Math.round(menuSize.w * zoom)}px;height:${Math.round(menuSize.h * zoom)}px`)}</div>`,
      '.menu{position:absolute;right:34px;top:14px;border-radius:12px;overflow:hidden;box-shadow:0 22px 60px rgba(35,20,50,.45),0 0 0 1px rgba(69,37,96,.25)}');

    // What fits on the screen beside the whole page, both to scale.
    const tall = Math.min(VIEW - 96, 600), scale = tall / fullSize.h, wide = Math.round(fullSize.w * scale);
    const seenW = 660, seenH = Math.round((seenW * VIEW) / W);
    await screenshot('screenshot-2-full-page', 'The whole page in one picture, however long',
      `<div class="stage">
        <div class="col"><div class="frame">${img('page', `display:block;width:${seenW}px;height:${seenH}px`)}</div><div class="label">What fits on your screen<small>${W.toLocaleString('en-US')} × ${VIEW} px</small></div></div>
        <svg class="go" viewBox="0 0 90 40"><path d="M6 20h70M58 6l20 14-20 14" fill="none" stroke="#452560" stroke-width="7" stroke-linecap="round" stroke-linejoin="round"/></svg>
        <div class="col"><div class="frame">${img('full', `display:block;width:${wide}px;height:${tall}px`)}</div><div class="label">What PelaShot saves<small>${fullSize.w.toLocaleString('en-US')} × ${fullSize.h.toLocaleString('en-US')} px</small></div></div>
      </div>`,
      `.view{background:#e2f1df}.stage{height:100%;display:flex;align-items:center;justify-content:center;gap:44px}
       .col{display:flex;flex-direction:column;align-items:center;gap:16px}.frame{border-radius:10px;overflow:hidden;box-shadow:0 14px 40px rgba(69,37,96,.3),0 0 0 1px rgba(69,37,96,.3)}
       .label{font-size:23px;font-weight:800;white-space:nowrap;text-align:center;line-height:1.25}.label small{display:block;font-size:17px;font-weight:700;color:#5e5136}.go{width:90px;height:40px;flex:none}`);

    await screenshot('screenshot-3-editor', 'Mark it up, then save an image or a searchable PDF', img('editor', 'display:block'));
    await screenshot('screenshot-4-element', 'Point at any part of a page to capture just that', img('picker', 'display:block'));
    await screenshot('screenshot-5-history', 'Private by design: nothing leaves your browser', img('history', 'display:block'));
  }, 120000);

  it('draws the promo tiles', async () => {
    // A sheet of paper with a few lines on it and the corners of a viewfinder around it: a page being captured.
    const sheet = (w: number, h: number) => {
      const line = (y: number, len: number, fill = '#d4ebd0') => `<rect x="${w * 0.14}" y="${y}" width="${len}" height="${h * 0.035}" rx="${h * 0.0175}" fill="${fill}"/>`;
      const k = Math.min(w, h) * 0.16, t = k * 0.34, o = k * 0.36;
      const corner = `<path d="M0 0h${k}v${t}H${t}v${k - t}H0z" fill="#f8df8d"/>`;
      return `<svg viewBox="${-o} ${-o} ${w + 2 * o} ${h + 2 * o}" width="${w + 2 * o}" height="${h + 2 * o}" xmlns="http://www.w3.org/2000/svg">
        <rect width="${w}" height="${h}" rx="${w * 0.06}" fill="#fbfae6"/>
        <rect x="${w * 0.14}" y="${h * 0.1}" width="${w * 0.72}" height="${h * 0.2}" rx="${w * 0.04}" fill="#f8df8d"/>
        ${line(h * 0.38, w * 0.72, '#452560')}${line(h * 0.47, w * 0.6)}${line(h * 0.56, w * 0.68)}${line(h * 0.65, w * 0.44)}${line(h * 0.77, w * 0.64)}${line(h * 0.86, w * 0.5)}
        <g transform="translate(${-o} ${-o})">${corner}</g><g transform="translate(${w + o} ${-o}) scale(-1 1)">${corner}</g>
        <g transform="translate(${-o} ${h + o}) scale(1 -1)">${corner}</g><g transform="translate(${w + o} ${h + o}) scale(-1 -1)">${corner}</g></svg>`;
    };
    await render('promo-small-440x280', 440, 280, `
      body{background:#f8df8d}.blob{position:absolute;right:-70px;top:-70px;width:256px;height:420px;border-radius:0 0 0 150px;background:#452560}
      .sheet{position:absolute;right:24px;top:30px;transform:rotate(5deg)}
      .mark{position:absolute;left:30px;top:50px;width:84px;height:84px}.mark svg{width:100%;height:100%}
      .name{position:absolute;left:28px;top:148px;font-size:46px;font-weight:900;letter-spacing:.2px;line-height:1}
      .say{position:absolute;left:30px;top:206px;font-size:18px;font-weight:800;color:#5e5136}`,
    `<div class="blob"></div><div class="sheet">${sheet(112, 156)}</div><div class="mark">${ICON}</div><div class="name">PelaShot</div><div class="say">Full page screenshots</div>`);

    await render('promo-marquee-1400x560', 1400, 560, `
      body{background:#f8df8d}.blob{position:absolute;right:-120px;top:-140px;width:760px;height:860px;border-radius:0 0 0 400px;background:#452560}
      .sheet{position:absolute;top:64px}.s1{right:356px;transform:rotate(-6deg)}.s2{right:84px;top:150px;transform:rotate(7deg)}
      .mark{position:absolute;left:96px;top:118px;width:128px;height:128px}.mark svg{width:100%;height:100%}
      .name{position:absolute;left:92px;top:268px;font-size:112px;font-weight:900;letter-spacing:.5px;line-height:1}
      .say{position:absolute;left:98px;top:398px;font-size:33px;font-weight:800;color:#5e5136}`,
    `<div class="blob"></div><div class="sheet s1">${sheet(232, 324)}</div><div class="sheet s2">${sheet(180, 252)}</div><div class="mark">${ICON}</div><div class="name">PelaShot</div><div class="say">Full page screenshots, free and private</div>`);
  }, 60000);
});
