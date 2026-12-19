// "Save to any folder": the user picks a folder once (File System Access API) and PelaShot keeps
// writing there, including cloud-synced folders. The handle lives in IndexedDB.
import { kvDelete, kvGet, kvSet } from './db';

const KEY = 'saveFolder';
type Dir = FileSystemDirectoryHandle & {
  queryPermission(o: { mode: 'readwrite' }): Promise<PermissionState>;
  requestPermission(o: { mode: 'readwrite' }): Promise<PermissionState>;
};

export const getFolder = () => kvGet<Dir>(KEY);
export const forgetFolder = () => kvDelete(KEY);

/** Opens the folder picker. Must be called from a click. */
export async function chooseFolder(): Promise<string | null> {
  const pick = (window as unknown as { showDirectoryPicker?: (o: object) => Promise<Dir> }).showDirectoryPicker;
  if (!pick) throw new Error('This browser cannot save to a chosen folder');
  try {
    const dir = await pick({ id: 'pelashot-save', mode: 'readwrite' });
    await kvSet(KEY, dir);
    return dir.name;
  } catch (e) {
    if ((e as Error).name === 'AbortError') return null;
    throw e;
  }
}

/**
 * The chosen folder if we may write to it. With `ask` (only valid inside a click) the browser may
 * show its permission prompt once; without it, a folder that needs a prompt counts as unavailable.
 */
export async function writableFolder(ask: boolean): Promise<Dir | null> {
  const dir = await getFolder();
  if (!dir) return null;
  try {
    let state = await dir.queryPermission({ mode: 'readwrite' });
    if (state === 'prompt' && ask) state = await dir.requestPermission({ mode: 'readwrite' });
    return state === 'granted' ? dir : null;
  } catch {
    return null;
  }
}

async function freeName(dir: Dir, name: string): Promise<string> {
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name, ext = dot > 0 ? name.slice(dot) : '';
  for (let i = 0; i < 1000; i++) {
    const candidate = i ? `${stem} (${i})${ext}` : name;
    try { await dir.getFileHandle(candidate); } catch (e) {
      if ((e as Error).name === 'NotFoundError') return candidate;
      throw e;
    }
  }
  return `${stem} ${Date.now()}${ext}`;
}

/** Writes files into the folder without overwriting anything. Returns the names actually used. */
export async function writeToFolder(dir: Dir, blobs: Blob[], names: string[]): Promise<string[]> {
  const used: string[] = [];
  for (let i = 0; i < blobs.length; i++) {
    const name = await freeName(dir, names[i]);
    const file = await dir.getFileHandle(name, { create: true });
    const w = await file.createWritable();
    await w.write(blobs[i]);
    await w.close();
    used.push(name);
  }
  return used;
}
