// Paints captured frames into the final image, split into tiles when it is too large for one canvas.
import { getFrame, putTile } from './db';
import { HAIRLINE, tileLayout, toPixelOps } from './plan';
import type { DrawOp, TileInfo } from './types';

export interface StitchJob { captureId: string; ops: DrawOp[]; scale: number; size: { w: number; h: number } }
export interface StitchResult { width: number; height: number; tiles: TileInfo[]; bytes: number; thumb: Blob }

/** Largest canvas this browser will really give us, probed once. */
let limits: { side: number; area: number } | null = null;
export function canvasLimits(): { side: number; area: number } {
  if (limits) return limits;
  const works = (w: number, h: number) => {
    try {
      const c = new OffscreenCanvas(w, h);
      const ctx = c.getContext('2d');
      if (!ctx) return false;
      ctx.fillStyle = '#010203';
      ctx.fillRect(w - 1, h - 1, 1, 1);
      return ctx.getImageData(w - 1, h - 1, 1, 1).data[2] === 3;
    } catch { return false; }
  };
  let side = 32767;
  while (side > 4096 && !works(1, side)) side = Math.floor(side / 2);
  limits = { side, area: 268_000_000 };
  return limits;
}

export async function stitch(job: StitchJob): Promise<StitchResult> {
  const { side } = canvasLimits();
  // Stored tiles stay small (about 24 megapixels) so the editor only ever decodes a few at a time.
  const area = 24_000_000;
  const width = Math.max(1, Math.round(job.size.w * job.scale));
  const height = Math.max(1, Math.round(job.size.h * job.scale));
  const tiles = tileLayout(width, height, side, area);
  const ops = toPixelOps(job.ops, job.scale);
  // How many pixels a frame may be short of its strip by rounding alone.
  const short = Math.ceil(HAIRLINE * job.scale) + 1;
  const cache = new Map<number, ImageBitmap>();
  const bitmap = async (index: number) => {
    let b = cache.get(index);
    if (!b) {
      const rec = await getFrame(job.captureId, index);
      if (!rec) throw new Error(`Frame ${index} is missing`);
      b = await createImageBitmap(rec.blob);
      cache.set(index, b);
      for (const k of cache.keys()) if (cache.size > 3 && k !== index) { cache.get(k)!.close(); cache.delete(k); }
    }
    return b;
  };

  let bytes = 0;
  let thumb: Blob | null = null;
  for (let i = 0; i < tiles.length; i++) {
    const t = tiles[i];
    const canvas = new OffscreenCanvas(t.w, t.h);
    const ctx = canvas.getContext('2d')!;
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, t.w, t.h);
    for (const o of ops) {
      if (o.dy + o.h <= t.y || o.dy >= t.y + t.h) continue;
      const img = await bitmap(o.frame);
      const w = Math.min(o.w, img.width - o.sx);
      const h = Math.min(o.h, img.height - o.sy);
      if (w <= 0 || h <= 0) continue;
      const x = o.dx, y = o.dy - t.y;
      ctx.drawImage(img, o.sx, o.sy, w, h, x, y, w, h);
      // At odd zoom levels the window is not a whole number of pixels, and a frame can be a pixel
      // short of its strip. Its last row or column is repeated there, or the white behind would
      // show as a line across the picture.
      const right = o.w - w, below = o.h - h;
      if (below > 0 && below <= short) ctx.drawImage(img, o.sx, o.sy + h - 1, w, 1, x, y + h, w, below);
      if (right > 0 && right <= short) ctx.drawImage(img, o.sx + w - 1, o.sy, 1, h, x + w, y, right, h);
      if (below > 0 && below <= short && right > 0 && right <= short) ctx.drawImage(img, o.sx + w - 1, o.sy + h - 1, 1, 1, x + w, y + h, right, below);
    }
    const blob = await canvas.convertToBlob({ type: 'image/png' });
    bytes += blob.size;
    await putTile({ captureId: job.captureId, index: i, blob });
    if (i === 0) thumb = await makeThumb(canvas);
  }
  for (const b of cache.values()) b.close();
  return { width: tiles[0].w, height, tiles, bytes, thumb: thumb! };
}

/** The small picture shown in history: the top of the image, 360 px wide. */
export async function makeThumb(src: OffscreenCanvas): Promise<Blob> {
  const w = 360;
  const scale = w / src.width;
  const h = Math.max(1, Math.min(Math.round(src.height * scale), 270));
  const c = new OffscreenCanvas(w, h);
  const ctx = c.getContext('2d')!;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, w, h);
  ctx.imageSmoothingQuality = 'high';
  ctx.drawImage(src, 0, 0, src.width, h / scale, 0, 0, w, h);
  return c.convertToBlob({ type: 'image/jpeg', quality: 0.8 });
}
