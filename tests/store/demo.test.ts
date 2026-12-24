// Films a short demo of the real extension for the README and launch posts: a long page, the menu,
// the full page capture as it scrolls, the whole result, and marking it up in the editor.
//
//   npx vitest run tests/store/demo.test.ts
//
// Writes store/demo/frames/*.jpg (10 a second, 1280 x 704) and store/demo/scenes.json (which
// caption goes over which frames). scripts/demo-gif.sh turns those into the GIF and MP4.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { PNG } from 'pngjs';
import type { CDPSession, Page } from 'puppeteer-core';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Ext } from '../e2e/harness';

const ROOT = path.resolve(__dirname, '../..');
const OUT = path.join(ROOT, 'store/demo');
const FRAMES = path.join(OUT, 'frames');
const W = 1280, H = 800, BAND = 96, VIEW = H - BAND, FPS = 10;
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
const b64 = (file: string) => readFileSync(path.join(ROOT, file)).toString('base64');

let DEMO = '';
let ext: Ext;
let page: Page;
let site: http.Server;
let n = 0;
const scenes: { caption: string; from: number; to: number }[] = [];

const ICON = `<svg viewBox="0 0 16 16" xmlns="http://www.w3.org/2000/svg"><rect width="16" height="16" rx="3.4" fill="#452560"/>
  <g fill="#f8df8d"><path id="c" d="M3 3h3.5v1.5h-2v2H3z"/><use href="#c" transform="matrix(-1 0 0 1 16 0)"/><use href="#c" transform="matrix(1 0 0 -1 0 16)"/><use href="#c" transform="matrix(-1 0 0 -1 16 16)"/></g>
  <circle cx="8" cy="8" r="1.75" fill="#fbfae6"/></svg>`;
const FONT = () => `@font-face{font-family:"Nunito";font-weight:200 1000;src:url(data:font/woff2;base64,${b64('dist/fonts/nunito-latin.woff2')}) format("woff2")}`;

beforeAll(async () => {
  rmSync(OUT, { recursive: true, force: true });
  mkdirSync(FRAMES, { recursive: true });
  const html = readFileSync(path.join(ROOT, 'store/demo.html'));
  site = http.createServer((req, res) => {
    if (req.url?.startsWith('/favicon')) { res.writeHead(404); res.end(); return; }
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' });
    res.end(html);
  });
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

/** Renders HTML of our own at 1280 x 704 and returns it as a JPEG. */
async function render(css: string, body: string, width = W, height = VIEW): Promise<Buffer> {
  const p = await ext.browser.newPage();
  try {
    await p.setViewport({ width, height, deviceScaleFactor: 1 });
    await p.setContent(`<!doctype html><html><head><meta charset="utf-8"><style>${FONT()}
      *{box-sizing:border-box}html,body{margin:0;width:${width}px;height:${height}px;overflow:hidden}
      body{font-family:"Nunito",sans-serif;color:#452560;background:#fbfae6;position:relative}${css}</style></head><body>${body}</body></html>`, { waitUntil: 'load' });
    await p.evaluate(async () => { await document.fonts.ready; await Promise.all([...document.images].map((i) => i.decode().catch(() => {}))); });
    return Buffer.from(await p.screenshot({ type: 'jpeg', quality: 92 }));
  } finally { await p.close(); }
}

/** Adds a still for `seconds`. */
function hold(jpeg: Buffer, seconds: number): void {
  for (let i = 0; i < Math.round(seconds * FPS); i++) writeFileSync(path.join(FRAMES, `${String(n++).padStart(5, '0')}.jpg`), jpeg);
}

/** Starts a caption over the frames from here on. */
function caption(text: string): void {
  if (scenes.length) scenes[scenes.length - 1].to = n - 1;
  scenes.push({ caption: text, from: n, to: n });
}

/** Films a page while `act` runs, resampled to FPS, cut to the top 1280 x 704. */
async function film(target: Page, act: () => Promise<void>, tail = 0.6): Promise<void> {
  const s: CDPSession = await target.createCDPSession();
  const got: { t: number; data: string }[] = [];
  s.on('Page.screencastFrame', (e: any) => {
    got.push({ t: Date.now(), data: e.data });
    s.send('Page.screencastFrameAck', { sessionId: e.sessionId }).catch(() => {});
  });
  await s.send('Page.startScreencast', { format: 'jpeg', quality: 90, maxWidth: W, maxHeight: 2000, everyNthFrame: 1 });
  await wait(300);
  const t0 = Date.now();
  await act();
  await wait(tail * 1000);
  const t1 = Date.now();
  await s.send('Page.stopScreencast');
  await s.detach();
  expect(got.length).toBeGreaterThan(0);
  // One frame per tick: the latest screencast frame at that moment.
  const cache = new Map<string, Buffer>();
  for (let t = t0; t <= t1; t += 1000 / FPS) {
    let f = got[0];
    for (const g of got) if (g.t <= t) f = g;
    let jpg = cache.get(f.data);
    if (!jpg) {
      jpg = await render('', `<img src="data:image/jpeg;base64,${f.data}" style="display:block;width:${W}px">`);
      cache.set(f.data, jpg);
    }
    writeFileSync(path.join(FRAMES, `${String(n++).padStart(5, '0')}.jpg`), jpg);
  }
}

describe('demo', () => {
  it('films the demo', async () => {
    await ext.open(DEMO);
    await wait(500);
    const pageShot = Buffer.from(await page.screenshot({ type: 'png', captureBeyondViewport: false, clip: { x: 0, y: 0, width: W, height: VIEW } })).toString('base64');

    // 1. The page.
    caption('A long page you want in one picture');
    hold(await render('', `<img src="data:image/png;base64,${pageShot}" style="display:block">`), 1.4);

    // 2. The real menu, photographed at 2x, over the page, with the Full page button marked.
    const fine = new Ext();
    await fine.launch(['--force-device-scale-factor=2', '--screen-info={2560x1800 devicePixelRatio=2}'], 'dist');
    let menu = '', mw = 0, mh = 0, btn = { x: 0, y: 0, w: 0, h: 0 };
    try {
      const opened = await fine.open(DEMO);
      const popup = await fine.openPopup(opened.page);
      await wait(400);
      const shot = Buffer.from(await popup.screenshot({ type: 'png' }));
      const size = PNG.sync.read(shot);
      mw = size.width / 2; mh = size.height / 2;
      btn = await popup.$eval('button.mode:nth-of-type(1)', (b) => { const r = b.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
      menu = shot.toString('base64');
      await popup.close();
    } finally { await fine.close(); }
    const zoom = Math.min(1.2, (VIEW - 56) / mh);
    const menuAt = (ring: boolean) => render(
      `.menu{position:absolute;right:34px;top:14px;border-radius:12px;overflow:hidden;box-shadow:0 22px 60px rgba(35,20,50,.45),0 0 0 1px rgba(69,37,96,.25)}
       .ring{position:absolute;border:4px solid #e2457a;border-radius:12px;box-shadow:0 0 0 4px rgba(255,255,255,.7)}`,
      `<img src="data:image/png;base64,${pageShot}" style="display:block">
       <div class="menu"><img src="data:image/png;base64,${menu}" style="display:block;width:${Math.round(mw * zoom)}px;height:${Math.round(mh * zoom)}px">
       ${ring ? `<div class="ring" style="left:${btn.x * zoom - 4}px;top:${btn.y * zoom - 4}px;width:${btn.w * zoom + 8}px;height:${btn.h * zoom + 8}px"></div>` : ''}</div>`);
    caption('Click PelaShot and pick Full page');
    hold(await menuAt(false), 0.8);
    hold(await menuAt(true), 1.4);

    // 3. The capture, as it scrolls the real page.
    caption('It scrolls the page and stitches it together');
    const t0 = Date.now();
    const opened = ext.browser.waitForTarget((t) => t.url().includes('/editor.html?id=') && !t.url().includes('undefined'), { timeout: 90000 });
    await film(page, async () => {
      await page.bringToFront();
      const popup = await ext.openPopup(page);
      await popup.click('button.mode:nth-of-type(1)');
      await ext.latest(t0, 90000);
    }, 0.2);
    const editor = (await (await opened).page())!;
    await editor.waitForFunction('window.pelashotEditor');
    await editor.setViewport({ width: W, height: VIEW, deviceScaleFactor: 1 });
    await editor.reload({ waitUntil: 'load' });
    await editor.waitForFunction('window.pelashotEditor');
    await wait(500);
    const dims = /(\d+) × (\d+)/.exec(await editor.$eval('#dims', (e) => e.textContent ?? ''))!;
    const full = (await editor.evaluate(() => (window as any).pelashotEditor.exportBase64('png')))[0];

    // 4. The whole result.
    const fw = Number(dims[1]), fh = Number(dims[2]);
    const tall = VIEW - 60, wide = Math.round((fw * tall) / fh);
    caption('The whole page in one picture');
    hold(await render(
      `body{background:#e2f1df}.stage{height:100%;display:flex;align-items:center;justify-content:center;gap:48px}
       .frame{border-radius:10px;overflow:hidden;box-shadow:0 14px 40px rgba(69,37,96,.3),0 0 0 1px rgba(69,37,96,.3)}
       .label{font-size:40px;font-weight:900;line-height:1.2}.label small{display:block;font-size:24px;font-weight:700;color:#5e5136;margin-top:8px}`,
      `<div class="stage"><div class="frame"><img src="data:image/png;base64,${full}" style="display:block;width:${wide}px;height:${tall}px"></div>
       <div class="label">${fw.toLocaleString('en-US')} × ${fh.toLocaleString('en-US')} px<small>Saved as PNG, JPEG, WebP<br>or a searchable PDF</small></div></div>`), 2.2);

    // 5. Marking it up in the editor.
    const at = await page.evaluate(() => {
      document.documentElement.style.scrollbarWidth = 'none';
      const box = (sel: string) => { const r = document.querySelector(sel)!.getBoundingClientRect(); return { x: r.left + scrollX, y: r.top + scrollY, w: r.width, h: r.height }; };
      const out = { cta: box('header.site .cta'), lead: box('.hero p.lead'), art: box('#heroArt'), name: box('.byline b') };
      document.documentElement.style.scrollbarWidth = '';
      return out;
    });
    const screen = (x: number, y: number) => editor.evaluate((x, y) => (window as any).pelashotEditor.toScreen(x, y), x, y) as Promise<{ x: number; y: number }>;
    const drag = async (x0: number, y0: number, x1: number, y1: number) => {
      const a = await screen(x0, y0), b = await screen(x1, y1);
      await editor.mouse.move(a.x, a.y); await editor.mouse.down();
      await editor.mouse.move(b.x, b.y, { steps: 14 });
      await editor.mouse.up();
      await wait(350);
    };
    const click = async (x: number, y: number) => { const p = await screen(x, y); await editor.mouse.click(p.x, p.y); };
    caption('Mark it up and blur anything private');
    await editor.bringToFront();
    await film(editor, async () => {
      await wait(400);
      await editor.keyboard.press('h');
      await drag(at.lead.x + 2, at.lead.y + 15, at.lead.x + Math.min(at.lead.w, 470), at.lead.y + 15);
      await editor.keyboard.press('r');
      await drag(at.art.x - 8, at.art.y - 4, at.art.x + at.art.w + 8, at.art.y + at.art.h + 8);
      const noteTop = at.cta.y + at.cta.h + 10;
      await editor.keyboard.press('t');
      await click(at.cta.x - 420, noteTop);
      await editor.waitForSelector('#textedit');
      await editor.keyboard.type('Make this stand out', { delay: 45 });
      await editor.keyboard.down('Control'); await editor.keyboard.press('Enter'); await editor.keyboard.up('Control');
      await editor.keyboard.press('a');
      await drag(at.cta.x - 150, noteTop + 18, at.cta.x + 2, at.cta.y + at.cta.h + 4);
      await editor.keyboard.press('b');
      await drag(at.name.x - 6, at.name.y - 4, at.name.x + at.name.w + 8, at.name.y + at.name.h + 4);
      await editor.keyboard.press('v');
      await editor.keyboard.press('Escape');
      await editor.mouse.move(W - 60, VIEW - 30);
    }, 1.4);
    expect(await editor.evaluate(() => (window as any).pelashotEditor.edits.items.map((i: any) => i.type))).toEqual(['highlighter', 'rect', 'text', 'arrow', 'blur']);
    await editor.close();

    // 6. The end card, under a plain band of the same colour.
    caption('');
    hold(await render(
      `body{background:#f8df8d}.blob{position:absolute;right:-120px;top:-256px;width:620px;height:1000px;border-radius:0 0 0 360px;background:#452560}
       .mark{position:absolute;left:96px;top:40px;width:120px;height:120px}.mark svg{width:100%;height:100%}
       .name{position:absolute;left:92px;top:182px;font-size:110px;font-weight:900;line-height:1}
       .say{position:absolute;left:98px;top:314px;font-size:34px;font-weight:800;color:#5e5136;line-height:1.35}
       .url{position:absolute;left:98px;top:470px;font-size:30px;font-weight:900}`,
      `<div class="blob"></div><div class="mark">${ICON}</div><div class="name">PelaShot</div>
       <div class="say">Free, no subscription, open source.<br>Nothing leaves your browser.</div><div class="url">github.com/pelaxix/pelashot</div>`), 3);
    scenes[scenes.length - 1].to = n - 1;

    // Caption bands, one per scene.
    for (const [i, sc] of scenes.entries()) {
      writeFileSync(path.join(OUT, `band-${i}.jpg`), await render(
        `.band{position:absolute;inset:0;background:#f8df8d;display:flex;align-items:center;gap:20px;padding:0 44px}
         .band svg{width:54px;height:54px;flex:none}.band span{font-size:42px;font-weight:900;white-space:nowrap}`,
        `<div class="band">${ICON}<span>${sc.caption}</span></div>`, W, BAND));
    }
    writeFileSync(path.join(OUT, 'scenes.json'), JSON.stringify({ fps: FPS, frames: n, scenes }, null, 1));
  }, 300000);
});
