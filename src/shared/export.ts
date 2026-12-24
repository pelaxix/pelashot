// Turns a stored capture (plus any edits) into image files.
import { getTile } from './db';
import { tileLayout } from './plan';
import { drawScene, emptyEdits, type Base, type Edits } from './render';
import { canvasLimits } from './stitch';
import type { CaptureRecord, Rect } from './types';

export type ImageFormat = 'png' | 'jpeg' | 'webp';

/** Loads tile bitmaps on demand and keeps only a few in memory. */
export class TileStore implements Base {
  tiles: CaptureRecord['tiles'];
  private cache = new Map<number, ImageBitmap>();
  private pending = new Map<number, Promise<void>>();
  onload: (() => void) | null = null;
  /** Told when a part of the picture that was asked for by drawing it cannot be loaded. */
  onfail: ((e: unknown) => void) | null = null;
  constructor(private id: string, rec: CaptureRecord, private keep = 3) { this.tiles = rec.tiles; }

  bitmap(index: number): ImageBitmap | undefined {
    const b = this.cache.get(index);
    if (b) { this.cache.delete(index); this.cache.set(index, b); return b; }
    // A part that failed is not asked for again on every redraw. An export still tries it afresh.
    if (!this.failed.has(index)) this.load(index).catch((e) => { this.failed.add(index); this.onfail?.(e); });
    return undefined;
  }

  private pinned = new Set<number>();
  private failed = new Set<number>();

  load(index: number): Promise<void> {
    if (this.cache.has(index)) return Promise.resolve();
    let p = this.pending.get(index);
    if (!p) {
      p = (async () => {
        const rec = await getTile(this.id, index);
        if (!rec) throw new Error('The image for this capture is missing');
        this.cache.set(index, await createImageBitmap(rec.blob));
        this.failed.delete(index);
        this.trim();
        this.onload?.();
      })().finally(() => this.pending.delete(index));
      this.pending.set(index, p);
    }
    return p;
  }

  /** Drops the least recently used tiles, but never one that the current job still needs. */
  private trim(): void {
    for (const key of [...this.cache.keys()]) {
      if (this.cache.size <= Math.max(this.keep, this.pinned.size)) break;
      if (this.pinned.has(key)) continue;
      this.cache.get(key)!.close();
      this.cache.delete(key);
    }
  }

  /** Loads every tile that touches rows [y, y + h) and keeps them all in memory until the next call. */
  async loadRange(y: number, h: number): Promise<void> {
    this.pinned.clear();
    for (let i = 0; i < this.tiles.length; i++) if (this.tiles[i].y < y + h && this.tiles[i].y + this.tiles[i].h > y) this.pinned.add(i);
    this.trim();
    for (const i of this.pinned) await this.load(i);
  }

  close(): void { for (const b of this.cache.values()) b.close(); this.cache.clear(); }
}

export function outputRegion(rec: CaptureRecord, edits: Edits): Rect {
  return edits.crop ?? { x: 0, y: 0, w: rec.width, h: rec.height };
}

export function outputSize(rec: CaptureRecord, edits: Edits): { w: number; h: number } {
  const r = outputRegion(rec, edits);
  return { w: Math.max(1, Math.round(r.w * edits.outScale)), h: Math.max(1, Math.round(r.h * edits.outScale)) };
}

export interface Piece { canvas: OffscreenCanvas; y: number; h: number }

/**
 * Renders the capture as one canvas when it fits the browser's canvas limits, or as several
 * stacked pieces when it does not. `maxPieceHeight` forces smaller pieces (used for PDF pages).
 */
export async function* renderPieces(rec: CaptureRecord, edits: Edits | undefined, store: TileStore, opts: { background?: string; maxPieceHeight?: number; readback?: boolean } = {}): AsyncGenerator<Piece> {
  const e = edits ?? emptyEdits();
  const region = outputRegion(rec, e);
  const size = outputSize(rec, e);
  const lim = canvasLimits();
  const side = opts.maxPieceHeight ? Math.min(lim.side, opts.maxPieceHeight) : lim.side;
  const pieces = tileLayout(size.w, size.h, side, Math.min(lim.side * lim.side, 200_000_000));
  const s = e.outScale;
  for (const p of pieces) {
    const canvas = new OffscreenCanvas(p.w, p.h);
    // Canvases that will be read back pixel by pixel (PDF) stay in main memory, which makes that fast.
    const ctx = canvas.getContext('2d', { willReadFrequently: !!opts.readback })!;
    if (opts.background) { ctx.fillStyle = opts.background; ctx.fillRect(0, 0, p.w, p.h); }
    const part: Rect = { x: region.x, y: region.y + p.y / s, w: region.w, h: p.h / s };
    // Annotations near a piece edge (blur padding, thick strokes) need a little of the neighbours.
    await store.loadRange(part.y - 200, part.h + 400);
    ctx.imageSmoothingQuality = 'high';
    ctx.scale(s, s);
    ctx.translate(-part.x, -part.y);
    ctx.beginPath(); ctx.rect(part.x, part.y, part.w, part.h); ctx.clip();
    drawScene(ctx, store, e.items, rec.scale, part);
    yield { canvas, y: p.y, h: p.h };
  }
}

/** The longest side a file of each format can have. A WebP file stops at 16,383 px, and the browser quietly cuts off the rest of a taller picture. */
export const MAX_SIDE: Record<ImageFormat, number> = { png: Infinity, jpeg: 65535, webp: 16383 };

/** The format a picture this wide is saved in: the one asked for, or PNG when a file of that format cannot be so wide. A picture that is too tall is saved in parts instead. */
export const formatFor = (format: ImageFormat, width: number): ImageFormat => (width > MAX_SIDE[format] ? 'png' : format);

export async function exportImages(rec: CaptureRecord, edits: Edits | undefined, format: ImageFormat, quality: number): Promise<Blob[]> {
  const e = edits ?? emptyEdits();
  // Untouched single-tile PNG: hand back the stored file as is.
  if (format === 'png' && !e.items.length && !e.crop && e.outScale === 1 && rec.tiles.length === 1) {
    const t = await getTile(rec.id, 0);
    if (t) return [t.blob];
  }
  const store = new TileStore(rec.id, rec, 2);
  const out: Blob[] = [];
  try {
    const maxPieceHeight = Number.isFinite(MAX_SIDE[format]) ? MAX_SIDE[format] : undefined;
    for await (const piece of renderPieces(rec, e, store, { background: format === 'png' ? undefined : '#ffffff', maxPieceHeight })) {
      out.push(await piece.canvas.convertToBlob({ type: `image/${format}`, quality: quality / 100 }));
    }
  } finally { store.close(); }
  return out;
}
