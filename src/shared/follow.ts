// "Follow my scrolling": joins pictures of a page that someone scrolls by hand. It is for pages
// that cannot be scrolled from outside: a sheet or a document that an app draws itself, a frame
// that belongs to another site, the browser's PDF viewer. Nothing in here knows how the page
// scrolls. Two pictures taken one after the other say it themselves: the part of the second that
// shows what the first already showed, only further up, tells how far the content moved. What
// never moves (a toolbar above, a status bar below, a panel at the side) is kept once.
//
// Pure arithmetic on pixels. No browser APIs in here.
import type { DrawOp } from './types';

/** The direction the content moves in: 'y' when it is scrolled up and down, 'x' for left and right. */
export type Axis = 'y' | 'x';

/** A line of pixels is cut into this many stretches, and each stretch is averaged. */
export const BINS = 96;
/** Averages are kept times four, so that a small difference is not rounded away. */
const UNIT = 4;
/** Two averages this close are the same: a level and a half of brightness. */
const NEAR = 6;
/** How many changes from one line to the next have to be found again before two pictures are taken to show the same content. */
const MIN_HITS = 5;
/** And how many when nothing says that the two pictures show the same place at all. */
const SURE_HITS = 12;

/** A picture reduced to what the matching needs: a few averages for every row and for every column. */
export interface Sig {
  w: number; h: number;
  /** Stretches in a row, and in a column. */
  bx: number; by: number;
  rows: Uint16Array;
  cols: Uint16Array;
}

export function signature(px: Uint8ClampedArray | Uint8Array, w: number, h: number): Sig {
  const bx = Math.min(BINS, w), by = Math.min(BINS, h);
  const binX = new Uint16Array(w), binY = new Uint16Array(h);
  const inX = new Uint32Array(bx), inY = new Uint32Array(by);
  for (let x = 0; x < w; x++) { binX[x] = Math.floor((x * bx) / w); inX[binX[x]]++; }
  for (let y = 0; y < h; y++) { binY[y] = Math.floor((y * by) / h); inY[binY[y]]++; }
  const rowSum = new Float64Array(h * bx), colSum = new Float64Array(w * by);
  let i = 0;
  for (let y = 0; y < h; y++) {
    const r = y * bx, cy = binY[y];
    for (let x = 0; x < w; x++, i += 4) {
      const light = px[i] * 77 + px[i + 1] * 150 + px[i + 2] * 29;
      rowSum[r + binX[x]] += light;
      colSum[x * by + cy] += light;
    }
  }
  const rows = new Uint16Array(h * bx), cols = new Uint16Array(w * by);
  for (let y = 0; y < h; y++) for (let k = 0; k < bx; k++) rows[y * bx + k] = Math.round((rowSum[y * bx + k] * UNIT) / (256 * inX[k]));
  for (let x = 0; x < w; x++) for (let k = 0; k < by; k++) cols[x * by + k] = Math.round((colSum[x * by + k] * UNIT) / (256 * inY[k]));
  return { w, h, bx, by, rows, cols };
}

/** The lines that lie across the direction of movement: rows when the content moves up and down. */
interface Lines { n: number; bins: number; v: Uint16Array }
const linesOf = (s: Sig, axis: Axis): Lines => (axis === 'y' ? { n: s.h, bins: s.bx, v: s.rows } : { n: s.w, bins: s.by, v: s.cols });

function same(a: Lines, i: number, b: Lines, j: number, k0: number, k1: number): boolean {
  const p = i * a.bins, q = j * b.bins;
  for (let k = k0; k < k1; k++) { const d = a.v[p + k] - b.v[q + k]; if (d > NEAR || d < -NEAR) return false; }
  return true;
}

/** The same, for stretches that are not side by side. */
function sameIn(a: Lines, i: number, b: Lines, j: number, ks: number[]): boolean {
  const p = i * a.bins, q = j * b.bins;
  for (let n = 0; n < ks.length; n++) { const d = a.v[p + ks[n]] - b.v[q + ks[n]]; if (d > NEAR || d < -NEAR) return false; }
  return true;
}

const span = (from: number, to: number): number[] => Array.from({ length: Math.max(0, to - from) }, (_, i) => from + i);

interface Steps { any: Uint8Array; rare: Uint8Array }

/**
 * Where a picture can tell where its content is, going by the stretches `ks`: at the lines that
 * differ from the line before them (the upper edge of a letter, the end of a bar, a rule). Lines
 * that are all the same say nothing about where they lie, because moved a little they look as
 * before: a scrollbar's handle, a filled cell. `any` marks every such change. `rare` marks those
 * that are found at most twice in the picture, going by the line before and the line itself: a
 * grid changes in the same way at every one of its lines, so one of them fits wherever another was.
 */
function steps(l: Lines, ks: number[]): Steps {
  const code = new Int32Array(l.n);
  for (let y = 0; y < l.n; y++) {
    let h = 0x811c9dc5;
    const p = y * l.bins;
    for (let n = 0; n < ks.length; n++) h = Math.imul(h ^ (l.v[p + ks[n]] >> 4), 0x01000193);
    code[y] = h;
  }
  const any = new Uint8Array(l.n), rare = new Uint8Array(l.n), id = new Int32Array(l.n);
  const seen = new Map<number, number>();
  for (let y = 1; y < l.n; y++) {
    if (sameIn(l, y, l, y - 1, ks)) continue;
    any[y] = 1;
    id[y] = Math.imul(code[y - 1], 0x01000193) ^ Math.imul(code[y], 0x85ebca6b);
    seen.set(id[y], (seen.get(id[y]) ?? 0) + 1);
  }
  for (let y = 1; y < l.n; y++) if (any[y] && seen.get(id[y])! <= 2) rare[y] = 1;
  return { any, rare };
}

/** Whether the change at line y of b is found at line j of a: the line before it and the line itself. */
const stepAt = (b: Lines, y: number, a: Lines, j: number, ks: number[]): boolean => sameIn(b, y, a, j, ks) && sameIn(b, y - 1, a, j - 1, ks);

interface Changed {
  /** The stretches in which many lines changed. */
  k0: number; k1: number;
  /** The lines in which any of those stretches changed. */
  lo: number; hi: number;
  /** The lines in which many of them changed: the part that changed as a whole. */
  coreLo: number; coreHi: number;
  /** One entry for every stretch of every line: 1 where the two pictures differ. */
  diff: Uint8Array;
  /** How many lines there are. */
  n: number;
}

/**
 * Where two pictures differ. A change in a few lines of one stretch (a text cursor that blinks, a
 * clock) does not widen the range of stretches, and a line in which little changed does not widen
 * the core. Null when nothing differs that the averages can tell.
 */
function changed(a: Lines, b: Lines): Changed | null {
  const { bins, n } = a;
  const per = new Uint32Array(bins), diff = new Uint8Array(n * bins);
  for (let y = 0; y < n; y++) {
    const o = y * bins;
    for (let k = 0; k < bins; k++) { const d = a.v[o + k] - b.v[o + k]; if (d > NEAR || d < -NEAR) { per[k]++; diff[o + k] = 1; } }
  }
  let most = 0;
  for (let k = 0; k < bins; k++) if (per[k] > most) most = per[k];
  if (!most) return null;
  const busy = Math.max(2, Math.ceil(most * 0.15));
  let k0 = 0, k1 = bins;
  while (per[k0] < busy && k0 < bins - 1) k0++;
  while (per[k1 - 1] < busy && k1 - 1 > k0) k1--;
  const inLine = new Uint32Array(n);
  let mostInLine = 0;
  for (let y = 0; y < n; y++) {
    let count = 0;
    for (let k = k0; k < k1; k++) count += diff[y * bins + k];
    inLine[y] = count;
    if (count > mostInLine) mostInLine = count;
  }
  if (!mostInLine) return null;
  const busyLine = Math.max(1, Math.ceil(mostInLine * 0.15));
  let lo = 0, hi = n, coreLo = 0, coreHi = n;
  while (!inLine[lo]) lo++;
  while (!inLine[hi - 1]) hi--;
  while (inLine[coreLo] < busyLine) coreLo++;
  while (inLine[coreHi - 1] < busyLine) coreHi--;
  return { k0, k1, lo, hi, coreLo, coreHi, diff, n };
}

/**
 * The changes in b that are asked where the content went, going by the stretches `ks`: those in
 * the lines that differ between the two pictures and the one right after them, where the changed
 * part ends. What stands exactly where it stood in a is left out, it has gone nowhere. With
 * `loose` every change is asked, otherwise only the rare ones.
 */
function asked(a: Lines, b: Lines, c: Changed, ks: number[], loose: boolean): number[] {
  const t = steps(b, ks);
  const all: number[] = [];
  for (let y = Math.max(1, c.lo); y <= Math.min(b.n - 1, c.hi); y++) if ((t.rare[y] || (loose && t.any[y])) && !stepAt(b, y, a, y, ks)) all.push(y);
  const stride = Math.ceil(all.length / 600);
  return stride > 1 ? all.filter((_, i) => i % stride === 0) : all;
}

interface Fit { s: number; hits: number }

/**
 * Whether the change at line y of b, taken to have come from line j of a, has to be found there.
 * In the part that changed as a whole it has to. At its edges it need not: the line may belong to
 * a toolbar in which something else changed.
 */
const mustFit = (c: Changed, y: number, j: number): boolean => y >= c.coreLo && y <= c.coreHi && j >= c.coreLo && j <= c.coreHi;

/** The first place in a rising list that holds `v` or more. */
function firstAtLeast(list: Int32Array, v: number): number {
  let lo = 0, hi = list.length;
  while (lo < hi) { const mid = (lo + hi) >> 1; if (list[mid] < v) lo = mid + 1; else hi = mid; }
  return lo;
}

/**
 * The distances that the stretches `ks` say the content moved by: an s fits when what changes at
 * line y of b changed in the same way at line y + s of a. This only puts distances forward, so it
 * is easily pleased: `share` of the changes asked have to agree (half of them, as a rule),
 * counted from the first that agrees to the last. On rows that all look alike many distances
 * do, so there nearly all have to.
 *
 * `paired` holds the distances s for which a change is found at s or one line further, for
 * content that does not move as one (see `unevenly`).
 *
 * Every distance is tried on every change asked, which is most of the work of joining two
 * pictures. So each change is first looked at in the one stretch where it is largest, and only
 * a line of a that shows the same there is compared in full.
 */
function fits(a: Lines, b: Lines, c: Changed, ks: number[], list: number[], share: number, pairs: boolean): { whole: Fit[]; paired: Fit[] } {
  const whole: Fit[] = [], paired: Fit[] = [];
  const count = list.length;
  if (count < MIN_HITS) return { whole, paired };
  const bins = a.bins, av = a.v, bv = b.v;
  // What moved lies in the changed lines before and after, so it cannot have moved further than they reach.
  const reach = c.hi - c.lo, first = Math.max(1, c.lo), last = Math.min(a.n - 1, c.hi);
  const ys = Int32Array.from(list);
  const at = new Int32Array(count), here = new Int32Array(count), before = new Int32Array(count), core = new Uint8Array(count);
  for (let i = 0; i < count; i++) {
    const p = ys[i] * bins;
    let most = -1;
    for (let n = 0; n < ks.length; n++) { const d = Math.abs(bv[p + ks[n]] - bv[p - bins + ks[n]]); if (d > most) { most = d; at[i] = ks[n]; } }
    here[i] = bv[p + at[i]];
    before[i] = bv[p - bins + at[i]];
    core[i] = ys[i] >= c.coreLo && ys[i] <= c.coreHi ? 1 : 0;
  }
  // Which changes were found one line further on, at the distance tried just before.
  let was = new Uint8Array(count), now = new Uint8Array(count);
  for (let s = reach; s >= -reach; s--) {
    const from = firstAtLeast(ys, first - s), to = firstAtLeast(ys, last - s + 1);
    let hits = 0, misses = 0, open = 0, hits2 = 0, misses2 = 0, open2 = 0;
    for (let i = from; i < to; i++) {
      const y = ys[i], j = y + s, q = j * bins + at[i];
      let hit = 0;
      let d = here[i] - av[q];
      if (d <= NEAR && d >= -NEAR) { d = before[i] - av[q - bins]; if (d <= NEAR && d >= -NEAR && stepAt(b, y, a, j, ks)) hit = 1; }
      now[i] = hit;
      const must = core[i] === 1 && j >= c.coreLo && j <= c.coreHi;
      if (hit) { hits++; misses += open; open = 0; } else if (hits && must) open++;
      if (hit || was[i]) { hits2++; misses2 += open2; open2 = 0; } else if (hits2 && must) open2++;
    }
    // Standing still explains no change.
    if (s !== 0 && hits >= MIN_HITS && hits >= (hits + misses) * share) whole.push({ s, hits });
    if (pairs && hits2 >= MIN_HITS && hits2 >= (hits2 + misses2) * share) paired.push({ s, hits: hits2 });
    const spare = was;
    was = now;
    now = spare;
    now.fill(0);
  }
  return { whole, paired };
}

const far = (v: number, w: number): boolean => v - w > NEAR || w - v > NEAR;

/**
 * How much of what changed between the pictures a distance explains. Taking b to show a's content
 * moved by `s`, what is now at line y came from line y + s. Where both of those places changed,
 * the two either show the same thing (yes) or they do not (no). Places that look as they did
 * before say nothing: a toolbar stands still, and a grid looks the same after it moved. Neither
 * does paper that is found where paper was.
 */
function explained(a: Lines, b: Lines, c: Changed, s: number, pb: Uint16Array, k0 = c.k0, k1 = c.k1, uneven = false): { yes: number; no: number } {
  let yes = 0, no = 0;
  const y0 = Math.max(c.lo, c.lo - s), y1 = Math.min(c.hi, c.hi - s);
  // When the lines of a were set where an uneven movement put them, the place a line came from is this one or the next.
  const next = uneven ? a.bins : 0;
  for (let y = y0; y < y1; y++) {
    const p = y * b.bins, q = (y + s) * a.bins;
    for (let k = k0; k < k1; k++) {
      if (!c.diff[p + k]) continue;
      const v = b.v[p + k];
      // What does not fit counts only where the place it should have come from changed as well:
      // something that stays put over the page (a button that floats) hides what scrolls under it.
      if (far(v, a.v[q + k])) { if (c.diff[q + k] || c.diff[q + next + k]) no++; } else if (far(v, pb[k])) yes++;
    }
  }
  return { yes, no };
}

/**
 * How well the pictures agree when b is taken to show a's content moved by `s`, counted where
 * something is drawn: for every stretch, the places that agree and the places that do not, over
 * the lines [from, to) of b. Paper on paper says nothing either way.
 */
function agreement(a: Lines, b: Lines, c: Changed, s: number, pa: Uint16Array, pb: Uint16Array, from: number, to: number): { yes: Uint32Array; no: Uint32Array } {
  const yes = new Uint32Array(a.bins), no = new Uint32Array(a.bins);
  const y0 = Math.max(from, 0, -s), y1 = Math.min(to, b.n, a.n - s);
  for (let y = y0; y < y1; y++) {
    const p = y * b.bins, q = (y + s) * a.bins;
    for (let k = c.k0; k < c.k1; k++) {
      const vb = b.v[p + k], va = a.v[q + k];
      if (!far(vb, pb[k]) && !far(va, pa[k])) continue;
      if (far(va, vb)) no[k]++; else yes[k]++;
    }
  }
  return { yes, no };
}

/** Lines [top, bottom) that both pictures have, as the lines of b that show, moved by `s`, what a showed there too. */
const ofB = (r: { top: number; bottom: number }, s: number): [number, number] => [Math.max(r.top, r.top - s), Math.min(r.bottom, r.bottom - s)];

interface Shift {
  s: number; unsure: boolean;
  /** How many changes were found where it says, and how clean a fit it is (see `judge`). */
  found: number; clean: number;
  /** The lines that are known to have moved, from the first change that is found again to the last. */
  top: number; bottom: number;
  /** As far as the lines before and after them go along. */
  topOut: number; bottomOut: number;
  /** The stretches that moved, from the first to one past the last. */
  k0: number; k1: number;
}

/**
 * How far the content moved between picture `a` and picture `b`: the s for which line y of b
 * shows what line y + s of a showed, positive when the page was scrolled on (down, or to the
 * right), and the lines [top, bottom) that moved by it.
 *
 * Not everything in the changed part moves alike. A scrollbar's handle goes its own, shorter way,
 * and a panel may not move at all. So the changed stretches are first asked in groups, and each
 * group puts forward the distances that some of its own changes fit. Then every distance put
 * forward is tried on the page as a whole. It holds when, in the stretches that look as if they
 * moved by it, nearly all the changes are found where it says, and when it explains at least
 * three quarters of what changed. A row that happens to be on the page twice fits a distance
 * too, but nothing else on the page goes along with it.
 *
 * A distance that leaves next to nothing unexplained, and for which next to no change is missing,
 * is taken before one that does not. On rows that all look alike several distances are like
 * that. The one with the most to show for it is taken, which is the shortest, and `unsure` says
 * that it is a guess.
 */
function findShift(a: Lines, b: Lines, c: Changed, put: Put): Shift | null {
  const pa = paper(a, c.k0, c.k1), pb = paper(b, c.k0, c.k1);
  const held: Held[] = [];
  for (const s of put.whole) { const h = judge(a, a, b, c, s, put.loose, pa, pb); if (h) held.push(h); }
  return settle(a, b, c, held, put.loose, pa, pb);
}

/** The distances put forward for two pictures: single ones, and pairs a line apart (named by the shorter). */
interface Put { whole: Set<number>; paired: Set<number>; loose: boolean }

function putForward(a: Lines, b: Lines, c: Changed, guess = true): Put {
  const groupBins = groupsOf(c);
  const whole = new Set<number>(), paired = new Set<number>();
  const top = (f: Fit[]) => f.sort((p, q) => q.hits - p.hits || Math.abs(p.s) - Math.abs(q.s)).slice(0, 3);
  let lists = groupBins.map((ks) => asked(a, b, c, ks, false));
  groupBins.forEach((ks, g) => {
    const f = fits(a, b, c, ks, lists[g], 0.5, true);
    top(f.whole).forEach((x) => whole.add(x.s));
    top(f.paired).forEach((x) => paired.add(x.s));
  });
  let loose = false;
  if (guess && !whole.size && lists.every((l) => l.length < MIN_HITS)) {
    // Nothing rare to go by: a page whose rows all look alike. Every change is asked.
    loose = true;
    lists = groupBins.map((ks) => asked(a, b, c, ks, true));
    groupBins.forEach((ks, g) => fits(a, b, c, ks, lists[g], 0.9, false).whole.sort((p, q) => Math.abs(p.s) - Math.abs(q.s)).slice(0, 6).forEach((f) => whole.add(f.s)));
  }
  return { whole, paired, loose };
}

/** The changed stretches in up to six groups of neighbours, each of which is asked on its own. */
function groupsOf(c: Changed): number[][] {
  const width = c.k1 - c.k0;
  const groups = Math.max(1, Math.min(6, Math.floor(width / 6)));
  return Array.from({ length: groups }, (_, g) => span(c.k0 + Math.floor((g * width) / groups), c.k0 + Math.floor(((g + 1) * width) / groups)));
}

/**
 * The stretches in which what is drawn agrees when b is taken to have moved by s, over the lines
 * [from, to) of b. A stretch with nothing drawn in it is left out: it goes along with anything,
 * and it may be the empty track of a scrollbar.
 */
function movingBins(at: Lines, b: Lines, c: Changed, s: number, pa: Uint16Array, pb: Uint16Array, from: number, to: number): number[] {
  const g = agreement(at, b, c, s, pa, pb, from, to);
  return span(c.k0, c.k1).filter((k) => g.yes[k] > 0 && g.no[k] <= (g.yes[k] + g.no[k]) * 0.2);
}

/** The stretches next to one of `ks` that are not among them and in which the pictures differ. */
function besideOf(ks: number[], c: Changed): number[] {
  const bins = c.diff.length / c.n;
  const moving = new Uint8Array(bins + 2);
  for (const k of ks) moving[k + 1] = 1;
  const out: number[] = [];
  for (let k = c.k0; k < c.k1; k++) if (!moving[k + 1] && (moving[k] || moving[k + 2])) out.push(k);
  return out;
}

/**
 * Whether, beside the change found at line y of b (line y + s of a), a stretch that changed shows
 * something else in the two pictures. A row of writing is looked at as a whole: from line y up
 * and down for as long as the stretch next to it, which did move, has something drawn in it.
 */
function clashesBeside(at: Lines, b: Lines, c: Changed, y: number, s: number, beside: number[], moving: Uint8Array, pb: Uint16Array, uneven: boolean): boolean {
  const bins = b.bins, reach = 48, next = uneven ? bins : 0;
  for (const k of beside) for (const m of [k - 1, k + 1]) {
    if (m < 0 || m >= bins || !moving[m]) continue;
    const ink = (line: number) => far(b.v[line * bins + m], pb[m]);
    if (!ink(y) && !ink(y - 1)) continue;
    let y0 = ink(y - 1) ? y - 1 : y, y1 = ink(y) ? y : y - 1;
    while (y0 > c.lo && y0 > y - reach && y0 + s > 0 && ink(y0 - 1)) y0--;
    while (y1 < c.hi - 1 && y1 < y + reach && y1 + s < at.n - 1 && ink(y1 + 1)) y1++;
    for (let line = y0; line <= y1; line++) {
      const j = line + s;
      if (j < 0 || j >= at.n - 1) continue;
      // One of the two places changed, so this is no panel that stays put over the page.
      if ((c.diff[line * bins + k] || c.diff[j * bins + k] || c.diff[j * bins + next + k]) && far(b.v[line * bins + k], at.v[j * bins + k])) return true;
    }
  }
  return false;
}

/** A distance that holds on the page as a whole: how many changes are found where it says, in which stretches, and how clean a fit it is. */
interface Held { s: number; found: number; ks: number[]; clean: number; at: Lines }

/**
 * Tries a distance on the page as a whole. `at` holds the lines b is compared with s further on:
 * those of a, or those of a set where an uneven movement put them (see `uneven`).
 */
function judge(a: Lines, at: Lines, b: Lines, c: Changed, s: number, loose: boolean, pa: Uint16Array, pb: Uint16Array): Held | null {
  const ks = movingBins(at, b, c, s, pa, pb, ...ofB({ top: c.coreLo, bottom: c.coreHi }, s));
  if (!ks.length) return null;
  const first = Math.max(1, c.lo), last = Math.min(a.n - 1, c.hi);
  // The stretches right beside those that moved which changed without moving along.
  const beside = besideOf(ks, c), uneven = at !== a;
  const moving = new Uint8Array(b.bins);
  for (const k of ks) moving[k] = 1;
  let n = 0, found = 0;
  // The changes found come in runs, one for every row of writing. `torn` counts the runs beside
  // which, in the same lines, something else changed that does not fit.
  let runs = 0, torn = 0, lastY = -9, tearing = false;
  for (const y of asked(a, b, c, ks, loose)) {
    const j = y + s;
    if (j < first || j > last) continue;
    if (!stepAt(b, y, at, j, ks)) { if (mustFit(c, y, j)) n++; continue; }
    n++; found++;
    if (y - lastY > 2) { runs++; tearing = false; }
    lastY = y;
    if (!tearing && beside.length && clashesBeside(at, b, c, y, s, beside, moving, pb, uneven)) { tearing = true; torn++; }
  }
  const e = explained(at, b, c, s, pb, c.k0, c.k1, uneven);
  if (found < MIN_HITS || found < n * 0.75 || !e.yes || e.yes < e.no * 3) return null;
  // Row numbers on an empty sheet: a hundred rows further on, their last two digits are the same
  // again and the one before them is not. Digits of one number stand side by side in the same
  // lines, so a fit that is torn like that in most of its rows is none. A scrollbar beside the
  // page tears only the few rows its handle stands next to.
  if (runs >= 4 && torn * 2 >= runs) return null;
  // What moves is one piece. A scrollbar beside it goes its own way, but a stretch in the middle
  // of it that changed and does not fit means the rest fits by chance: row numbers whose last
  // digits agree again some rows further on while the digits before them do not.
  const inner = explained(at, b, c, s, pb, ks[0], ks[ks.length - 1] + 1, uneven);
  if (inner.yes < inner.no * 8) return null;
  // How clean a fit it is: 2 when next to nothing is left unexplained and next to no change is missing, 1 for the first alone.
  const whole = e.no * 20 <= e.yes + e.no;
  return { s, found, ks, clean: whole ? (found >= n * 0.95 ? 2 : 1) : 0, at };
}

/** Picks among the distances that hold, and finds the lines and stretches that moved by the one picked. */
function settle(a: Lines, b: Lines, c: Changed, all: Held[], loose: boolean, pa: Uint16Array, pb: Uint16Array): Shift | null {
  if (!all.length) return null;
  const cleanest = all.reduce((m, x) => Math.max(m, x.clean), 0);
  const held = all.filter((x) => x.clean === cleanest);
  // Of two distances that have as much to show the shorter is taken, and of a step back and a step on the step on.
  const most = held.reduce((m, x) => Math.max(m, x.found), 0);
  const best = held.filter((x) => x.found >= most * 0.97).sort((p, q) => Math.abs(p.s) - Math.abs(q.s) || q.s - p.s)[0];
  const unsure = held.some((x) => Math.abs(x.s - best.s) > 2 && x.found >= best.found * 0.5);
  const s = best.s, at = best.at;
  // The lines that moved, and then once more going only by them.
  let ext = extent(at, b, c, s, best.ks, loose);
  if (!ext) return null;
  const moved = movingBins(at, b, c, s, pa, pb, ...ofB(ext, s));
  if (!moved.length) return null;
  ext = extent(at, b, c, s, moved, loose) ?? ext;
  // Further out, as long as every line still shows what the other picture showed s away. Lines
  // with nothing rare on them are part of what scrolls too: the blank top of a row, a rule.
  let [y0, y1] = ofB(ext, s);
  while (y0 > 0 && y0 + s > 0 && sameIn(b, y0 - 1, at, y0 - 1 + s, moved)) y0--;
  while (y1 < b.n && y1 + s < a.n && sameIn(b, y1, at, y1 + s, moved)) y1++;
  return { s, unsure, found: best.found, clean: best.clean, ...ext, topOut: Math.min(y0, y0 + s), bottomOut: Math.max(y1, y1 + s), k0: moved[0], k1: moved[moved.length - 1] + 1 };
}

/**
 * The lines of a, set where an uneven movement of `s` or one more took them. A sheet whose rows
 * do not come to a whole number of screen pixels (at some zoom levels) is drawn with rows of two
 * heights, a pixel apart, so that its lines stay sharp. Scrolled, such a sheet does not move as
 * one: some of its rows go s lines and the others s + 1. So every line of b is compared with the
 * line s away in a and with the one after that, and takes the one it is nearer to. A line that is
 * as near to both stays with the line before it, for rows move whole. `extra` tells which lines
 * took the one after.
 */
function unevenly(a: Lines, b: Lines, c: Changed, s: number): { at: Lines; extra: Uint8Array } {
  const v = a.v.slice(), extra = new Uint8Array(b.n);
  const bins = a.bins;
  let d = 0;
  for (let y = 0; y < b.n; y++) {
    const j = y + s;
    if (j < 0 || j + 1 >= a.n) continue;
    const p = y * bins, q = j * bins;
    let near = 0, next = 0;
    for (let k = c.k0; k < c.k1; k++) { const x = b.v[p + k]; near += Math.abs(x - a.v[q + k]); next += Math.abs(x - a.v[q + bins + k]); }
    if (next < near) d = 1; else if (near < next) d = 0;
    extra[y] = d;
    if (d) v.set(a.v.subarray(q + bins, q + 2 * bins), q);
  }
  return { at: { n: a.n, bins, v }, extra };
}

interface Uneven extends Shift {
  /** The shorter of the two distances, and for every line of b whether it went one further. */
  base: number; extra: Uint8Array;
}

/**
 * How far the content moved when it did not move as one (see `unevenly`): tried when no single
 * distance holds. `put` names the pairs of distances to try, each by the shorter of the two.
 */
function findUneven(a: Lines, b: Lines, c: Changed, put: Iterable<number>): Uneven | null {
  const pa = paper(a, c.k0, c.k1), pb = paper(b, c.k0, c.k1);
  let best: { h: Held; extra: Uint8Array } | null = null;
  const all: Held[] = [];
  for (const s of put) {
    const { at, extra } = unevenly(a, b, c, s);
    const h = judge(a, at, b, c, s, false, pa, pb);
    if (!h) continue;
    all.push(h);
    if (!best || h.clean > best.h.clean || (h.clean === best.h.clean && (h.found > best.h.found || (h.found === best.h.found && Math.abs(s) < Math.abs(best.h.s))))) best = { h, extra };
  }
  if (!best) return null;
  const shift = settle(a, b, c, [best.h], false, pa, pb);
  if (!shift) return null;
  // The distance the picture is placed by is the one most of its lines went.
  const [y0, y1] = ofB(shift, shift.s);
  let further = 0;
  for (let y = y0; y < y1; y++) further += best.extra[y];
  const base = shift.s;
  const unsure = all.some((x) => Math.abs(x.s - base) > 2 && x.found >= best!.h.found * 0.5);
  return { ...shift, s: base + (further * 2 > y1 - y0 ? 1 : 0), unsure, base, extra: best.extra };
}

/**
 * The lines that moved together by `s`: from the first to the last change in b that a shows s
 * further on, as [top, bottom) in the coordinates both pictures share. A lone change that happens
 * to fit does not count, most of the changes after it (or before it) have to fit too.
 */
function extent(a: Lines, b: Lines, c: Changed, s: number, ks: number[], loose: boolean): { top: number; bottom: number } | null {
  if (!ks.length) return null;
  const t = steps(b, ks);
  const ys: number[] = [], ok: boolean[] = [];
  const y0 = Math.max(1, c.lo), y1 = Math.min(a.n - 1, c.hi);
  for (let y = y0; y <= y1; y++) {
    const j = y + s;
    if (j < y0 || j > y1) continue;
    if (t.rare[y] || (loose && t.any[y])) { ys.push(y); ok.push(stepAt(b, y, a, j, ks)); }
  }
  const dense = (i: number, step: number) => {
    let good = 0, seen = 0;
    for (let j = i; j >= 0 && j < ys.length && seen < 6; j += step) { seen++; if (ok[j]) good++; }
    return good >= Math.min(4, seen);
  };
  let first = -1, last = -1;
  for (let i = 0; i < ys.length && first < 0; i++) if (ok[i] && dense(i, 1)) first = i;
  for (let i = ys.length - 1; i >= 0 && last < 0; i--) if (ok[i] && dense(i, -1)) last = i;
  if (first < 0 || last < first) return null;
  return { top: Math.min(ys[first] - 1, ys[first] - 1 + s), bottom: Math.max(ys[last], ys[last] + s) + 1 };
}

/** For every stretch, the value most lines have there: the paper that things are drawn on. */
function paper(l: Lines, k0: number, k1: number): Uint16Array {
  const out = new Uint16Array(l.bins), seen = new Uint32Array(256 * UNIT + 1);
  for (let k = k0; k < k1; k++) {
    seen.fill(0);
    let most = 0;
    for (let y = 0; y < l.n; y++) { const v = l.v[y * l.bins + k]; if (++seen[v] > most) { most = seen[v]; out[k] = v; } }
  }
  return out;
}

/** In how many separate places along the lines the pictures differ, going by the stretches that changed. */
function places(c: Changed): number {
  const bins = c.diff.length / c.n;
  let count = 0, open = false;
  for (let y = c.lo; y < c.hi; y++) {
    let any = false;
    for (let k = c.k0; k < c.k1 && !any; k++) any = c.diff[y * bins + k] === 1;
    if (any && !open) count++;
    open = any;
  }
  return count;
}

/**
 * How many things that can be told apart stand in b where they stood in a: going by the stretches
 * in which nothing changed in the lines that did, a change of line that the picture shows at most
 * twice. (A stretch in which a little changed is left out: the handle of a scrollbar that moved a
 * few pixels would make every line it stands beside look like no other.)
 */
function stayed(a: Lines, b: Lines, c: Changed): number {
  const bins = a.bins, ks: number[] = [];
  for (let k = 0; k < bins; k++) {
    let any = false;
    for (let y = c.lo; y < c.hi && !any; y++) any = c.diff[y * bins + k] === 1;
    if (!any) ks.push(k);
  }
  if (!ks.length) return 0;
  const t = steps(b, ks);
  let count = 0;
  for (let y = Math.max(1, c.lo); y < c.hi; y++) if (t.rare[y] && stepAt(b, y, a, y, ks)) count++;
  return count;
}

/**
 * Whether two pictures that fit no movement still show the page in the same place: little
 * changed, or things appeared where there was only paper (a sheet that fills in its cells a
 * moment after it stops) while what was there before is still there. A different screen
 * altogether puts other things where things were.
 */
function inPlace(a: Lines, b: Lines, c: Changed): boolean {
  const pa = paper(a, c.k0, c.k1), pb = paper(b, c.k0, c.k1);
  let kept = 0, fills = 0, clears = 0, clashes = 0;
  for (let y = c.lo; y < c.hi; y++) {
    if (same(a, y, b, y, c.k0, c.k1)) continue;
    const o = y * a.bins;
    for (let k = c.k0; k < c.k1; k++) {
      const va = a.v[o + k], vb = b.v[o + k];
      const inkA = far(va, pa[k]), inkB = far(vb, pb[k]);
      if (!inkA && !inkB) continue;
      if (!far(va, vb)) kept++;
      else if (inkA && inkB) {
        // Something drawn in both. More of it than before is a thing that appeared next to what was
        // there (words in a cell whose border was drawn already), less of it a thing that went.
        const was = Math.abs(va - pa[k]), is = Math.abs(vb - pb[k]);
        if ((va < pa[k]) !== (vb < pb[k])) clashes++; else if (is > was + NEAR) fills++; else if (was > is + NEAR) clears++; else clashes++;
      } else if (inkB) fills++; else clears++;
    }
  }
  if (fills + clears + clashes <= 24) return true;
  // A small part of the picture changed: one thing in it (a selection, a value), if the changes
  // lie in a few places. Changes in line after line down a narrow strip are also what the row
  // numbers of an empty sheet look like after a jump. So then the page stands where it stood
  // only if something on it that can be told apart is still where it was.
  if ((c.hi - c.lo) * (c.k1 - c.k0) <= a.n * a.bins * 0.06) return places(c) <= 6 || stayed(a, b, c) >= MIN_HITS;
  // Things appeared, and next to nothing went away or turned into something else. On a sheet whose
  // rows all look alike a jump by whole rows leaves most things as they were too, but there a good
  // part of what comes also goes: the row numbers.
  return fills >= 8 && clashes + clears <= (fills + kept) * 0.15 && (clashes + clears) * 5 <= fills;
}

/**
 * For every position across the direction of movement (every column, when the content moves up
 * and down): whether its pixels moved by `s` along with the lines [top, bottom). A panel at the
 * side does not, and neither does a scrollbar, whose handle moves at its own pace. `extra` marks
 * the lines of b that went one further than s, when the content did not move as one.
 */
function movedAcross(a: Uint32Array, b: Uint32Array, w: number, h: number, axis: Axis, s: number, top: number, bottom: number, extra?: Uint8Array): Uint8Array {
  const across = axis === 'y' ? w : h, along = axis === 'y' ? h : w;
  const out = new Uint8Array(across);
  const from = Math.max(top, top - s, 0), to = Math.min(bottom, bottom - s, extra ? along - s - 1 : along);
  const count = to - from;
  if (count < 8) return out;
  const allowed = Math.max(2, Math.floor(count * 0.06));
  const stepAlong = axis === 'y' ? w : 1, stepAcross = axis === 'y' ? 1 : w;
  for (let c = 0; c < across; c++) {
    let miss = 0;
    let i = from * stepAlong + c * stepAcross;
    const d = s * stepAlong;
    if (extra) { for (let n = 0; n < count && miss <= allowed; n++, i += stepAlong) if (b[i] !== a[i + d + extra[from + n] * stepAlong]) miss++; }
    else for (let n = 0; n < count && miss <= allowed; n++, i += stepAlong) if (b[i] !== a[i + d]) miss++;
    out[c] = miss <= allowed ? 1 : 0;
  }
  return out;
}

function equal(a: Uint32Array, b: Uint32Array): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) return false;
  return true;
}

const median = (v: number[]): number => { const s = [...v].sort((p, q) => p - q); return s.length ? s[Math.floor((s.length - 1) / 2)] : 0; };

type Relation =
  | { kind: 'same' }
  | { kind: 'inplace' }
  | { kind: 'moved'; axis: Axis; s: number; top: number; bottom: number; topOut: number; bottomOut: number; across: Uint8Array; from: number; to: number; unsure: boolean; uneven: boolean }
  | { kind: 'lost'; lead: number; tail: number };

interface Shot { sig: Sig; px: Uint32Array }

/** A picture that was kept: the number it is stored under, the run of pictures it belongs to, and where it sits in that run. */
export interface Kept { index: number; part: number; pos: number }

export interface Step {
  /** Pictures to store now, and the number to store each under: 'held' is the picture set aside at the step before, 'this' the one just given. */
  store: { which: 'held' | 'this'; index: number }[];
  /** Set this picture aside. Whether it is kept is known at the next step. */
  hold: boolean;
  /** Whether the pictures kept so far join up with what is showing now. */
  tracking: boolean;
}

export interface FollowPlan {
  axis: Axis;
  /** Size of every picture, in its own pixels. */
  w: number; h: number;
  /** The lines that scroll, [from, to) along the axis. What lies before and after stays put. */
  band: [number, number];
  /** The part that scrolls, [from, to) across the axis. What lies beside it stays put. */
  across: [number, number];
  frames: Kept[];
}

/**
 * Takes pictures one by one, as they are made while someone scrolls, and decides which to keep
 * and how they join. Pictures that join up form a part. When the page moves too far between two
 * pictures to tell where it went, a new part begins, and the finished image has a gap there.
 */
export class Follower {
  private w = 0;
  private h = 0;
  private cur: (Shot & { at: Kept }) | null = null;
  private pend: Shot | null = null;
  /** The last picture of the parts that were left, the latest last. When the page shows that place again, the parts are joined. */
  private loose: (Shot & { at: Kept })[] = [];
  private nextPart = 1;
  private axis: Axis | null = null;
  private frames: Kept[] = [];
  private next = 0;
  private tops: number[] = [];
  private bottoms: number[] = [];
  private topsOut: number[] = [];
  private bottomsOut: number[] = [];
  private votes: Uint16Array | null = null;
  private side: [number, number] | null = null;
  private pairs = 0;
  private leads: number[] = [];
  private tails: number[] = [];
  /** Joins that are a best guess, because the page looks alike in several places. */
  unsure = 0;
  /** Pictures left out because the window had another size than at the start. */
  resized = 0;
  /** Joins in which the content did not move as one: its rows went two distances, a pixel apart. */
  uneven = 0;
  /** Parts that were joined to an earlier one, because the page was scrolled back to where that one ended. */
  rejoined = 0;

  /** How many pictures are kept. */
  get kept(): number { return this.frames.length; }
  /** The direction the page was seen to move in, once it has moved. */
  get direction(): Axis | null { return this.axis; }
  /** How long the finished image is going to be along that direction, in picture pixels, gaps left aside. */
  get length(): number {
    let total = this.axis === 'x' ? this.w : this.h;
    const ends = new Map<number, [number, number]>();
    for (const f of this.frames) { const e = ends.get(f.part); ends.set(f.part, e ? [Math.min(e[0], f.pos), Math.max(e[1], f.pos)] : [f.pos, f.pos]); }
    for (const [from, to] of ends.values()) total += to - from;
    return total;
  }
  /** Forgets the picture that was set aside, when it turns out to show something else than the page. */
  drop(): void { this.pend = null; }
  /** How many parts they form. More than one means there are gaps. */
  get parts(): number { return new Set(this.frames.map((f) => f.part)).size; }

  /**
   * How picture b stands to picture a. With `sure`, a is not the picture taken just before b but
   * one from some time ago, and the question is whether b shows the same place again. Nothing
   * says that it does, so only a movement that leaves no doubt counts, and anything else is 'lost'.
   */
  private relate(a: Shot, b: Shot, sure = false): Relation {
    if (equal(a.px, b.px)) return { kind: 'same' };
    for (const axis of this.axis ? [this.axis] : (['y', 'x'] as Axis[])) {
      const A = linesOf(a.sig, axis), B = linesOf(b.sig, axis);
      const c = changed(A, B);
      if (!c) continue;
      // The stretches that moved, in pixels across the direction of movement.
      const len = axis === 'y' ? this.w : this.h;
      const reach = (f: Shift): [number, number] => [Math.ceil((f.k0 * len) / A.bins), Math.ceil((f.k1 * len) / A.bins)];
      const beyondDoubt = (f: Shift): boolean => !sure || (f.clean > 0 && !f.unsure && f.found >= SURE_HITS);
      const put = putForward(A, B, c, !sure);
      const whole = findShift(A, B, c, put);
      // No single distance holds, or one holds only for a part of what changed: the content may
      // not have moved as one. That reading is taken when it finds clearly more of the changes.
      // (When b need not show the same place at all, it is tried only on a page that moves like that.)
      const doubtful = whole && (whole.clean < 2 || (whole.k1 - whole.k0) * 5 < (c.k1 - c.k0) * 4);
      const part = sure && !this.uneven ? null : !whole ? findUneven(A, B, c, put.paired) : doubtful ? findUneven(A, B, c, [whole.s - 1, whole.s]) : null;
      if (part && (!whole || (part.clean >= whole.clean && part.found * 10 >= whole.found * 13))) {
        if (!beyondDoubt(part)) continue;
        const [from, to] = reach(part);
        const { s, top, bottom, topOut, bottomOut, unsure } = part;
        return { kind: 'moved', axis, s, top, bottom, topOut, bottomOut, unsure, from, to, uneven: true, across: movedAcross(a.px, b.px, this.w, this.h, axis, part.base, part.top, part.bottom, part.extra) };
      }
      if (whole && beyondDoubt(whole)) {
        const [from, to] = reach(whole);
        const { s, top, bottom, topOut, bottomOut, unsure } = whole;
        return { kind: 'moved', axis, s, top, bottom, topOut, bottomOut, unsure, from, to, uneven: false, across: movedAcross(a.px, b.px, this.w, this.h, axis, s, top, bottom) };
      }
    }
    if (sure) return { kind: 'lost', lead: 0, tail: 0 };
    // It did not move in a way that can be followed. Either it stands where it stood, or nothing joins the two.
    const A = linesOf(a.sig, 'y'), B = linesOf(b.sig, 'y');
    const c = changed(A, B);
    if (!c || inPlace(A, B, c)) return { kind: 'inplace' };
    // What the two share at the start and at the end is most likely a toolbar and a status bar.
    let lead = 0, tail = 0;
    while (lead < A.n && same(A, lead, B, lead, 0, A.bins)) lead++;
    while (tail < A.n - lead && same(A, A.n - 1 - tail, B, A.n - 1 - tail, 0, A.bins)) tail++;
    return { kind: 'lost', lead, tail };
  }

  private keep(shot: Shot, part: number, pos: number, index = this.next++): Kept {
    const at: Kept = { index, part, pos };
    this.frames.push(at);
    this.cur = { ...shot, at };
    return at;
  }

  private moved(shot: Shot, r: Extract<Relation, { kind: 'moved' }>): Kept {
    this.axis = r.axis;
    this.tops.push(r.top);
    this.bottoms.push(r.bottom);
    this.topsOut.push(r.topOut);
    this.bottomsOut.push(r.bottomOut);
    this.votes ??= new Uint16Array(r.across.length);
    for (let i = 0; i < r.across.length; i++) this.votes[i] += r.across[i];
    this.side = this.side ? [Math.min(this.side[0], r.from), Math.max(this.side[1], r.to)] : [r.from, r.to];
    this.pairs++;
    if (r.unsure) this.unsure++;
    if (r.uneven) this.uneven++;
    return this.keep(shot, this.cur!.at.part, this.cur!.at.pos + r.s);
  }

  /** Takes the next picture: `px` holds one number per pixel, row after row. */
  add(px: Uint32Array, w: number, h: number): Step {
    const rgba = new Uint8Array(px.buffer, px.byteOffset, px.byteLength);
    if (!this.cur) {
      this.w = w; this.h = h;
      const at = this.keep({ sig: signature(rgba, w, h), px }, 0, 0);
      return { store: [{ which: 'this', index: at.index }], hold: false, tracking: true };
    }
    if (w !== this.w || h !== this.h) { this.resized++; return { store: [], hold: false, tracking: !this.pend }; }
    if (equal(this.cur.px, px)) { this.pend = null; return { store: [], hold: false, tracking: true }; }
    const shot: Shot = { sig: signature(rgba, w, h), px };
    const store: Step['store'] = [];
    let r = this.relate(this.cur, shot);
    if (r.kind === 'lost' && this.pend) {
      // The picture set aside last time: if this one follows on from it, it was no passing state, and a new part begins with it.
      const r2 = this.relate(this.pend, shot);
      if (r2.kind !== 'lost') {
        this.leads.push(r.lead); this.tails.push(r.tail);
        this.leave();
        const at = this.keep(this.pend, this.nextPart++, 0);
        store.push({ which: 'held', index: at.index });
        r = r2;
      }
    }
    this.pend = null;
    if (r.kind === 'lost') {
      // Nothing like the picture before. It may show the place where an earlier part ended:
      // someone went too fast, saw that, and went back. That part goes on from here.
      const back = this.back(shot);
      if (!back) { this.pend = shot; return { store, hold: true, tracking: false }; }
      this.leave();
      this.loose.splice(this.loose.indexOf(back.end), 1);
      this.cur = back.end;
      this.rejoined++;
      r = back.as;
    }
    if (r.kind === 'moved') {
      const at = this.moved(shot, r);
      store.push({ which: 'this', index: at.index });
      this.meet(shot, at);
    } else if (r.kind === 'inplace') { this.cur = { ...shot, at: this.cur.at }; store.push({ which: 'this', index: this.cur.at.index }); }
    return { store, hold: false, tracking: true };
  }

  /** The part that the pictures were in ends here. Its last picture is remembered (of the last two parts left), in case the page comes back to it. */
  private leave(): void {
    this.loose.push(this.cur!);
    if (this.loose.length > 2) this.loose.shift();
  }

  /** The part left earlier that picture `shot` goes on from, if there is one: where it ended, and how the picture stands to that. */
  private back(shot: Shot): { end: Shot & { at: Kept }; as: Relation } | null {
    for (let i = this.loose.length - 1; i >= 0; i--) {
      const as = this.relate(this.loose[i], shot, true);
      if (as.kind !== 'lost') return { end: this.loose[i], as };
    }
    return null;
  }

  /**
   * Whether the picture just kept, which belongs to the part the pictures are in, also shows the
   * place where a part left earlier ended. Then the two are one part: the page was scrolled back
   * (or on) until it met what was there before, and the gap between them is closed.
   */
  private meet(shot: Shot, at: Kept): void {
    if (!this.loose.length) return;
    // Only a picture that reaches further than its part did before can come upon something new.
    let min = Infinity, max = -Infinity;
    for (const f of this.frames) if (f.part === at.part && f !== at) { if (f.pos < min) min = f.pos; if (f.pos > max) max = f.pos; }
    if (at.pos >= min && at.pos <= max) return;
    for (let i = this.loose.length - 1; i >= 0; i--) {
      const end = this.loose[i];
      const r = this.relate(end, shot, true);
      if (r.kind === 'lost' || r.kind === 'inplace') continue;
      // Where the picture lies in the other part, and with that every picture of its own part.
      const there = end.at.pos + (r.kind === 'moved' ? r.s : 0);
      const from = Math.max(end.at.part, at.part), into = Math.min(end.at.part, at.part);
      const by = from === at.part ? there - at.pos : at.pos - there;
      for (const f of this.frames) if (f.part === from) { f.part = into; f.pos += by; }
      this.loose.splice(i, 1);
      this.rejoined++;
    }
  }

  /**
   * Ends the taking of pictures. A picture that was set aside and never followed up is the view
   * the page was left in, so it is kept as a part of its own: `store` says under which number.
   */
  finish(): { store: number | null; plan: FollowPlan } {
    let store: number | null = null;
    if (this.pend && this.cur) {
      const r = this.relate(this.cur, this.pend);
      if (r.kind === 'lost') { this.leads.push(r.lead); this.tails.push(r.tail); }
      store = this.keep(this.pend, this.nextPart++, 0).index;
      this.pend = null;
    }
    // Parts that were joined leave numbers unused: count them through again, in the order they began.
    const ids = [...new Set(this.frames.map((f) => f.part))].sort((p, q) => p - q);
    const frames = this.frames.map((f) => ({ ...f, part: ids.indexOf(f.part) }));
    const axis = this.axis ?? 'y';
    const along = axis === 'y' ? this.h : this.w, acrossLen = axis === 'y' ? this.w : this.h;
    let band: [number, number] = [0, along];
    let across: [number, number] = [0, acrossLen];
    if (this.pairs && this.votes) {
      // Every line that was seen to move in some pair of pictures, and beyond those the lines that
      // went along in all of them. A toolbar's last line may look like a line of the page once.
      band = [Math.min(...this.tops, Math.max(...this.topsOut)), Math.max(...this.bottoms, Math.min(...this.bottomsOut))];
      // Across, the moving part reaches from the first to the last stretch that was seen to move.
      // Its edges are set to the pixel: inwards past what did not go along in most pairs of
      // pictures, then outwards as far as things did. An empty margin goes along with anything,
      // a scrollbar does not, because its handle moves at its own pace.
      // The stretches are right to within one of them. Should the pixels disagree by more (they
      // are compared exactly, and a page that is drawn a little differently each time does not
      // pass that), the stretches are what is gone by.
      const need = Math.max(1, Math.ceil(this.pairs * 0.6));
      const goes = (i: number) => this.votes![i] >= need;
      const [k0, k1] = this.side ?? [0, acrossLen];
      const slack = Math.ceil(acrossLen / BINS) + 2;
      let from = k0, to = k1;
      while (from < k1 && !goes(from)) from++;
      if (from - k0 > slack) from = k0;
      while (to > from && !goes(to - 1)) to--;
      if (k1 - to > slack) to = k1;
      while (from > 0 && goes(from - 1)) from--;
      while (to < acrossLen && goes(to)) to++;
      if (to > from) across = [from, to];
    } else if (this.leads.length) {
      // No two pictures joined. What every pair had in common at the top and at the bottom is shown once.
      const lead = median(this.leads), tail = median(this.tails);
      if (along - tail - lead >= 32) band = [lead, along - tail];
    }
    return { store, plan: { axis, w: this.w, h: this.h, band, across, frames } };
  }
}

/**
 * The pieces of the kept pictures that make up the finished image, in picture pixels divided by
 * `scale`. The image is a tall window (or a wide one): what stays put before the moving part comes
 * once, from the picture that is furthest back, then everything that scrolled past, then what
 * stays put after it, from the picture that is furthest on. Where two pictures show the same
 * content, the later one supplies it. Parts are set one after the other with `gap` pixels between.
 */
export function followOps(plan: FollowPlan, scale = 1, gap = 24): { ops: DrawOp[]; size: { w: number; h: number } } {
  const { axis, frames } = plan;
  const along = axis === 'y' ? plan.h : plan.w, acrossLen = axis === 'y' ? plan.w : plan.h;
  const [t, e] = plan.band, [c0, c1] = plan.across;
  const len = e - t;
  const ops: DrawOp[] = [];
  /** A piece given along and across the axis: from picture `frame` at (a, c), `la` long and `lc` across, to (da, dc). */
  const piece = (frame: number, a: number, c: number, la: number, lc: number, da: number, dc: number) => {
    if (la <= 0 || lc <= 0) return;
    const [sx, sy, sw, sh, dx, dy] = axis === 'y' ? [c, a, lc, la, dc, da] : [a, c, la, lc, da, dc];
    ops.push({ frame, sx: sx / scale, sy: sy / scale, sw: sw / scale, sh: sh / scale, dx: dx / scale, dy: dy / scale });
  };
  const parts: Kept[][] = [];
  for (const f of frames) (parts[f.part] ??= []).push(f);
  const first = parts[0].reduce((m, f) => (f.pos <= m.pos ? f : m));
  const lastPart = parts[parts.length - 1];
  const last = lastPart.reduce((m, f) => (f.pos >= m.pos ? f : m));
  // What stays put before the moving part, and beside it.
  piece(first.index, 0, 0, t, acrossLen, 0, 0);
  piece(first.index, t, 0, len, c0, t, 0);
  piece(first.index, t, c1, len, acrossLen - c1, t, c1);
  let at = t;
  parts.forEach((part, n) => {
    if (n > 0) at += gap;
    const min = Math.min(...part.map((f) => f.pos)), max = Math.max(...part.map((f) => f.pos));
    // The later picture wins: go through them from the last one back, each filling what is still open.
    let open: [number, number][] = [[min, max + len]];
    for (let i = part.length - 1; i >= 0 && open.length; i--) {
      const f = part[i];
      const rest: [number, number][] = [];
      for (const [a, b] of open) {
        const x0 = Math.max(a, f.pos), x1 = Math.min(b, f.pos + len);
        if (x1 <= x0) { rest.push([a, b]); continue; }
        piece(f.index, t + (x0 - f.pos), c0, x1 - x0, c1 - c0, at + (x0 - min), c0);
        if (a < x0) rest.push([a, x0]);
        if (x1 < b) rest.push([x1, b]);
      }
      open = rest;
    }
    at += max - min + len;
  });
  // What stays put after it.
  piece(last.index, e, 0, along - e, acrossLen, at, 0);
  const total = at + (along - e);
  ops.sort((p, q) => (axis === 'y' ? p.dy - q.dy || p.dx - q.dx : p.dx - q.dx || p.dy - q.dy));
  return { ops, size: axis === 'y' ? { w: plan.w / scale, h: total / scale } : { w: total / scale, h: plan.h / scale } };
}
