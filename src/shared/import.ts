// Brings a picture from a file, the clipboard or a drop into history, where the editor opens it
// like any capture. The picture is redrawn into the same tiles a capture uses, so only its pixels
// are kept: nothing of what the file says about where, when or with what it was made.
import { deleteCapture, newId, putCapture, putTile } from './db';
import { tileLayout } from './plan';
import { canvasLimits, makeThumb } from './stitch';
import type { CaptureRecord } from './types';

/** Thrown for a file that cannot be opened, with a message meant for the person who chose it. */
export class CannotOpen extends Error {}

export const IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/bmp', 'image/avif'];
export const IMAGE_KINDS = 'PNG, JPEG, WebP, GIF, BMP and AVIF';

/**
 * The name an opened picture goes by: its file name without folders or extension. A picture
 * pasted from the clipboard has no name of its own (the browser calls every one "image.png").
 */
export function importTitle(fileName: string, pasted = false): string {
  const base = fileName.replace(/^.*[\\/]/, '').trim();
  if (!base || (pasted && /^image\.\w+$/i.test(base))) return pasted ? 'Pasted image' : 'Image';
  return base.replace(/\.[a-z0-9]{2,5}$/i, '').trim() || base;
}

/** Whether a file is worth trying to read as a picture. One with no type at all gets the benefit of the doubt. */
export const looksLikeImage = (file: { type: string }) => file.type === '' || file.type.startsWith('image/');

/**
 * What a drop without a file in it was meant to bring, going by what came with it. A picture
 * dragged from a web page often comes as its address alone. 'inline' is a picture whose address
 * holds all of it, so it can be opened; 'online' is one that would have to be fetched.
 */
export function droppedPicture(list: string, html: string): { kind: 'inline'; url: string } | { kind: 'online' | 'link' | 'nothing' } {
  const url = list.split(/\r?\n/).find((l) => l && !l.startsWith('#'))?.trim() ?? '';
  if (/^data:image\//i.test(url)) return { kind: 'inline', url };
  // A picture inside a link brings the link's address, and its own only in the piece of page that comes along.
  const src = /<img\b[^>]*?\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)')/i.exec(html);
  const own = (src?.[1] ?? src?.[2] ?? '').trim();
  if (/^data:image\//i.test(own)) return { kind: 'inline', url: own };
  if (src || /^[^?#]*\.(png|jpe?g|webp|gif|bmp|avif)([?#]|$)/i.test(url)) return { kind: 'online' };
  return { kind: url ? 'link' : 'nothing' };
}

/** True when any pixel of the canvas lets what is behind it show through. */
function seeThrough(ctx: OffscreenCanvasRenderingContext2D, w: number, h: number): boolean {
  const rows = Math.max(1, Math.floor(4_000_000 / w));
  for (let y = 0; y < h; y += rows) {
    const data = ctx.getImageData(0, y, w, Math.min(rows, h - y)).data;
    for (let i = 3; i < data.length; i += 4) if (data[i] !== 255) return true;
  }
  return false;
}

/** Stores a picture as a new entry in history and returns its record (without the thumbnail). */
export async function importImage(file: Blob, title: string): Promise<CaptureRecord> {
  let bmp: ImageBitmap;
  try {
    // Photos are stored as the camera was held, with a note in the file on how to turn them: follow it.
    bmp = await createImageBitmap(file, { imageOrientation: 'from-image' });
  } catch {
    // A file that is gone or still being written (a screenshot dragged off the corner of the screen) is not a wrong kind of file.
    const there = await file.slice(0, 1).arrayBuffer().then(() => true, () => false);
    if (!there) throw new CannotOpen('The browser could not read this file. It may have been moved, or not be fully saved yet. Save it to a folder first, then open it from there.');
    throw new CannotOpen(`PelaShot could not read this file as a picture. It opens ${IMAGE_KINDS} files.`);
  }
  const id = newId();
  try {
    const { side } = canvasLimits();
    if (bmp.width > side) throw new CannotOpen(`This picture is ${bmp.width} pixels wide. The widest PelaShot can open is ${side} pixels.`);
    const tiles = tileLayout(bmp.width, bmp.height, side, 24_000_000);
    // Formats that cannot be see-through are not checked for it.
    const mayShowThrough = !/^image\/(jpeg|bmp)$/.test(file.type);
    let clear = false;
    let bytes = 0;
    let thumb: Blob | null = null;
    for (let i = 0; i < tiles.length; i++) {
      const t = tiles[i];
      const check = mayShowThrough && !clear;
      const canvas = new OffscreenCanvas(t.w, t.h);
      const ctx = canvas.getContext('2d', { willReadFrequently: check })!;
      ctx.drawImage(bmp, 0, t.y, t.w, t.h, 0, 0, t.w, t.h);
      if (check) clear = seeThrough(ctx, t.w, t.h);
      // A capture is a solid picture, and the editor and every export count on that: white goes behind.
      ctx.globalCompositeOperation = 'destination-over';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, t.w, t.h);
      const blob = await canvas.convertToBlob({ type: 'image/png' });
      bytes += blob.size;
      await putTile({ captureId: id, index: i, blob });
      if (i === 0) thumb = await makeThumb(canvas);
    }
    const record: CaptureRecord = {
      id, url: '', title, domain: '', mode: 'image', createdAt: Date.now(),
      width: bmp.width, height: bmp.height, scale: 1, tiles, bytes,
      notice: clear ? 'This picture had see-through areas. They are shown and saved as white.' : undefined,
    };
    await putCapture({ ...record, thumb: thumb! });
    return record;
  } catch (e) {
    await deleteCapture(id).catch(() => {});
    throw e;
  } finally {
    bmp.close();
  }
}
