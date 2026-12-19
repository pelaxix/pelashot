// The words and links a person could see on the page while it was captured, kept beside the
// picture so a PDF made from it can be searched, selected, copied and clicked. Nothing here looks
// at pixels: the page script notes where each word was in every frame, and the same plan that
// places the frame's pixels in the final image places its words.
import type { Edits, Item } from './render';
import type { DrawOp, Rect } from './types';

/**
 * [x, y, width, height, text], plus a 1 when the word continues the one before it with no space
 * between them, as in "H" "2" "O" or "foo" "(" where the page used separate pieces of markup.
 */
export type Word = [x: number, y: number, w: number, h: number, text: string, joined?: 1];
/** [x, y, width, height, address]. */
export type LinkBox = [number, number, number, number, string];

/** Stored with a capture. Geometry is in image pixels, like annotations. */
export interface TextLayer {
  v: 1;
  words: Word[];
  links: LinkBox[];
  /** True when the page was too large or too slow to read completely. */
  partial?: boolean;
}

/** What the page script noted in one frame, in viewport CSS pixels. `keys` puts words in reading order. */
export interface FrameText { words: Word[]; keys: number[]; links: LinkBox[] }

export const textKey = (captureId: string) => `text:${captureId}`;
const round = (n: number) => Math.round(n * 10) / 10;

/**
 * True when a box lies inside an area, give or take a sliver. The box of a word is a little taller
 * than its letters and ends where its last letter does, so a word that sticks out by less than
 * this still shows whole. One that sticks out by more has letters that cannot be seen, and its
 * text would give them away, so it is treated as not being in the area at all.
 */
function within(box: Rect, area: Rect): boolean {
  const dx = 0.15 * box.h, dy = 0.2 * box.h;
  return box.x >= area.x - dx && box.x + box.w <= area.x + area.w + dx && box.y >= area.y - dy && box.y + box.h <= area.y + area.h + dy;
}

/**
 * Places each frame's words and links in the final image. A word belongs to the piece of a frame
 * that holds its centre, so it appears exactly once even where two frames meet. A word that the
 * edge of the picture cuts through is left out (see `within`). A link is cut to the pieces it
 * touches, so it is only clickable where its own pixels ended up.
 */
export function mapFrames(frames: Map<number, FrameText>, ops: DrawOp[], scale: number, size: { w: number; h: number }): TextLayer {
  const W = size.w * scale, H = size.h * scale;
  const placed: { key: number; seq: number; word: Word }[] = [];
  const links: LinkBox[] = [];
  let seq = 0;
  for (const op of ops) {
    const f = frames.get(op.frame);
    if (!f) continue;
    const ox = op.dx - op.sx, oy = op.dy - op.sy;
    f.words.forEach(([x, y, w, h, text, joined], i) => {
      const cx = x + w / 2, cy = y + h / 2;
      if (cx < op.sx || cx >= op.sx + op.sw || cy < op.sy || cy >= op.sy + op.sh) return;
      const whole = { x: (x + ox) * scale, y: (y + oy) * scale, w: w * scale, h: h * scale };
      if (!within(whole, { x: 0, y: 0, w: W, h: H })) return;
      const box = clamp(whole, W, H);
      if (!box) return;
      const word: Word = [round(box.x), round(box.y), round(box.w), round(box.h), text];
      if (joined) word.push(1);
      placed.push({ key: f.keys[i] ?? Infinity, seq: seq++, word });
    });
    for (const [x, y, w, h, url] of f.links) {
      const x0 = Math.max(x, op.sx), y0 = Math.max(y, op.sy), x1 = Math.min(x + w, op.sx + op.sw), y1 = Math.min(y + h, op.sy + op.sh);
      if (x1 - x0 < 1 || y1 - y0 < 1) continue;
      const box = clamp({ x: (x0 + ox) * scale, y: (y0 + oy) * scale, w: (x1 - x0) * scale, h: (y1 - y0) * scale }, W, H);
      if (box) links.push([round(box.x), round(box.y), round(box.w), round(box.h), url]);
    }
  }
  placed.sort((a, b) => a.key - b.key || a.seq - b.seq);
  // A word whose middle lies exactly where two frames meet could be claimed by both.
  const words: Word[] = [];
  let before: { key: number; word: Word } | null = null;
  for (const p of placed) {
    if (before && before.key === p.key && Math.abs(before.word[0] - p.word[0]) < 2 && Math.abs(before.word[1] - p.word[1]) < 2) continue;
    words.push(p.word);
    before = p;
  }
  return { v: 1, words, links: joinLinks(links) };
}

function clamp(r: Rect, W: number, H: number): Rect | null {
  const x = Math.max(0, r.x), y = Math.max(0, r.y);
  const w = Math.min(W, r.x + r.w) - x, h = Math.min(H, r.y + r.h) - y;
  return w >= 0.5 && h >= 0.5 ? { x, y, w, h } : null;
}

/** A link cut in two where frames met becomes one box again. */
function joinLinks(links: LinkBox[]): LinkBox[] {
  const sorted = [...links].sort((a, b) => (a[4] < b[4] ? -1 : a[4] > b[4] ? 1 : a[0] - b[0] || a[2] - b[2] || a[1] - b[1]));
  const out: LinkBox[] = [];
  for (const l of sorted) {
    const prev = out[out.length - 1];
    if (prev && prev[4] === l[4] && Math.abs(prev[0] - l[0]) < 1 && Math.abs(prev[2] - l[2]) < 1 && l[1] <= prev[1] + prev[3] + 1) {
      prev[3] = round(Math.max(prev[1] + prev[3], l[1] + l[3]) - prev[1]);
    } else out.push([...l]);
  }
  return out.sort((a, b) => a[1] - b[1] || a[0] - b[0]);
}

const REDACT = new Set(['blur', 'pixelate', 'blackout']);
const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && a.x + a.w > b.x && a.y < b.y + b.h && a.y + a.h > b.y;
const inside = (x: number, y: number, r: Rect) => x >= r.x && x <= r.x + r.w && y >= r.y && y <= r.y + r.h;
const norm = (it: Item): Rect => ({ x: Math.min(it.x, it.x + it.w), y: Math.min(it.y, it.y + it.h), w: Math.abs(it.w), h: Math.abs(it.h) });

function distToSegment(px: number, py: number, ax: number, ay: number, bx: number, by: number): number {
  const vx = bx - ax, vy = by - ay;
  const len2 = vx * vx + vy * vy;
  const t = len2 ? Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / len2)) : 0;
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

/** True when a stroke along the points, `lw` wide, runs over the middle of a box and is thick enough to blot out its letters. */
function strokeCovers(pts: number[], lw: number, cx: number, cy: number, boxH: number): boolean {
  // A thin line across a word leaves it readable; a stroke as thick as the letters scribbles it out.
  if (lw < boxH * 0.5) return false;
  for (let i = 0; i + 3 < pts.length; i += 2) if (distToSegment(cx, cy, pts[i], pts[i + 1], pts[i + 2], pts[i + 3]) <= lw / 2) return true;
  return pts.length === 2 && Math.hypot(cx - pts[0], cy - pts[1]) <= lw / 2;
}

/**
 * How bright white paper is after a highlighter of this colour and strength has gone over it, from
 * 0 (black) to 1 (still white). A highlighter multiplies what is under it by its colour, so black
 * letters stay black: this is how much they still stand out. Null when the colour cannot be read.
 */
function leftOfWhite(color: string, opacity: number): number | null {
  const m = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color.trim());
  if (!m) return null;
  const hex = m[1].length === 3 ? [...m[1]].map((c) => c + c).join('') : m[1];
  const strength = Math.min(1, Math.max(0.05, opacity / 100));
  const linear = (v: number) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4);
  const [r, g, b] = [0, 2, 4].map((i) => linear(1 - strength * (1 - parseInt(hex.slice(i, i + 2), 16) / 255)));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/**
 * True when an annotation hides what is under `box`, so the words there must not be given away
 * by the PDF's text. Blur, pixelate and black-out hide everything they touch. Anything else that
 * is painted solid (a text label with a background, a step badge, a stamp, a thick opaque stroke,
 * the thick border of a box or ring) hides a word when it covers the word's middle. A highlighter
 * in a light colour never hides, because the text shows through; in a dark, strong colour it is a
 * marker pen and does.
 */
export function hides(it: Item, box: Rect, unit: number): boolean {
  if (REDACT.has(it.type)) return overlaps(norm(it), box);
  const cx = box.x + box.w / 2, cy = box.y + box.h / 2;
  const lw = Math.max(1, it.width * unit);
  if (it.type === 'highlighter') {
    // Yellow, or even pure red, leaves black letters easy to read. Black, navy or dark red at
    // full strength leaves less than twice the contrast of black on black: a marker pen.
    const left = leftOfWhite(it.color, it.opacity);
    return (left === null || (left + 0.05) / 0.05 < 2) && strokeCovers(it.points ?? [], lw * 2.5, cx, cy, box.h);
  }
  if (it.opacity < 60) return false;
  switch (it.type) {
    case 'text': return !!it.box && inside(cx, cy, norm(it));
    case 'step': return Math.hypot(cx - it.x, cy - it.y) <= it.size * unit * 0.8;
    case 'stamp': return Math.hypot(cx - it.x, cy - it.y) <= it.size * unit * 0.8;
    case 'line': case 'arrow': return strokeCovers([it.x, it.y, it.x + it.w, it.y + it.h], lw, cx, cy, box.h);
    case 'pen': return strokeCovers(it.points ?? [], lw, cx, cy, box.h);
    case 'rect': {
      const r = norm(it);
      return strokeCovers([r.x, r.y, r.x + r.w, r.y, r.x + r.w, r.y + r.h, r.x, r.y + r.h, r.x, r.y], lw, cx, cy, box.h);
    }
    case 'ellipse': {
      // The ring, walked as a many-sided shape.
      const r = norm(it), pts: number[] = [];
      for (let i = 0; i <= 48; i++) pts.push(r.x + r.w / 2 + (r.w / 2) * Math.cos((i / 48) * 2 * Math.PI), r.y + r.h / 2 + (r.h / 2) * Math.sin((i / 48) * 2 * Math.PI));
      return strokeCovers(pts, lw, cx, cy, box.h);
    }
    default: return false;
  }
}

/**
 * The words and links that survive the edits, in output pixels (after crop and resize). Words
 * outside the crop, cut through by its edge, or under something that hides them are left out, and
 * so is any link that a redaction touches: its address would give away what was covered.
 */
export function editedText(layer: TextLayer, edits: Edits, full: { w: number; h: number }, unit: number): { words: Word[]; links: LinkBox[] } {
  const region = edits.crop ?? { x: 0, y: 0, w: full.w, h: full.h };
  const s = edits.outScale;
  const cover = edits.items;
  const hidden = (box: Rect) => cover.some((it) => hides(it, box, unit));
  const words: Word[] = [];
  // False once a word has been left out: the next one then no longer carries on from its neighbour.
  let unbroken = true;
  for (const [x, y, w, h, text, joined] of layer.words) {
    const box = { x, y, w, h };
    if (!within(box, region) || hidden(box)) { unbroken = false; continue; }
    const x0 = Math.max(x, region.x), y0 = Math.max(y, region.y), x1 = Math.min(x + w, region.x + region.w), y1 = Math.min(y + h, region.y + region.h);
    const word: Word = [(x0 - region.x) * s, (y0 - region.y) * s, (x1 - x0) * s, (y1 - y0) * s, text];
    if (joined && unbroken) word.push(1);
    unbroken = true;
    words.push(word);
  }
  const links: LinkBox[] = [];
  for (const [x, y, w, h, url] of layer.links) {
    const x0 = Math.max(x, region.x), y0 = Math.max(y, region.y), x1 = Math.min(x + w, region.x + region.w), y1 = Math.min(y + h, region.y + region.h);
    if (x1 - x0 < 2 || y1 - y0 < 2) continue;
    const box = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
    if (cover.some((it) => (REDACT.has(it.type) ? overlaps(norm(it), box) : hides(it, box, unit)))) continue;
    links.push([(x0 - region.x) * s, (y0 - region.y) * s, (x1 - x0) * s, (y1 - y0) * s, url]);
  }
  return { words, links };
}
