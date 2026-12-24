// The joining of pictures taken while someone scrolls, tried on a made-up app window: a toolbar
// on top, a status bar below, a panel at the left, a scrollbar at the right, and in the middle a
// long sheet of which only a part shows at a time.
import { describe, expect, it } from 'vitest';
import { Follower, followOps, type FollowPlan } from '../../src/shared/follow';

const W = 480, H = 320;
const TOP = 46, BOTTOM = 290, LEFT = 60, RIGHT = 468;
const VIEW_H = BOTTOM - TOP, VIEW_W = RIGHT - LEFT;
const ROW = 20, COL = 68;
const WHITE = 0xffffffff;

const rgb = (r: number, g: number, b: number) => (0xff000000 | (b << 16) | (g << 8) | r) >>> 0;
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (Math.imul(s, 1664525) + 1013904223) >>> 0; return s / 2 ** 32; };
}
/** A field of blocks in which no two rows and no two columns look alike. */
function noise(w: number, h: number, seed: number, base = 200): Uint32Array {
  const out = new Uint32Array(w * h), next = rng(seed);
  for (let y = 0; y < h; y += 4) for (let x = 0; x < w; x += 6) {
    const v = Math.floor(next() * base);
    for (let j = y; j < Math.min(h, y + 4); j++) for (let i = x; i < Math.min(w, x + 6); i++) out[j * w + i] = rgb(v, v, (v * 3) % 256);
  }
  return out;
}

interface SheetOpts { rows?: number; cols?: number; numbers?: boolean; text?: 'random' | 'none' | 'alike'; seed?: number }
interface Sheet { w: number; h: number; px: Uint32Array }

/** A sheet like a spreadsheet's: grid lines, a number at the start of every row, and dark bars for text in some cells. */
function sheet(o: SheetOpts = {}): Sheet {
  const rows = o.rows ?? 80, cols = o.cols ?? 6, w = cols * COL, h = rows * ROW;
  const px = new Uint32Array(w * h).fill(WHITE);
  const next = rng(o.seed ?? 7);
  const bar = (x: number, y: number, bw: number, bh: number, c: number) => { for (let j = y; j < y + bh; j++) for (let i = x; i < Math.min(w, x + bw); i++) px[j * w + i] = c; };
  for (let r = 0; r < rows; r++) {
    const y = r * ROW;
    bar(0, y + ROW - 1, w, 1, rgb(215, 215, 215));
    // The row's number, written as ten bits of dark and light.
    if (o.numbers ?? true) for (let bit = 0; bit < 10; bit++) if ((r + 1) & (1 << bit)) bar(4 + bit * 3, y + 6, 2, 8, rgb(60, 60, 60));
    for (let c = 1; c < cols; c++) {
      if (o.text === 'none') continue;
      if (o.text === 'alike') { bar(c * COL + 6, y + 7, 30, 6, rgb(40, 40, 40)); continue; }
      if (next() < 0.55) bar(c * COL + 6, y + 7, 8 + Math.floor(next() * 48), 6, rgb(Math.floor(next() * 90), Math.floor(next() * 90), Math.floor(next() * 90)));
    }
  }
  for (let c = 1; c < cols; c++) bar(c * COL, 0, 1, h, rgb(215, 215, 215));
  return { w, h, px };
}

/** A page of text: lines of words, each word a row of small marks of varying darkness, as letters are. */
function text(lines = 70, seed = 3): Sheet {
  const w = VIEW_W, h = lines * 17 + 9;
  const px = new Uint32Array(w * h).fill(WHITE), next = rng(seed);
  for (let l = 0; l < lines; l++) {
    const y = 6 + l * 17;
    // Now and then a short line, and a blank one after it.
    if (l % 9 === 8) continue;
    const end = l % 9 === 7 ? 60 + Math.floor(next() * 150) : w - 14;
    let x = 10;
    while (x < end) {
      const len = 8 + Math.floor(next() * 40);
      for (let j = 0; j < 10; j++) for (let i = 0; i < len && x + i < end; i += 2) if (next() > 0.4) { const v = Math.floor(next() * 130); px[(y + j) * w + x + i] = rgb(v, v, v); }
      x += len + 5;
    }
  }
  return { w, h, px };
}

const TOOLBAR = noise(W, TOP, 11), STATUS = noise(W, H - BOTTOM, 12), PANEL = noise(LEFT, VIEW_H, 13);

interface ScreenOpts { caret?: boolean; blank?: [number, number]; button?: boolean }
const BUTTON = { x: RIGHT - 70, y: BOTTOM - 64, size: 40 };
/** What the window shows with the sheet scrolled to (x, y). */
function screen(s: Sheet, y: number, x = 0, o: ScreenOpts = {}): Uint32Array {
  const out = new Uint32Array(W * H).fill(rgb(240, 240, 240));
  for (let j = 0; j < TOP; j++) out.set(TOOLBAR.subarray(j * W, (j + 1) * W), j * W);
  for (let j = 0; j < H - BOTTOM; j++) out.set(STATUS.subarray(j * W, (j + 1) * W), (BOTTOM + j) * W);
  for (let j = 0; j < VIEW_H; j++) {
    out.set(PANEL.subarray(j * LEFT, (j + 1) * LEFT), (TOP + j) * W);
    for (let i = 0; i < VIEW_W; i++) {
      const sy = y + j, sx = x + i;
      const hidden = o.blank && sy >= o.blank[0] && sy < o.blank[1] && sy % ROW !== ROW - 1;
      out[(TOP + j) * W + LEFT + i] = !hidden && sy < s.h && sx < s.w ? s.px[sy * s.w + sx] : WHITE;
    }
  }
  // The scrollbar's handle moves at its own pace.
  const room = VIEW_H - 40, at = TOP + Math.round((y / Math.max(1, s.h - VIEW_H)) * room);
  for (let j = at; j < at + 40; j++) for (let i = RIGHT + 2; i < W - 2; i++) out[j * W + i] = rgb(120, 120, 120);
  // A text cursor that blinks in the toolbar.
  if (o.caret) for (let j = 12; j < 30; j++) out[j * W + 200] = rgb(0, 0, 0);
  // A round button that floats over the sheet and stays where it is.
  if (o.button) for (let j = 0; j < BUTTON.size; j++) for (let i = 0; i < BUTTON.size; i++) {
    if ((i - 20) ** 2 + (j - 20) ** 2 < 400) out[(BUTTON.y + j) * W + BUTTON.x + i] = (i + j) % 7 < 3 ? rgb(30, 90, 200) : rgb(240, 240, 255);
  }
  return out;
}

/** Feeds pictures to a follower the way the capture loop does, and keeps what it says to keep. */
function follow(shots: Uint32Array[], f = new Follower(), w = W, h = H) {
  const stored = new Map<number, Uint32Array>();
  let held: Uint32Array | null = null;
  const tracking: boolean[] = [];
  for (const px of shots) {
    const step = f.add(px, w, h);
    for (const s of step.store) stored.set(s.index, s.which === 'held' ? held! : px);
    held = step.hold ? px : null;
    tracking.push(step.tracking);
  }
  const end = f.finish();
  if (end.store !== null) stored.set(end.store, held!);
  return { f, plan: end.plan, stored, tracking };
}

/** Paints the pieces into one picture. Every pixel must be supplied at most once. */
function paint(plan: FollowPlan, stored: Map<number, Uint32Array>, gap = 24) {
  const { ops, size } = followOps(plan, 1, gap);
  const px = new Uint32Array(size.w * size.h).fill(WHITE);
  const times = new Uint8Array(size.w * size.h);
  for (const o of ops) {
    const src = stored.get(o.frame);
    if (!src) throw new Error(`picture ${o.frame} was never stored`);
    for (let j = 0; j < o.sh; j++) for (let i = 0; i < o.sw; i++) {
      const d = (o.dy + j) * size.w + o.dx + i;
      px[d] = src[(o.sy + j) * W + o.sx + i];
      times[d]++;
    }
  }
  return { px, w: size.w, h: size.h, most: times.reduce((m, v) => Math.max(m, v), 0), ops };
}

/** The lines of the sheet that a finished picture shows in its moving part, as [first, count] of sheet rows of pixels, read off column `x` of the sheet. */
function sheetRowsShown(pic: { px: Uint32Array; w: number; h: number }, plan: FollowPlan, s: Sheet, from = 0): { wrong: number; rows: number } {
  const [t, e] = plan.band;
  const rows = pic.h - t - (H - e);
  let wrong = 0;
  for (let j = 0; j < rows; j++) for (let i = 0; i < VIEW_W; i++) {
    const sy = from + (t - TOP) + j;
    const want = sy < s.h && i < s.w ? s.px[sy * s.w + i] : WHITE;
    if (pic.px[(t + j) * pic.w + LEFT + i] !== want) wrong++;
  }
  return { wrong, rows };
}

describe('a sheet scrolled by hand', () => {
  const s = sheet();
  const stops = [0, 60, 200, 380, 520, 700, 880, 1000];

  it('is joined into one picture, with the toolbar, the status bar and the side panel kept once', () => {
    const { plan, stored, f, tracking } = follow(stops.map((y) => screen(s, y)));
    expect(plan.axis).toBe('y');
    expect(f.kept).toBe(stops.length);
    expect(f.parts).toBe(1);
    expect(tracking.every(Boolean)).toBe(true);
    // The moving part is found to within a row (it reaches from the first to the last line that
    // looks like no other), and exactly at the sides.
    expect(plan.band[0]).toBeGreaterThanOrEqual(TOP);
    expect(plan.band[0]).toBeLessThanOrEqual(TOP + 8);
    expect(plan.band[1]).toBeLessThanOrEqual(BOTTOM);
    expect(plan.band[1]).toBeGreaterThanOrEqual(BOTTOM - ROW);
    // The handle of the scrollbar does not move with the sheet. The two pixels of plain track before it may as well.
    expect(plan.across).toEqual([LEFT, RIGHT + 2]);
    expect(plan.frames.map((k) => k.pos)).toEqual(stops);

    const pic = paint(plan, stored);
    expect(pic.most).toBe(1);
    expect([pic.w, pic.h]).toEqual([W, H + 1000]);
    // The toolbar on top and the status bar at the bottom, once each.
    const first = screen(s, 0), last = screen(s, 1000);
    for (let y = 0; y < TOP; y++) for (let x = 0; x < W; x += 7) expect(pic.px[y * W + x]).toBe(first[y * W + x]);
    for (let y = 0; y < H - BOTTOM; y++) for (let x = 0; x < W; x += 7) expect(pic.px[(pic.h - (H - BOTTOM) + y) * W + x]).toBe(last[(BOTTOM + y) * W + x]);
    // Every line of the sheet from the first to the last one seen, in order.
    expect(sheetRowsShown(pic, plan, s)).toEqual({ wrong: 0, rows: pic.h - plan.band[0] - (H - plan.band[1]) });
    // The panel at the side shows once, beside the first screen, and nothing is repeated under it.
    for (let y = 0; y < VIEW_H; y += 3) for (let x = 0; x < LEFT; x += 5) expect(pic.px[(TOP + y) * W + x]).toBe(PANEL[y * LEFT + x]);
    for (let y = plan.band[1]; y < pic.h - (H - plan.band[1]); y += 9) for (let x = 0; x < LEFT; x += 5) expect(pic.px[y * W + x]).toBe(WHITE);
  });

  it('gives the same picture when the sheet is scrolled back and forth on the way', () => {
    const straight = follow(stops.map((y) => screen(s, y)));
    const wandering = follow([0, 60, 200, 120, 40, 200, 380, 300, 460, 520, 700, 880, 760, 900, 1000].map((y) => screen(s, y)));
    expect(wandering.f.parts).toBe(1);
    const a = paint(straight.plan, straight.stored), b = paint(wandering.plan, wandering.stored);
    expect(b.most).toBe(1);
    expect([b.w, b.h]).toEqual([a.w, a.h]);
    expect(sheetRowsShown(b, wandering.plan, s).wrong).toBe(0);
  });

  it('can start in the middle and go up', () => {
    const { plan, stored, f } = follow([600, 480, 300, 140, 0].map((y) => screen(s, y)));
    expect(f.parts).toBe(1);
    expect(plan.frames.map((k) => k.pos)).toEqual([0, -120, -300, -460, -600]);
    const pic = paint(plan, stored);
    expect(pic.h).toBe(H + 600);
    expect(sheetRowsShown(pic, plan, s).wrong).toBe(0);
  });

  it('drops pictures that show nothing new', () => {
    const { f } = follow([0, 0, 0, 120, 120, 300, 300, 300].map((y) => screen(s, y)));
    expect(f.kept).toBe(3);
  });

  it('is not thrown by a text cursor that blinks in the toolbar', () => {
    const { plan, stored, f } = follow(stops.map((y, i) => screen(s, y, 0, { caret: i % 2 === 1 })));
    expect(f.parts).toBe(1);
    expect(plan.band[0]).toBeGreaterThanOrEqual(TOP);
    expect(plan.band[0]).toBeLessThanOrEqual(TOP + 8);
    const pic = paint(plan, stored);
    expect(pic.h).toBe(H + 1000);
    expect(sheetRowsShown(pic, plan, s).wrong).toBe(0);
  });

  it('follows a sheet with nothing on it but its row numbers', () => {
    const bare = sheet({ text: 'none' });
    const { plan, stored, f } = follow(stops.map((y) => screen(bare, y)));
    expect(f.parts).toBe(1);
    expect(plan.frames.map((k) => k.pos)).toEqual(stops);
    expect(sheetRowsShown(paint(plan, stored), plan, bare).wrong).toBe(0);
  });

  it('follows a sheet that is scrolled sideways', () => {
    const wide = sheet({ rows: 12, cols: 30 });
    const xs = [0, 90, 260, 430, 600];
    const { plan, stored, f } = follow(xs.map((x) => screen(wide, 0, x)));
    expect(plan.axis).toBe('x');
    expect(f.parts).toBe(1);
    expect(plan.frames.map((k) => k.pos)).toEqual(xs);
    const pic = paint(plan, stored);
    expect(pic.most).toBe(1);
    expect([pic.w, pic.h]).toEqual([W + 600, H]);
    // The sheet's columns from the first to the last one seen.
    const [l] = plan.band;
    let wrong = 0;
    for (let j = 0; j < VIEW_H; j++) for (let i = 0; i < pic.w - l - (W - plan.band[1]); i++) {
      const sx = (l - LEFT) + i, sy = j;
      const want = sy < wide.h && sx < wide.w ? wide.px[sy * wide.w + sx] : WHITE;
      if (pic.px[(TOP + j) * pic.w + l + i] !== want) wrong++;
    }
    expect(wrong).toBe(0);
  });
});

describe('other pages scrolled by hand', () => {
  it('follows a page of text in small and large steps', () => {
    const page = text();
    const at = [0, 1, 3, 4, 9, 17, 30, 31, 90, 200, 330, 331, 500, 640, 700, 870];
    const { plan, stored, f } = follow(at.map((y) => screen(page, y)));
    expect(f.parts).toBe(1);
    expect(f.unsure).toBe(0);
    expect(plan.frames.map((k) => k.pos)).toEqual(at);
    expect(plan.band).toEqual([TOP, BOTTOM]);
    const pic = paint(plan, stored);
    expect(pic.most).toBe(1);
    expect(pic.h).toBe(H + 870);
    expect(sheetRowsShown(pic, plan, page).wrong).toBe(0);
  });

  it('follows a sheet whose cells all say the same, going by the row numbers', () => {
    const same = sheet({ text: 'alike' });
    const at = [0, 60, 180, 300, 420, 600];
    const { plan, stored, f } = follow(at.map((y) => screen(same, y)));
    expect(f.parts).toBe(1);
    expect(f.unsure).toBe(0);
    expect(plan.frames.map((k) => k.pos)).toEqual(at);
    expect(sheetRowsShown(paint(plan, stored), plan, same).wrong).toBe(0);
  });

  it('is not sent the wrong way by rows that are on the sheet twice', () => {
    // Rows 4 to 6 are repeated as rows 44 to 46. The second picture is taken far down, where the
    // repeated rows stand one row lower on the screen than the first ones did.
    const twice = sheet({ rows: 120 });
    for (let r = 3; r < 6; r++) for (let j = 0; j < ROW; j++) twice.px.copyWithin(((r + 40) * ROW + j) * twice.w, (r * ROW + j) * twice.w, (r * ROW + j + 1) * twice.w);
    const { plan, f, tracking } = follow([0, 780, 780, 900].map((y) => screen(twice, y)));
    expect(tracking).toEqual([true, false, true, true]);
    expect(plan.frames.map((k) => [k.part, k.pos])).toEqual([[0, 0], [1, 0], [1, 120]]);
    expect(f.parts).toBe(2);
    // Scrolled through in steps, the repeated rows do no harm either.
    const at = [0, 100, 220, 340, 460, 580, 700, 820, 940];
    const through = follow(at.map((y) => screen(twice, y)));
    expect(through.f.parts).toBe(1);
    expect(through.plan.frames.map((k) => k.pos)).toEqual(at);
  });

  it('follows the sheet under a button that floats over it', () => {
    const s = sheet();
    const at = [0, 80, 200, 320, 460, 600];
    const { plan, f } = follow(at.map((y) => screen(s, y, 0, { button: true })));
    expect(f.parts).toBe(1);
    expect(plan.frames.map((k) => k.pos)).toEqual(at);
    expect(plan.band).toEqual([TOP, BOTTOM]);
    // The button does not cut the moving part in two.
    expect(plan.across).toEqual([LEFT, RIGHT + 2]);
  });

  it('keeps to the direction of the first movement', () => {
    const wide = sheet({ rows: 60, cols: 30 });
    const { plan, f, tracking } = follow([screen(wide, 0, 0), screen(wide, 80, 0), screen(wide, 180, 0), screen(wide, 180, 150), screen(wide, 180, 150)]);
    expect(plan.axis).toBe('y');
    expect(tracking).toEqual([true, true, true, false, true]);
    // The view after the sideways step cannot be joined on, so it stands on its own.
    expect(plan.frames.map((k) => [k.part, k.pos])).toEqual([[0, 0], [0, 80], [0, 180], [1, 0]]);
    expect(f.parts).toBe(2);
  });
});

describe('when the page moves too far between two pictures', () => {
  const s = sheet({ rows: 120 });

  it('starts a new part and leaves a gap, and says so while it happens', () => {
    const { plan, stored, f, tracking } = follow([0, 100, 220, 900, 900, 1010, 1130].map((y) => screen(s, y)));
    expect(f.parts).toBe(2);
    expect(tracking).toEqual([true, true, true, false, true, true, true]);
    expect(plan.frames.map((k) => [k.part, k.pos])).toEqual([[0, 0], [0, 100], [0, 220], [1, 0], [1, 110], [1, 230]]);
    const pic = paint(plan, stored, 24);
    const len = plan.band[1] - plan.band[0];
    expect(pic.most).toBe(1);
    expect(pic.h).toBe(plan.band[0] + (220 + len) + 24 + (230 + len) + (H - plan.band[1]));
    // The first part, a white gap, then the second part starting where the sheet had jumped to.
    const [t] = plan.band;
    let wrong = 0;
    const line = (y: number, sy: number) => { for (let i = 0; i < VIEW_W; i++) if (pic.px[y * W + LEFT + i] !== s.px[sy * s.w + i]) wrong++; };
    for (let j = 0; j < 220 + len; j++) line(t + j, (t - TOP) + j);
    for (let j = 0; j < 24; j++) for (let i = 0; i < VIEW_W; i++) if (pic.px[(t + 220 + len + j) * W + LEFT + i] !== WHITE) wrong++;
    for (let j = 0; j < 230 + len; j++) line(t + 220 + len + 24 + j, 900 + (t - TOP) + j);
    expect(wrong).toBe(0);
  });

  it('forgets a picture taken in passing once the page shows something that joins up again', () => {
    // The third picture is a screen from far away that is gone at the next look.
    const { plan, f, tracking } = follow([0, 100, 1500, 220, 340].map((y) => screen(s, y)));
    expect(f.parts).toBe(1);
    expect(tracking).toEqual([true, true, false, true, true]);
    expect(plan.frames.map((k) => k.pos)).toEqual([0, 100, 220, 340]);
  });

  it('keeps the last view as a part of its own when the pictures end there', () => {
    const { plan, stored, f } = follow([0, 100, 1500].map((y) => screen(s, y)));
    expect(f.parts).toBe(2);
    expect(plan.frames.map((k) => [k.part, k.pos])).toEqual([[0, 0], [0, 100], [1, 0]]);
    expect(paint(plan, stored).most).toBe(1);
  });

  it('closes the gap when the page is scrolled back to where it had been', () => {
    // Too far at the fourth picture, a pause there, then back up in steps to where the first part ended.
    const stops = [0, 100, 220, 900, 900, 780, 640, 500, 360, 300, 420];
    const { plan, stored, f, tracking } = follow(stops.map((y) => screen(s, y)));
    expect(tracking).toEqual([true, true, true, false, true, true, true, true, true, true, true]);
    expect(f.parts).toBe(1);
    expect(f.rejoined).toBe(1);
    // Every picture lies where the sheet stood when it was taken, those from beyond the gap too.
    expect(plan.frames.map((k) => [k.part, k.pos])).toEqual([0, 100, 220, 900, 780, 640, 500, 360, 300, 420].map((y) => [0, y]));
    const pic = paint(plan, stored);
    expect(pic.most).toBe(1);
    expect(pic.h).toBe(H + 900);
    expect(sheetRowsShown(pic, plan, s).wrong).toBe(0);
  });

  it('has a gap for as long as the page has not come all the way back', () => {
    const { f, tracking } = follow([0, 100, 220, 900, 900, 780, 640].map((y) => screen(s, y)));
    expect(f.parts).toBe(2);
    expect(f.rejoined).toBe(0);
    expect(tracking).toEqual([true, true, true, false, true, true, true]);
  });

  it('goes on from where it lost track when the page jumps back there, and keeps what it saw in between', () => {
    const { plan, stored, f, tracking } = follow([0, 100, 220, 900, 900, 300, 420, 560].map((y) => screen(s, y)));
    expect(tracking).toEqual([true, true, true, false, true, true, true, true]);
    expect(f.parts).toBe(2);
    expect(plan.frames.map((k) => [k.part, k.pos])).toEqual([[0, 0], [0, 100], [0, 220], [1, 0], [0, 300], [0, 420], [0, 560]]);
    const pic = paint(plan, stored, 24);
    const len = plan.band[1] - plan.band[0];
    expect(pic.most).toBe(1);
    expect(pic.h).toBe(plan.band[0] + (560 + len) + 24 + len + (H - plan.band[1]));
  });

  it('joins that up as well once the page is scrolled on into it', () => {
    const stops = [0, 100, 220, 900, 900, 300, 420, 560, 700, 800, 960];
    const { plan, stored, f } = follow(stops.map((y) => screen(s, y)));
    expect(f.parts).toBe(1);
    expect(f.rejoined).toBe(2);
    expect(plan.frames.map((k) => [k.part, k.pos])).toEqual([0, 100, 220, 900, 300, 420, 560, 700, 800, 960].map((y) => [0, y]));
    const pic = paint(plan, stored);
    expect(pic.most).toBe(1);
    expect(pic.h).toBe(H + 960);
    expect(sheetRowsShown(pic, plan, s).wrong).toBe(0);
  });

  it('takes a picture of the very place it lost track at as that place', () => {
    const { plan, f, tracking } = follow([0, 100, 220, 900, 900, 220, 340].map((y) => screen(s, y)));
    expect(tracking).toEqual([true, true, true, false, true, true, true]);
    expect(plan.frames.map((k) => [k.part, k.pos])).toEqual([[0, 0], [0, 100], [0, 220], [1, 0], [0, 340]]);
    expect(f.parts).toBe(2);
  });

  it('closes two gaps one after the other on the way back', () => {
    const stops = [0, 100, 220, 900, 900, 1700, 1700, 1560, 1420, 1280, 1140, 1000, 860, 720, 580, 440, 300];
    const { plan, stored, f } = follow(stops.map((y) => screen(s, y)));
    expect(f.parts).toBe(1);
    expect(f.rejoined).toBe(2);
    expect(plan.frames.map((k) => k.pos)).toEqual([0, 100, 220, 900, 1700, 1560, 1420, 1280, 1140, 1000, 860, 720, 580, 440, 300]);
    const pic = paint(plan, stored);
    expect(pic.most).toBe(1);
    expect(pic.h).toBe(H + 1700);
    expect(sheetRowsShown(pic, plan, s).wrong).toBe(0);
  });

  it('joins a part that was begun further up when the page reaches where it lost track', () => {
    // Down to 600, then far too fast back up to 100, and from there down again.
    const stops = [0, 150, 300, 450, 600, 100, 100, 240, 380, 520, 660, 800];
    const { plan, stored, f } = follow(stops.map((y) => screen(s, y)));
    expect(f.parts).toBe(1);
    expect(plan.frames.map((k) => k.pos)).toEqual([0, 150, 300, 450, 600, 100, 240, 380, 520, 660, 800]);
    const pic = paint(plan, stored);
    expect(pic.h).toBe(H + 800);
    expect(sheetRowsShown(pic, plan, s).wrong).toBe(0);
  });

  it('does not join parts of a sheet whose rows all look alike', () => {
    // Nothing but the row numbers tells one place from another, and after a gap they are too few to be sure.
    for (const kind of ['alike', 'none'] as const) {
      const same = sheet({ rows: 120, text: kind });
      const { f } = follow([0, 100, 220, 900, 900, 1010, 1130, 1010, 900, 780].map((y) => screen(same, y)));
      expect(f.parts, kind).toBe(2);
    }
  });

  it('shows the toolbar and the status bar once even when no two pictures join', () => {
    // A screen at a time, as with Page Down: nothing overlaps.
    const { plan, stored, f } = follow([0, 0, VIEW_H, VIEW_H, 2 * VIEW_H, 2 * VIEW_H].map((y) => screen(s, y)));
    expect(f.parts).toBe(3);
    expect(plan.band[0]).toBeGreaterThanOrEqual(TOP);
    expect(plan.band[0]).toBeLessThanOrEqual(TOP + 8);
    expect(plan.band[1]).toBeLessThanOrEqual(BOTTOM);
    expect(plan.band[1]).toBeGreaterThanOrEqual(BOTTOM - ROW);
    const pic = paint(plan, stored, 24);
    expect(pic.most).toBe(1);
    expect(pic.h).toBe(plan.band[0] + 3 * (plan.band[1] - plan.band[0]) + 2 * 24 + (H - plan.band[1]));
  });
});

describe('a page that changes where it stands', () => {
  const s = sheet();

  it('takes the later picture when cells fill in a moment after the sheet stops', () => {
    // After the second scroll the lower rows are still empty, then they appear.
    const shots = [screen(s, 0), screen(s, 150), screen(s, 300, 0, { blank: [420, 2000] }), screen(s, 300), screen(s, 450)];
    const { plan, stored, f } = follow(shots);
    expect(f.parts).toBe(1);
    expect(plan.frames.map((k) => k.pos)).toEqual([0, 150, 300, 450]);
    const pic = paint(plan, stored);
    expect(sheetRowsShown(pic, plan, s).wrong).toBe(0);
  });

  it('counts joins that are a best guess on a sheet whose rows all look alike', () => {
    const alike = sheet({ text: 'alike', numbers: false });
    const at = [0, 50, 110, 170];
    const { f, plan, stored } = follow(at.map((y) => screen(alike, y)));
    expect(f.parts).toBe(1);
    expect(f.unsure).toBeGreaterThan(0);
    // It cannot know how many rows went by, but whatever it took fits: the rows come 20 px apart all the way down.
    plan.frames.forEach((k, i) => expect((((k.pos - at[i]) % ROW) + ROW) % ROW, `picture ${i}`).toBe(0));
    const pic = paint(plan, stored);
    expect(sheetRowsShown(pic, plan, alike).wrong).toBe(0);
  });

  it('does not take a scrollbar handle that moved for a page that moved', () => {
    // Rows that all look alike, scrolled by whole rows: nothing but the handle changes.
    const alike = sheet({ text: 'alike', numbers: false });
    const { f } = follow([0, 60, 120, 200].map((y) => screen(alike, y)));
    expect(f.kept).toBe(1);
    expect(f.parts).toBe(1);
  });

  it('leaves out pictures of another size', () => {
    const f = new Follower();
    f.add(screen(s, 0), W, H);
    f.add(new Uint32Array(100 * 80).fill(WHITE), 100, 80);
    f.add(screen(s, 120), W, H);
    expect(f.kept).toBe(2);
    expect(f.resized).toBe(1);
  });

  it('makes one picture of one picture', () => {
    const { plan, stored } = follow([screen(s, 0)]);
    const pic = paint(plan, stored);
    expect([pic.w, pic.h]).toEqual([W, H]);
    expect(pic.px).toEqual(screen(s, 0));
  });
});

/** The colour of the mark that row `r` carries, and the row a colour stands for. */
const mark = (r: number) => rgb(30 + (r % 6) * 40, 30 + (Math.floor(r / 6) % 6) * 40, 30 + (Math.floor(r / 36) % 6) * 40);
const rowOf = (c: number) => { const v = [c & 255, (c >> 8) & 255, (c >> 16) & 255].map((x) => (x - 30) / 40); return v.every((x) => Number.isInteger(x) && x >= 0 && x < 6) ? v[0] + v[1] * 6 + v[2] * 36 : -1; };

/**
 * The window with a sheet whose rows are `unit` pixels high, where `unit` is no whole number, as
 * it is at some zoom levels. Every row starts on the nearest whole pixel, so that its lines stay
 * sharp: the rows come out in two heights, a pixel apart, and which row gets which depends on how
 * far the sheet is scrolled. `top` is that distance, in rows.
 */
function unevenScreen(top: number, unit: number, rows = 90): Uint32Array {
  const out = new Uint32Array(W * H).fill(rgb(240, 240, 240));
  for (let j = 0; j < TOP; j++) out.set(TOOLBAR.subarray(j * W, (j + 1) * W), j * W);
  for (let j = 0; j < H - BOTTOM; j++) out.set(STATUS.subarray(j * W, (j + 1) * W), (BOTTOM + j) * W);
  for (let j = 0; j < VIEW_H; j++) {
    out.set(PANEL.subarray(j * LEFT, (j + 1) * LEFT), (TOP + j) * W);
    out.fill(WHITE, (TOP + j) * W + LEFT, (TOP + j) * W + RIGHT);
  }
  const bar = (x: number, y: number, bw: number, bh: number, c: number) => {
    for (let j = Math.max(TOP, y); j < Math.min(BOTTOM, y + bh); j++) for (let i = LEFT + x; i < Math.min(RIGHT, LEFT + x + bw); i++) out[j * W + i] = c;
  };
  const at = (r: number) => TOP + Math.round((r - top) * unit);
  for (let r = Math.max(0, Math.floor(top) - 1); r < rows && at(r) < BOTTOM; r++) {
    const y = at(r), next = rng(r * 7919 + 13);
    bar(4, y + 6, 8, 8, mark(r));
    for (let c = 1; c < 6; c++) if (next() < 0.6) bar(c * COL + 6, y + 7, 8 + Math.floor(next() * 48), 6, rgb(Math.floor(next() * 90), Math.floor(next() * 90), Math.floor(next() * 90)));
    bar(0, at(r + 1) - 1, VIEW_W, 1, rgb(215, 215, 215));
  }
  for (let c = 1; c < 6; c++) bar(c * COL, TOP, 1, Math.min(VIEW_H, at(rows) - TOP), rgb(215, 215, 215));
  const room = VIEW_H - 40, handle = TOP + Math.round((top / rows) * room);
  for (let j = handle; j < handle + 40; j++) for (let i = RIGHT + 2; i < W - 2; i++) out[j * W + i] = rgb(120, 120, 120);
  return out;
}

/** The rows a finished picture shows, read off their marks from top to bottom, and how many lines each mark is high. */
function marksShown(pic: { px: Uint32Array; w: number; h: number }, x = LEFT + 8): { rows: number[]; heights: number[] } {
  const rows: number[] = [], heights: number[] = [];
  let last = -1;
  for (let y = 0; y < pic.h; y++) {
    const r = rowOf(pic.px[y * pic.w + x]);
    if (r >= 0 && r === last) heights[heights.length - 1]++;
    else if (r >= 0) { rows.push(r); heights.push(1); }
    last = r;
  }
  return { rows, heights };
}

/** A picture with rows and columns changed over, to try sideways what is drawn top to bottom. */
function turned(px: Uint32Array): Uint32Array {
  const out = new Uint32Array(px.length);
  for (let y = 0; y < H; y++) for (let x = 0; x < W; x++) out[x * H + y] = px[y * W + x];
  return out;
}

describe('a sheet whose rows fall between screen pixels', () => {
  const UNIT = 27.5;
  // Scrolled by an odd number of rows, half of the rows move a pixel further than the other half.
  const tops = [0, 3, 8, 11, 16, 21, 26];
  const until = (top: number) => Array.from({ length: Math.ceil(top + VIEW_H / UNIT) }, (_, i) => i);

  it('does not move as one, which a single distance cannot follow', () => {
    // What this is about: between these two pictures the rows went 82 lines or 83.
    const a = unevenScreen(0, UNIT), b = unevenScreen(3, UNIT);
    const went = new Set<number>();
    for (let r = 3; r < 8; r++) went.add(Math.round(r * UNIT) - Math.round((r - 3) * UNIT));
    expect([...went].sort()).toEqual([82, 83]);
    expect(a).not.toEqual(b);
  });

  it('is joined all the same, every row once and in order', () => {
    const { plan, stored, f, tracking } = follow(tops.map((t) => unevenScreen(t, UNIT)));
    expect(tracking.every(Boolean)).toBe(true);
    expect(f.parts).toBe(1);
    expect(f.kept).toBe(tops.length);
    expect(f.uneven).toBeGreaterThan(0);
    expect(f.unsure).toBe(0);
    expect(plan.axis).toBe('y');
    expect(plan.band[0]).toBeGreaterThanOrEqual(TOP);
    expect(plan.band[0]).toBeLessThanOrEqual(TOP + 8);
    expect(plan.band[1]).toBeLessThanOrEqual(BOTTOM);
    expect(plan.band[1]).toBeGreaterThanOrEqual(BOTTOM - 28);
    expect(plan.across).toEqual([LEFT, RIGHT + 2]);
    // Every join is out by half a line at most, whichever of the two distances it was placed by.
    const real = tops.map((t) => t * UNIT);
    plan.frames.forEach((k, i) => expect(Math.abs(k.pos - real[i])).toBeLessThanOrEqual(0.5 * i + 0.5));
    const pic = paint(plan, stored);
    expect(pic.most).toBe(1);
    const shown = marksShown(pic);
    expect(shown.rows).toEqual(until(26).slice(0, shown.rows.length));
    expect(shown.rows.length).toBeGreaterThanOrEqual(26 + Math.floor((plan.band[1] - plan.band[0]) / UNIT) - 1);
    // Where two pictures meet a line may be doubled or missing, no more.
    for (const h of shown.heights.slice(0, -1)) expect(Math.abs(h - 8)).toBeLessThanOrEqual(1);
  });

  it('is joined when it is scrolled by a row at a time, and back', () => {
    const way = [0, 1, 2, 3, 4, 5, 4, 3, 5, 6, 7, 9, 10, 13];
    const { plan, stored, f, tracking } = follow(way.map((t) => unevenScreen(t, UNIT)));
    expect(tracking.every(Boolean)).toBe(true);
    expect(f.parts).toBe(1);
    const shown = marksShown(paint(plan, stored));
    expect(shown.rows).toEqual(until(13).slice(0, shown.rows.length));
    expect(shown.rows.length).toBeGreaterThanOrEqual(13 + Math.floor((plan.band[1] - plan.band[0]) / UNIT) - 1);
  });

  it('is joined at other heights of row too', () => {
    for (const unit of [26.25, 22.5, 17.6, 33.33]) {
      const way = [0, 1, 4, 5, 8, 11].map((t) => Math.round((t * 27.5) / unit));
      const { plan, stored, f, tracking } = follow(way.map((t) => unevenScreen(t, unit, 140)));
      expect(tracking.every(Boolean), `rows of ${unit}`).toBe(true);
      expect(f.parts, `rows of ${unit}`).toBe(1);
      const shown = marksShown(paint(plan, stored));
      const last = way[way.length - 1];
      expect(shown.rows, `rows of ${unit}`).toEqual(Array.from({ length: shown.rows.length }, (_, i) => i));
      expect(shown.rows.length, `rows of ${unit}`).toBeGreaterThanOrEqual(last + Math.floor((plan.band[1] - plan.band[0]) / unit) - 1);
    }
  });

  it('is followed sideways as well', () => {
    const { plan, stored, f, tracking } = follow(tops.slice(0, 5).map((t) => turned(unevenScreen(t, UNIT))), new Follower(), H, W);
    expect(tracking.every(Boolean)).toBe(true);
    expect(f.parts).toBe(1);
    expect(plan.axis).toBe('x');
    expect(f.uneven).toBeGreaterThan(0);
    expect(plan.across).toEqual([LEFT, RIGHT + 2]);
    expect(Math.abs(plan.frames[4].pos - 16 * UNIT)).toBeLessThanOrEqual(2.5);
    void stored;
  });

  it('still leaves a gap when it moved further than a screen', () => {
    const { f, tracking } = follow([0, 3, 30, 33].map((t) => unevenScreen(t, UNIT)));
    expect(f.parts).toBe(2);
    expect(tracking).toEqual([true, true, false, true]);
  });

  it('is told from a sheet that stands still while cells change in it', () => {
    // The same rows, with other things in two of them: nothing moved, so nothing may be joined a line or two away.
    const a = unevenScreen(4, UNIT), b = unevenScreen(4, UNIT);
    for (let r = 5; r < 8; r += 2) {
      const y = TOP + Math.round((r - 4) * UNIT);
      for (let j = y + 7; j < y + 13; j++) for (let i = LEFT + COL + 6; i < LEFT + COL + 60; i++) b[j * W + i] = rgb(20, 20, 20);
    }
    const { f, plan } = follow([a, b]);
    expect(f.parts).toBe(1);
    expect(f.uneven).toBe(0);
    expect(plan.frames.every((k) => k.pos === 0)).toBe(true);
  });
});

describe('the pieces', () => {
  it('are given in page pixels when the pictures are larger than the page', () => {
    const plan: FollowPlan = { axis: 'y', w: 200, h: 100, band: [20, 80], across: [0, 200], frames: [{ index: 0, part: 0, pos: 0 }, { index: 1, part: 0, pos: 30 }] };
    const { ops, size } = followOps(plan, 2);
    expect(size).toEqual({ w: 100, h: 65 });
    expect(ops).toEqual([
      { frame: 0, sx: 0, sy: 0, sw: 100, sh: 10, dx: 0, dy: 0 },
      { frame: 0, sx: 0, sy: 10, sw: 100, sh: 15, dx: 0, dy: 10 },
      { frame: 1, sx: 0, sy: 10, sw: 100, sh: 30, dx: 0, dy: 25 },
      { frame: 1, sx: 0, sy: 40, sw: 100, sh: 10, dx: 0, dy: 55 },
    ]);
  });
});
