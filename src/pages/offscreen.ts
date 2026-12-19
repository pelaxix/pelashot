// Offscreen document: has a DOM, so it can stitch on canvases, make blob URLs for downloads and
// write to the clipboard, none of which a service worker can do.
import { getCapture, putCapture } from '../shared/db';
import { exportImages, formatFor, outputSize } from '../shared/export';
import { writableFolder, writeToFolder } from '../shared/folder';
import { buildPdf, pdfOptions } from '../shared/pdf';
import { emptyEdits, type Edits } from '../shared/render';
import { extensionOf, fileNames } from '../shared/save';
import type { Settings } from '../shared/settings';
import { stitch, type StitchJob } from '../shared/stitch';
import type { CaptureAbout, CaptureRecord } from '../shared/types';

interface SavedFile { url?: string; name: string }

// Files on their way to Downloads are lent to the browser as blob URLs. Each one is let go of a
// minute after the service worker says its download has started, or after a quarter of an hour
// if that word never comes. The clocks run here because this document, unlike the worker, stays.
const lent = new Map<string, number>();
function expire(url: string, ms: number): void {
  clearTimeout(lent.get(url));
  lent.set(url, window.setTimeout(() => { URL.revokeObjectURL(url); lent.delete(url); }, ms));
}
function lend(blob: Blob): string {
  const url = URL.createObjectURL(blob);
  expire(url, 15 * 60_000);
  return url;
}

/**
 * Renders a capture in the default format. If a save folder is set and still writable the files
 * go straight there; otherwise blob URLs go back to the service worker for a normal download.
 */
async function save(id: string, s: Settings, n: number): Promise<{ folder?: string; files: SavedFile[] }> {
  const rec = await getCapture(id);
  if (!rec) throw new Error('Capture not found');
  const edits = rec.edits as Edits | undefined;
  const format = formatFor(s.format, outputSize(rec, edits ?? emptyEdits()).w);
  const blobs = await exportImages(rec, edits, format, s.quality);
  const names = fileNames(rec, s, n, blobs.length, extensionOf(format));
  return deliver(blobs, names, s);
}

async function deliver(blobs: Blob[], names: string[], s: Settings): Promise<{ folder?: string; files: SavedFile[] }> {
  if (s.useFolder) {
    const dir = await writableFolder(false);
    if (dir) {
      try {
        const used = await writeToFolder(dir, blobs, names);
        return { folder: dir.name, files: used.map((name) => ({ name })) };
      } catch { /* fall back to Downloads below */ }
    }
  }
  return { files: blobs.map((b, i) => ({ url: lend(b), name: names[i] })) };
}

async function pdf(ids: string[], s: Settings, n: number, label = 'alltabs'): Promise<{ folder?: string; files: SavedFile[] }> {
  const sources = [];
  for (const id of ids) { const rec = await getCapture(id); if (rec) sources.push({ rec, edits: rec.edits as Edits | undefined }); }
  if (!sources.length) throw new Error('Capture not found');
  const blob = await buildPdf(sources, pdfOptions(s));
  // A PDF of several captures is named after the first, with what they are together ("alltabs", "list") where the mode goes.
  const [name] = fileNames(ids.length > 1 ? { ...sources[0].rec, mode: label } : sources[0].rec, s, n, 1, 'pdf');
  return deliver([blob], [name], s);
}

async function handle(msg: { type: string } & Record<string, unknown>): Promise<unknown> {
  switch (msg.type) {
    case 'stitch': {
      // Stitches the frames and stores the finished capture. The reply is the stored record
      // without its thumbnail, which cannot travel in a message.
      const res = await stitch(msg.job as StitchJob);
      const record: CaptureRecord = { ...(msg.about as CaptureAbout), width: res.width, height: res.height, tiles: res.tiles, bytes: res.bytes };
      await putCapture({ ...record, thumb: res.thumb });
      return record;
    }
    case 'save': return save(msg.id as string, msg.settings as Settings, msg.n as number);
    case 'pdf': return pdf(msg.ids as string[], msg.settings as Settings, msg.n as number, msg.label as string | undefined);
    case 'revoke': for (const u of msg.urls as string[]) if (lent.has(u)) expire(u, 60_000); return { ok: true };
    default: return undefined;
  }
}

chrome.runtime.onMessage.addListener((msg, _sender, respond) => {
  if (!msg || msg.ns !== 'pelashot' || msg.target !== 'offscreen') return;
  handle(msg).then(respond, (e) => respond({ error: String(e?.message ?? e) }));
  return true;
});
