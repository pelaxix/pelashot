// Draws a capture plus its annotations. Used by the editor view and by every export, so what you
// see on screen is what gets saved. All geometry is in image pixels; stroke widths and font sizes
// are in CSS pixels and multiplied by `unit` (the capture's device pixel ratio).
import type { Rect, TileInfo } from './types';

export type ToolType = 'arrow' | 'line' | 'rect' | 'ellipse' | 'pen' | 'highlighter' | 'text' | 'step' | 'blur' | 'pixelate' | 'blackout' | 'stamp';

export interface Item {
  id: number;
  type: ToolType;
  color: string;
  width: number;
  size: number;
  opacity: number;
  /** Rect-like: top-left and size. Line and arrow: start point and vector. Text: top-left. Step and stamp: centre. */
  x: number; y: number; w: number; h: number;
  points?: number[];
  text?: string;
  box?: boolean;
  n?: number;
  emoji?: string;
}

export interface Edits { items: Item[]; crop: Rect | null; outScale: number }
export const emptyEdits = (): Edits => ({ items: [], crop: null, outScale: 1 });

/** Access to the capture's pixels. Tiles that are not loaded yet are skipped (and requested). */
export interface Base {
  tiles: TileInfo[];
  bitmap(index: number): ImageBitmap | undefined;
}

type Ctx = CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
const FONT = '"Segoe UI", system-ui, -apple-system, Arial, sans-serif';

/**
 * Paints part of the picture. It is kept in tiles, and where two of them meet the seam is put on a
 * whole pixel of the canvas: with the seam inside a pixel each tile may cover that pixel only in
 * part, and what lies behind shows through as a thin light line across the picture.
 */
export function drawBase(ctx: Ctx, base: Base, sx: number, sy: number, sw: number, sh: number, dx: number, dy: number, dw: number, dh: number): void {
  const fx = dw / sw, fy = dh / sh;
  const m = ctx.getTransform();
  const upright = m.b === 0 && m.c === 0;
  const across = (x: number) => x * m.a + m.e, down = (y: number) => y * m.d + m.f;
  ctx.save();
  // Placed in the canvas's own pixels, so that a whole pixel is exactly that.
  if (upright) ctx.setTransform(1, 0, 0, 1, 0, 0);
  base.tiles.forEach((t, i) => {
    const y0 = Math.max(sy, t.y), y1 = Math.min(sy + sh, t.y + t.h);
    const x0 = Math.max(sx, 0), x1 = Math.min(sx + sw, t.w);
    if (y1 <= y0 || x1 <= x0) return;
    const bmp = base.bitmap(i);
    if (!bmp) return;
    let left = dx + (x0 - sx) * fx, right = dx + (x1 - sx) * fx;
    let top = dy + (y0 - sy) * fy, bottom = dy + (y1 - sy) * fy;
    if (upright) {
      left = across(left); right = across(right); top = down(top); bottom = down(bottom);
      if (i > 0 && y0 === t.y) top = Math.round(top);
      if (i < base.tiles.length - 1 && y1 === t.y + t.h) bottom = Math.round(bottom);
      if (bottom <= top) return;
    }
    ctx.drawImage(bmp, x0, y0 - t.y, x1 - x0, y1 - y0, left, top, right - left, bottom - top);
  });
  ctx.restore();
}

export function contrast(color: string): string {
  const m = /^#?([0-9a-f]{2})([0-9a-f]{2})([0-9a-f]{2})/i.exec(color);
  if (!m) return '#ffffff';
  const [r, g, b] = [m[1], m[2], m[3]].map((v) => parseInt(v, 16));
  return r * 0.299 + g * 0.587 + b * 0.114 > 150 ? '#111111' : '#ffffff';
}

export function textLayout(ctx: Ctx, it: Item, unit: number) {
  const size = it.size * unit;
  ctx.font = `600 ${size}px ${FONT}`;
  const lines = (it.text ?? '').split('\n');
  const pad = it.box ? size * 0.35 : 0;
  const lineH = size * 1.25;
  const w = Math.max(size * 0.5, ...lines.map((l) => ctx.measureText(l).width)) + pad * 2;
  return { lines, pad, lineH, size, w, h: lines.length * lineH + pad * 2 };
}

/** Bounding box in image pixels, used for hit testing, culling and selection outlines. */
export function bounds(it: Item, unit: number): Rect {
  switch (it.type) {
    case 'arrow': case 'line': {
      const m = Math.max(it.width * unit * 2.5, 6 * unit);
      return { x: Math.min(it.x, it.x + it.w) - m, y: Math.min(it.y, it.y + it.h) - m, w: Math.abs(it.w) + 2 * m, h: Math.abs(it.h) + 2 * m };
    }
    case 'step': case 'stamp': {
      const r = it.type === 'step' ? it.size * unit * 0.9 : it.size * unit;
      return { x: it.x - r, y: it.y - r, w: 2 * r, h: 2 * r };
    }
    case 'pen': case 'highlighter': {
      const m = (it.type === 'highlighter' ? it.width * 2.5 : it.width) * unit * 0.5 + 2;
      return { x: it.x - m, y: it.y - m, w: it.w + 2 * m, h: it.h + 2 * m };
    }
    default: return { x: it.x, y: it.y, w: it.w, h: it.h };
  }
}

const patches = new WeakMap<Item, { key: string; canvas: OffscreenCanvas }>();

/** Blurred or pixelated copy of the base image under an item, cached until the item changes. */
function patch(it: Item, base: Base, unit: number): OffscreenCanvas | null {
  const loaded = base.tiles.map((t, i) => (it.y < t.y + t.h && it.y + it.h > t.y ? (base.bitmap(i) ? '1' : '0') : '-')).join('');
  const key = [it.type, it.x, it.y, it.w, it.h, it.width, loaded].join('|');
  const hit = patches.get(it);
  if (hit?.key === key) return hit.canvas;
  if (it.w < 1 || it.h < 1) return null;
  const f = Math.min(1, Math.sqrt(1_500_000 / (it.w * it.h)));
  const pw = Math.max(1, Math.round(it.w * f)), ph = Math.max(1, Math.round(it.h * f));
  const out = new OffscreenCanvas(pw, ph);
  const octx = out.getContext('2d')!;
  if (it.type === 'pixelate') {
    const block = Math.max(4, it.width * 3) * unit;
    const tw = Math.max(1, Math.round(it.w / block)), th = Math.max(1, Math.round(it.h / block));
    const tiny = new OffscreenCanvas(tw, th);
    const tctx = tiny.getContext('2d')!;
    tctx.imageSmoothingQuality = 'medium';
    drawBase(tctx, base, it.x, it.y, it.w, it.h, 0, 0, tw, th);
    octx.imageSmoothingEnabled = false;
    octx.drawImage(tiny, 0, 0, pw, ph);
  } else {
    const radius = Math.max(2, it.width * 2) * unit;
    const pad = radius * 2.5;
    const tmp = new OffscreenCanvas(Math.max(1, Math.round((it.w + 2 * pad) * f)), Math.max(1, Math.round((it.h + 2 * pad) * f)));
    const tctx = tmp.getContext('2d')!;
    tctx.fillStyle = '#888';
    tctx.fillRect(0, 0, tmp.width, tmp.height);
    drawBase(tctx, base, it.x - pad, it.y - pad, it.w + 2 * pad, it.h + 2 * pad, 0, 0, tmp.width, tmp.height);
    octx.filter = `blur(${Math.max(1, radius * f)}px)`;
    octx.drawImage(tmp, -pad * f, -pad * f);
    // A second pass makes small text unreadable even at low strengths.
    octx.drawImage(out, 0, 0);
  }
  patches.set(it, { key, canvas: out });
  return out;
}

export function drawItem(ctx: Ctx, it: Item, unit: number, base: Base): void {
  ctx.save();
  ctx.globalAlpha = Math.min(1, Math.max(0.05, it.opacity / 100));
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  ctx.strokeStyle = ctx.fillStyle = it.color;
  const lw = Math.max(1, it.width * unit);
  ctx.lineWidth = lw;
  switch (it.type) {
    case 'line':
      ctx.beginPath(); ctx.moveTo(it.x, it.y); ctx.lineTo(it.x + it.w, it.y + it.h); ctx.stroke();
      break;
    case 'arrow': {
      const len = Math.hypot(it.w, it.h);
      if (len < 1) break;
      const head = Math.min(len * 0.6, Math.max(12 * unit, lw * 4.5));
      const ux = it.w / len, uy = it.h / len;
      const tx = it.x + it.w, ty = it.y + it.h;
      const bx = tx - ux * head, by = ty - uy * head;
      ctx.beginPath(); ctx.moveTo(it.x, it.y); ctx.lineTo(bx + ux * lw * 0.5, by + uy * lw * 0.5); ctx.stroke();
      const half = head * 0.42;
      ctx.beginPath(); ctx.moveTo(tx, ty); ctx.lineTo(bx - uy * half, by + ux * half); ctx.lineTo(bx + uy * half, by - ux * half); ctx.closePath(); ctx.fill();
      break;
    }
    case 'rect':
      ctx.lineJoin = 'miter';
      ctx.strokeRect(it.x, it.y, it.w, it.h);
      break;
    case 'ellipse':
      ctx.beginPath(); ctx.ellipse(it.x + it.w / 2, it.y + it.h / 2, Math.abs(it.w / 2), Math.abs(it.h / 2), 0, 0, Math.PI * 2); ctx.stroke();
      break;
    case 'blackout':
      ctx.globalAlpha = 1;
      ctx.fillRect(it.x, it.y, it.w, it.h);
      break;
    case 'blur': case 'pixelate': {
      ctx.globalAlpha = 1;
      const p = patch(it, base, unit);
      if (p) { ctx.imageSmoothingEnabled = it.type === 'blur'; ctx.drawImage(p, it.x, it.y, it.w, it.h); }
      break;
    }
    case 'pen': case 'highlighter': {
      const pts = it.points ?? [];
      if (pts.length < 2) break;
      if (it.type === 'highlighter') { ctx.globalCompositeOperation = 'multiply'; ctx.lineWidth = lw * 2.5; ctx.lineCap = 'butt'; }
      ctx.beginPath();
      ctx.moveTo(pts[0], pts[1]);
      if (pts.length === 2) ctx.lineTo(pts[0] + 0.01, pts[1]);
      for (let i = 2; i < pts.length; i += 2) ctx.lineTo(pts[i], pts[i + 1]);
      ctx.stroke();
      break;
    }
    case 'text': {
      const L = textLayout(ctx, it, unit);
      it.w = L.w; it.h = L.h;
      if (it.box) {
        ctx.beginPath(); ctx.roundRect(it.x, it.y, L.w, L.h, L.size * 0.2); ctx.fill();
        ctx.fillStyle = contrast(it.color);
      }
      ctx.textBaseline = 'middle';
      L.lines.forEach((line, i) => ctx.fillText(line, it.x + L.pad, it.y + L.pad + L.lineH * (i + 0.5)));
      break;
    }
    case 'step': {
      const r = it.size * unit * 0.8;
      ctx.beginPath(); ctx.arc(it.x, it.y, r, 0, Math.PI * 2); ctx.fill();
      ctx.fillStyle = contrast(it.color);
      ctx.font = `700 ${r * 1.1}px ${FONT}`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(String(it.n ?? 1), it.x, it.y + r * 0.05);
      break;
    }
    case 'stamp':
      ctx.font = `${it.size * unit * 1.6}px "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif`;
      ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
      ctx.fillText(it.emoji ?? '✅', it.x, it.y);
      break;
  }
  ctx.restore();
}

/** Paints the part of the capture inside `region` (image px) with all annotations over it. */
export function drawScene(ctx: Ctx, base: Base, items: Item[], unit: number, region: Rect): void {
  drawBase(ctx, base, region.x, region.y, region.w, region.h, region.x, region.y, region.w, region.h);
  for (const it of items) {
    const b = bounds(it, unit);
    if (it.type !== 'text' && (b.x > region.x + region.w || b.x + b.w < region.x || b.y > region.y + region.h || b.y + b.h < region.y)) continue;
    drawItem(ctx, it, unit, base);
  }
}
