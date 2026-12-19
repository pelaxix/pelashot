// File naming and saving shared by the editor and the service worker.
import { buildFilename } from './filename';
import type { Settings } from './settings';
import type { CaptureRecord } from './types';

export async function nextCounter(): Promise<number> {
  const { counter = 0 } = await chrome.storage.local.get('counter');
  const n = (counter as number) + 1;
  await chrome.storage.local.set({ counter: n });
  return n;
}

/** File names for a capture saved as `count` files with extension `ext`. */
export function fileNames(rec: CaptureRecord, s: Settings, n: number, count: number, ext: string): string[] {
  // An opened picture has no site, so its own name stands in for {domain}.
  const domain = rec.mode === 'image' ? rec.title || 'image' : undefined;
  const base = buildFilename(s.filenameTemplate, { title: rec.title, url: rec.url, mode: rec.mode, date: new Date(rec.createdAt), n, domain });
  return Array.from({ length: count }, (_, i) => (count > 1 ? `${base}_part${i + 1}.${ext}` : `${base}.${ext}`));
}

/** Sends URLs to the Downloads folder (inside the chosen subfolder). */
export async function downloadUrls(urls: string[], names: string[], s: Settings): Promise<void> {
  for (let i = 0; i < urls.length; i++) {
    await chrome.downloads.download({ url: urls[i], filename: s.subfolder ? `${s.subfolder}/${names[i]}` : names[i], saveAs: s.saveAs && i === 0, conflictAction: 'uniquify' });
  }
}

export const extensionOf = (format: string) => (format === 'jpeg' ? 'jpg' : format);
