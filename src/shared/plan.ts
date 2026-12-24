// Pure geometry for the capture engine: where to scroll, which part of each frame to keep,
// and how to split an output that is too big for one canvas. No browser APIs in here.
import type { DrawOp, Rect, TileInfo } from './types';

/**
 * Next scroll position after `pos`, or null when [.., end) is already covered. With `overlap`,
 * the next frame shows the last `overlap` px of this one again.
 */
export function nextPos(pos: number, view: number, end: number, maxScroll: number, overlap = 0): number | null {
  // 2 px of slack: at fractional zoom levels the browser rounds scroll positions and sizes.
  if (pos + view >= end - 2 || pos >= maxScroll - 2) return null;
  return Math.min(pos + Math.max(1, view - overlap), maxScroll);
}

/** Scroll positions that cover [start, end) of a content `total` long, seen through a `view`. */
export function gridPositions(total: number, view: number, start = 0, end = total): number[] {
  const maxScroll = Math.max(0, total - view);
  const out: number[] = [];
  let p: number | null = Math.max(0, Math.min(start, maxScroll));
  while (p !== null && out.length < 100000) {
    out.push(p);
    p = nextPos(p, view, Math.min(end, total), maxScroll);
  }
  return out;
}

export interface GridFrame { x: number; y: number; row: number; col: number; keepTop?: number; lap?: number }

/**
 * One row of frames: where it was taken, and what it has to say about the seams above and below
 * it. `lap` is how much of its bottom edge it leaves to the row below, `keepTop` (a content y)
 * where a pinned footer shown in it begins.
 */
export interface Row { y: number; keepTop?: number; lap?: number }

/**
 * Where each row of frames takes over from the row above it. Rows overlap, and the lower row
 * supplies the shared band (`lap` px of the row above, `overlap` when it does not say): what has
 * only just scrolled into view at the bottom of a frame may not have finished appearing, while the
 * same content near the top of the next frame has. A row that shows something pinned in that band
 * keeps it (a lap of 0), and a row starts higher up when a pinned footer in it begins there.
 */
export function rowStarts(rows: Row[], view: number, overlap = 0): number[] {
  const out: number[] = [];
  rows.forEach((r, i) => {
    if (i === 0) { out.push(r.y); return; }
    const above = rows[i - 1];
    let start = above.y + view - (above.lap ?? overlap);
    if (r.keepTop !== undefined) start = Math.min(start, r.keepTop);
    // Never above its own top edge, and never above where the row before it began.
    out.push(Math.max(start, r.y, out[i - 1]));
  });
  return out;
}

/** The widest gap between two rows of frames, in CSS px, that is put down to rounding. */
export const HAIRLINE = 1.5;

/**
 * Where a row of frames ends: at the start of the next one, or at its own bottom edge. At odd zoom
 * levels the browser rounds both scroll positions and the window's height, which can leave a sliver
 * between two rows that meet edge to edge. The upper row is stretched over it, so that it does not
 * show as a white line.
 */
function rowEnd(bottom: number, next: number | undefined): number {
  if (next === undefined) return bottom;
  return next <= bottom || next - bottom <= HAIRLINE ? next : bottom;
}

/**
 * Draw ops for frames taken on a scroll grid. Each frame contributes only the part that is inside
 * `crop` and that no other frame supplies: rows meet at the seams from rowStarts, columns at the
 * right edge of the column to their left. No two ops cover the same pixel.
 */
export function gridOps(frames: GridFrame[], view: Rect, crop: Rect, overlap = 0): DrawOp[] {
  const ops: DrawOp[] = [];
  const index = new Map<number, number>();
  const rows: Row[] = [];
  for (const f of frames) {
    let i = index.get(f.row);
    if (i === undefined) { i = rows.length; index.set(f.row, i); rows.push({ y: f.y }); }
    if (f.keepTop !== undefined) rows[i].keepTop = Math.min(rows[i].keepTop ?? Infinity, f.keepTop);
    if (f.lap !== undefined) rows[i].lap = Math.min(rows[i].lap ?? Infinity, f.lap);
  }
  const starts = rowStarts(rows, view.h, overlap);
  frames.forEach((f, frame) => {
    const i = index.get(f.row)!;
    let x0 = Math.max(f.x, crop.x);
    const y0 = Math.max(f.y, crop.y, starts[i]);
    const x1 = Math.min(f.x + view.w, crop.x + crop.w);
    const y1 = Math.min(rowEnd(f.y + view.h, starts[i + 1]), crop.y + crop.h);
    const left = frames.find((g) => g.row === f.row && g.col === f.col - 1);
    if (left) x0 = Math.max(x0, left.x + view.w);
    if (x1 - x0 <= 0 || y1 - y0 <= 0) return;
    ops.push({ frame, sx: view.x + (x0 - f.x), sy: view.y + (y0 - f.y), sw: x1 - x0, sh: y1 - y0, dx: x0 - crop.x, dy: y0 - crop.y });
  });
  return ops;
}

/**
 * Draw ops for a page whose content scrolls inside an element. The output is the whole window with
 * that element stretched to its full height: page chrome above it from the first frame, below it
 * from the last, and full-width rows from every frame in between.
 */
export function innerOps(rows: Row[], cap: { w: number; h: number }, view: Rect, end: number, overlap = 0): { ops: DrawOp[]; size: { w: number; h: number } } {
  const ops: DrawOp[] = [];
  if (view.y > 0) ops.push({ frame: 0, sx: 0, sy: 0, sw: cap.w, sh: view.y, dx: 0, dy: 0 });
  const starts = rowStarts(rows, view.h, overlap);
  let covered = 0;
  rows.forEach((r, frame) => {
    const y0 = Math.max(r.y, starts[frame], covered);
    const y1 = Math.min(rowEnd(r.y + view.h, starts[frame + 1]), end);
    if (y1 - y0 <= 0) return;
    ops.push({ frame, sx: 0, sy: view.y + (y0 - r.y), sw: cap.w, sh: y1 - y0, dx: 0, dy: view.y + y0 });
    covered = y1;
  });
  const below = cap.h - (view.y + view.h);
  if (below > 0) ops.push({ frame: rows.length - 1, sx: 0, sy: view.y + view.h, sw: cap.w, sh: below, dx: 0, dy: view.y + covered });
  return { ops, size: { w: cap.w, h: view.y + covered + Math.max(0, below) } };
}

/** Splits a W x H pixel image into stacked tiles that each fit the canvas limits. */
export function tileLayout(width: number, height: number, maxSide = 16384, maxArea = 16384 * 16384): TileInfo[] {
  const w = Math.max(1, Math.min(width, maxSide));
  const tileH = Math.max(1, Math.min(maxSide, Math.floor(maxArea / w)));
  const tiles: TileInfo[] = [];
  for (let y = 0; y < height; y += tileH) tiles.push({ y, w, h: Math.min(tileH, height - y) });
  if (!tiles.length) tiles.push({ y: 0, w, h: 1 });
  return tiles;
}

export interface PixelOp { frame: number; sx: number; sy: number; w: number; h: number; dx: number; dy: number }

/**
 * Converts CSS-pixel ops to device pixels. Both edges of every strip are rounded the same way, so
 * neighbouring strips share an exact boundary and no gap or doubled line appears at odd zoom levels.
 */
export function toPixelOps(ops: DrawOp[], scale: number): PixelOp[] {
  const px = (v: number) => Math.round(v * scale);
  return ops.map((o) => {
    const dx = px(o.dx), dy = px(o.dy);
    return { frame: o.frame, sx: px(o.sx), sy: px(o.sy), w: px(o.dx + o.sw) - dx, h: px(o.dy + o.sh) - dy, dx, dy };
  }).filter((o) => o.w > 0 && o.h > 0);
}
