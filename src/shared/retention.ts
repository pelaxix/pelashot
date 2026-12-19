import { deleteCapture, listCaptures } from './db';

/** Deletes captures older than the retention setting (0 keeps everything). Returns how many went. */
export async function applyRetention(days: number): Promise<number> {
  if (!(days > 0)) return 0;
  const cutoff = Date.now() - days * 86400000;
  let n = 0;
  for (const c of await listCaptures()) if (c.createdAt < cutoff) { await deleteCapture(c.id); n++; }
  return n;
}
