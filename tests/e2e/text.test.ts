// The words and links kept with a capture (for searchable PDFs): every word that shows is there
// once, in reading order, exactly on its pixels; nothing that does not show is there at all.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { TextLayer } from '../../src/shared/textlayer';
import { Ext, MARKS, misplaced, pad, ruler, startServer, textOf, type Shot } from './harness';

let ext: Ext;
let server: { url: string; close: () => void };
beforeAll(async () => { server = await startServer(); ext = new Ext(); await ext.launch(); }, 60000);
afterAll(async () => { const errors = ext?.takeErrors() ?? []; await ext?.close(); server?.close(); expect(errors).toEqual([]); });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

async function layerOf(shot: Shot): Promise<TextLayer> {
  const layer = await ext.text(shot.record.id);
  expect(layer, 'the capture has no text layer').toBeTruthy();
  return layer!;
}
const texts = (layer: TextLayer) => layer.words.map((w) => w[4]);
const times = (layer: TextLayer, word: string) => layer.words.filter((w) => w[4] === word).length;
const urls = (layer: TextLayer) => layer.links.map((l) => l[4]);
/** Every piece of text that the test pages mark as never to be given away. */
const secrets = (layer: TextLayer) => texts(layer).filter((t) => /SECRET|UNREAD/.test(t));

describe('page text kept with a capture', () => {
  it('reads an article in order, with its sticky header once and its links in place', async () => {
    const { tabId } = await ext.open(`${server.url}/article.html`);
    const shot = await ext.capture(tabId, 'full');
    const layer = await layerOf(shot);
    const all = textOf(layer.words);
    expect(shot.record.text).toEqual({ words: layer.words.length, links: layer.links.length });
    expect(layer.partial).toBeUndefined();
    expect(secrets(layer)).toEqual([]);
    // Reading order, top to bottom, and each thing once.
    const order = ['Field Notes Stories Guides About', 'LONG READ', 'How a small team kept its documentation honest', 'By Marisol Etxeberria · 12 minute read',
      'with a shared handbook and a weekly habit', 'called it “gardening, not archiving”.', 'The team’s first whiteboard, redrawn from memory.', 'Quarter Pages written Pages removed Winter 148 37 Spring 212 95 Summer 176 120',
      'café, naïve, coöperate, Ελληνικά, 日本語のテキスト, and a snowman ☃.', 'Visible first line of the clipped box.', 'If a page cannot say who it is for, it is for nobody.',
      ...Array.from({ length: 16 }, (_, i) => `Paragraph ${i + 1} mentions the`), 'The final word of this article is zyzzyva.', 'hello@example.com · Made for testing'];
    let at = -1;
    for (const piece of order) {
      const i = all.indexOf(piece, at + 1);
      expect(i, `"${piece}" is missing or out of order`).toBeGreaterThan(at);
      expect(all.indexOf(piece, i + 1), `"${piece}" appears twice`).toBe(-1);
      at = i;
    }
    expect(all.indexOf('Half way down there is a second link to follow.')).toBeGreaterThan(all.indexOf('Paragraph 8 mentions'));
    expect(all.indexOf('Half way down')).toBeLessThan(all.indexOf('Paragraph 9 mentions'));
    // The sticky header is in the picture once, at the top, and so are its words.
    expect(times(layer, 'Stories')).toBe(1);
    expect(layer.words.find((w) => w[4] === 'Stories')![1]).toBeLessThan(40);
    expect(layer.words[layer.words.length - 1][1]).toBeGreaterThan(shot.height - 80);
    // Each link is one box around its own words.
    expect(urls(layer)).toEqual([`${server.url}/article.html?section=stories`, `${server.url}/article.html?section=guides`, 'https://example.com/about',
      'https://example.com/handbook', 'https://example.com/halfway?ref=article', 'mailto:hello@example.com']);
    const boxOf = (...names: string[]) => {
      const ws = names.map((n) => layer.words.find((w) => w[4] === n)!);
      const x = Math.min(...ws.map((w) => w[0])), y = Math.min(...ws.map((w) => w[1]));
      return [x, y, Math.max(...ws.map((w) => w[0] + w[2])) - x, Math.max(...ws.map((w) => w[1] + w[3])) - y];
    };
    const near = (a: number[], b: number[]) => a.every((v, i) => Math.abs(v - b[i]) <= 2.5);
    expect(near(layer.links[3].slice(0, 4) as number[], boxOf('shared', 'handbook'))).toBe(true);
    expect(near(layer.links[5].slice(0, 4) as number[], boxOf('hello@example.com'))).toBe(true);
  }, 60000);

  it('keeps only what can be seen, and puts every word exactly on its pixels', async () => {
    const { page, tabId } = await ext.open(`${server.url}/text.html`);
    const count = await page.evaluate(() => document.querySelectorAll('#ruler span').length);
    expect(count).toBeGreaterThan(90);
    const shot = await ext.capture(tabId, 'full');
    const layer = await layerOf(shot);
    const all = textOf(layer.words);

    // Nothing hidden, clipped away, covered, masked or typed into a password box.
    expect(secrets(layer)).toEqual([]);
    // Everything that shows, once each.
    const shown = ['SHOWN-AFTER-HIDDEN', 'ELLIPSIS-START-SHOWN', 'SUMMARY-SHOWN', 'DETAILS-OPEN-SHOWN', 'VISIBLE-CHILD-SHOWN', 'INERT-TEXT-SHOWN', 'CLIPPED-FIRST-LINE-SHOWN', 'SCROLLBOX-TOP-SHOWN',
      'BESIDE-BOX-SHOWN', 'UNDER-GLASS-SHOWN', 'UNDER-CLEAR-SHOWN', 'CLICK-THROUGH-SHOWN', 'CAPTION-OVER-PICTURE-SHOWN', 'OPEN-SHADOW-SHOWN', 'CLOSED-SHADOW-SHOWN', 'SLOTTED-TEXT-SHOWN',
      'CONTENTS-TEXT-SHOWN', 'GRADIENT-INK-SHOWN', 'SVG-TEXT-SHOWN', 'SVGLINK', 'FRAME-TEXT-SHOWN', 'INPUT-VALUE-SHOWN', 'PLACEHOLDER-SHOWN', 'INPUT-START-SHOWN', 'TEXTAREA-LINE-ONE', 'TEXTAREA-LINE-TWO',
      'OPTION-CHOSEN-SHOWN', 'SUBMIT-LABEL-SHOWN', 'COOKIE-BAR-SHOWN-ONCE', 'SHOUTING', 'שלום', 'עולם'];
    expect(shown.filter((t) => times(layer, t) !== 1)).toEqual([]);
    expect(texts(layer).filter((t) => /SHOWN|M\d\d\d|LINE-\d/.test(t) && times(layer, t) !== 1 && !/^(BUTTON-|-SHOWN)$/.test(t))).toEqual([]);

    // Words the page built from several pieces of markup read as one; separate words stay apart.
    expect(all).toContain('Water is H2O, bold, a link. Code: foo(bar) ends.');
    expect(all).toContain('then a MAGENTA word.');
    expect(all).toContain('Title Case Words');
    expect(all).toContain('BUTTON-LABEL-SHOWN');
    expect(all).toContain('FRAME-TEXT-SHOWN CYANFRAME frame link');
    expect(all).toContain(`WRAPPED-${'ABCDEFGHIJKLMNOPQRSTUVWXYZ'.repeat(3)} `);
    expect(all).toContain('two words');
    // Right-to-left text: the first word is the one on the right.
    expect(layer.words.find((w) => w[4] === 'שלום')![0]).toBeGreaterThan(layer.words.find((w) => w[4] === 'עולם')![0]);

    // A scrolling box gives only the lines showing in it; text that runs down the page gives every line once, in order.
    expect(texts(layer).filter((t) => t.startsWith('PRE-LINE-'))).toEqual([1, 2, 3, 4, 5, 6].map((i) => `PRE-LINE-${pad(i)}`));
    expect(texts(layer).filter((t) => t.startsWith('FLOW-LINE-'))).toEqual(Array.from({ length: 120 }, (_, i) => `FLOW-LINE-${pad(i + 1)}`));
    const flow = layer.words.filter((w) => w[4].startsWith('FLOW-LINE-'));
    expect(flow.every((w, i) => i === 0 || Math.abs(w[1] - flow[i - 1][1] - 18) < 0.3)).toBe(true);

    // The ruler runs the whole height of the page, across every place where two frames meet.
    expect(misplaced(shot, layer.words, { ...ruler(1, count), ...MARKS })).toEqual([]);
    // The bar pinned to the bottom of the window is at the bottom of the picture, and so are its words.
    const bar = layer.words.find((w) => w[4] === 'COOKIE-BAR-SHOWN-ONCE')!;
    expect(bar[1]).toBeGreaterThan(shot.height - 44);
    expect(shot.px(600, Math.round(bar[1] + bar[3] / 2))).toEqual([34, 34, 34]);

    // Words typed into boxes are placed inside those boxes.
    const boxes = await page.evaluate(() => Object.fromEntries(['in-text', 'long-input', 'area'].map((id) => { const r = document.getElementById(id)!.getBoundingClientRect(); return [id, [r.left + scrollX, r.top + scrollY, r.width, r.height]]; })));
    const within = (word: string, id: string) => { const w = layer.words.find((x) => x[4] === word)!; const b = boxes[id]; return w[0] >= b[0] && w[1] >= b[1] && w[0] + w[2] <= b[0] + b[2] && w[1] + w[3] <= b[1] + b[3]; };
    expect([within('INPUT-VALUE-SHOWN', 'in-text'), within('INPUT-START-SHOWN', 'long-input'), within('TEXTAREA-LINE-ONE', 'area'), within('TEXTAREA-LINE-TWO', 'area')]).toEqual([true, true, true, true]);
    expect(layer.words.find((w) => w[4] === 'TEXTAREA-LINE-TWO')![1]).toBeGreaterThan(layer.words.find((w) => w[4] === 'TEXTAREA-LINE-ONE')![1] + 10);

    // Links: real ones only, including a see-through layer over a card, a picture, a drawing and one inside a frame.
    expect(urls(layer).sort()).toEqual(['https://example.com/card', 'https://example.com/dot', 'https://example.com/in-frame', 'https://example.com/picture', 'https://example.com/svg-link']);
    const link = (url: string) => layer.links.find((l) => l[4] === url)!;
    const centreIn = (word: string, l: number[]) => { const w = layer.words.find((x) => x[4] === word)!; const cx = w[0] + w[2] / 2, cy = w[1] + w[3] / 2; return cx > l[0] && cx < l[0] + l[2] && cy > l[1] && cy < l[1] + l[3]; };
    expect(centreIn('UNDER-CLEAR-SHOWN', link('https://example.com/card') as unknown as number[])).toBe(true);
    expect(centreIn('SVGLINK', link('https://example.com/svg-link') as unknown as number[])).toBe(true);
    expect(link('https://example.com/picture').slice(2, 4)).toEqual([120, 30]);
  }, 60000);

  it('reads only the window for a capture of the visible area, leaving out what a pinned bar covers', async () => {
    const { page, tabId } = await ext.open(`${server.url}/text.html`);
    await page.evaluate(() => scrollTo(0, 520));
    const expected = await page.evaluate(() => [...document.querySelectorAll('#ruler span')].filter((el) => {
      const r = el.getBoundingClientRect(); const cy = r.top + r.height / 2;
      return cy >= 0 && cy < innerHeight - 44;
    }).map((el) => el.textContent!));
    const hiddenByBar = await page.evaluate(() => [...document.querySelectorAll('#ruler span')].filter((el) => {
      const r = el.getBoundingClientRect(); const cy = r.top + r.height / 2;
      return cy >= innerHeight - 44 && cy < innerHeight;
    }).length);
    expect(hiddenByBar).toBe(1);
    const shot = await ext.capture(tabId, 'visible');
    const layer = await layerOf(shot);
    expect(texts(layer).filter((t) => /^M\d\d\d$/.test(t))).toEqual(expected);
    expect(secrets(layer)).toEqual([]);
    expect(layer.words.every((w) => w[1] >= 0 && w[1] + w[3] <= shot.height + 0.5 && w[0] >= 0 && w[0] + w[2] <= shot.width + 0.5)).toBe(true);
    const from = Number(expected[0].slice(1)), to = Number(expected[expected.length - 1].slice(1));
    expect(misplaced(shot, layer.words, ruler(from, to))).toEqual([]);
    expect(times(layer, 'COOKIE-BAR-SHOWN-ONCE')).toBe(1);
    expect(await page.evaluate(() => scrollY)).toBe(520);
  }, 60000);

  it('keeps the words inside a dragged region, placed from its corner', async () => {
    const { page, tabId } = await ext.open(`${server.url}/text.html`);
    const t0 = Date.now();
    await ext.start(tabId, 'region');
    await wait(400);
    await page.mouse.move(150, 30); await page.mouse.down(); await page.mouse.move(400, 100, { steps: 5 }); await page.mouse.move(700, 150, { steps: 5 }); await page.mouse.up();
    const shot = await ext.latest(t0);
    expect([shot.width, shot.height]).toEqual([550, 120]);
    const layer = await layerOf(shot);
    expect(textOf(layer.words)).toBe('Plain text Plain words with bold and italic ones, then a MAGENTA word. Water is H2O, bold, a link. Code: foo(bar) ends. SHOUTING');
    expect(misplaced(shot, layer.words, { MAGENTA: MARKS.MAGENTA })).toEqual([]);
    expect(urls(layer)).toEqual(['https://example.com/dot']);
    const [x, y, w, h] = layer.links[0];
    expect(x > 0 && y > 0 && x + w < 550 && y + h < 120).toBe(true);
  }, 60000);

  it('reads all the lines of a scrolling box when the box itself is captured', async () => {
    const { page, tabId } = await ext.open(`${server.url}/text.html`);
    const at = await page.evaluate(() => { document.getElementById('code')!.scrollIntoView({ block: 'center' }); const r = document.getElementById('code')!.getBoundingClientRect(); return { x: r.left + 500, y: r.top + 50 }; });
    const t0 = Date.now();
    await ext.start(tabId, 'element');
    await wait(400);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await page.mouse.click(at.x, at.y);
    // Fifty frames at the two a second Chrome allows: the usual wait is too short for this one.
    const shot = await ext.latest(t0, 60000);
    expect(shot.height).toBe(300 * 18);
    const layer = await layerOf(shot);
    const lines = layer.words.filter((w) => w[4].startsWith('PRE-LINE-'));
    expect(lines.map((w) => w[4])).toEqual(Array.from({ length: 300 }, (_, i) => `PRE-LINE-${pad(i + 1)}`));
    expect(lines.every((w, i) => Math.abs(w[1] + w[3] / 2 - (i * 18 + 9)) < 2)).toBe(true);
    expect(textOf(layer.words).startsWith('PRE-LINE-001 const value1 = compute(1); PRE-LINE-002 const')).toBe(true);
    expect(layer.words.length).toBe(300 * 5);
    expect(await page.evaluate(() => document.getElementById('code')!.scrollTop)).toBe(0);
  }, 90000);

  it('reads a scroll area picked by hand together with the page around it', async () => {
    const { page, tabId } = await ext.open(`${server.url}/text.html`);
    const at = await page.evaluate(() => { document.getElementById('code')!.scrollIntoView({ block: 'center' }); const r = document.getElementById('code')!.getBoundingClientRect(); return { x: r.left + 500, y: r.top + 50 }; });
    const t0 = Date.now();
    await ext.start(tabId, 'scrollarea');
    await wait(400);
    await page.mouse.move(at.x, at.y, { steps: 3 });
    await page.mouse.click(at.x, at.y);
    const shot = await ext.latest(t0, 60000);
    const layer = await layerOf(shot);
    expect(texts(layer).filter((t) => t.startsWith('PRE-LINE-'))).toEqual(Array.from({ length: 300 }, (_, i) => `PRE-LINE-${pad(i + 1)}`));
    // The page above and below the box is in the picture once, and so are its words.
    expect(times(layer, 'WRAPPED-')).toBe(1);
    expect(times(layer, 'FLOW-LINE-001')).toBe(1);
    const first = layer.words.find((w) => w[4] === 'PRE-LINE-001')!, last = layer.words.find((w) => w[4] === 'PRE-LINE-300')!, below = layer.words.find((w) => w[4] === 'FLOW-LINE-001')!;
    expect(Math.abs(last[1] - first[1] - 299 * 18)).toBeLessThan(1);
    expect(below[1]).toBeGreaterThan(last[1] + 10);
    expect(secrets(layer)).toEqual([]);
  }, 90000);

  it('keeps no text when the setting is off', async () => {
    await ext.set({ captureText: false });
    const { tabId } = await ext.open(`${server.url}/article.html`);
    const shot = await ext.capture(tabId, 'visible');
    await ext.set({ captureText: true });
    expect(shot.record.text).toBeUndefined();
    expect(await ext.text(shot.record.id)).toBeUndefined();
  }, 60000);
});
