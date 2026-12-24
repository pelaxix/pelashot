// IndexedDB wrapper. Captures, their image tiles and in-flight frames live here; every extension
// context (service worker, offscreen document, pages) opens the same database.
import type { CaptureRecord, FrameRecord, TileRecord } from './types';

// The extension was first called FullShot. The database keeps that name so captures taken with
// earlier builds stay in history.
const NAME = 'fullshot';
let dbp: Promise<IDBDatabase> | null = null;

/** A new id for a capture: sorts by time, and two made in the same instant still differ. */
export const newId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;

export function openDb(): Promise<IDBDatabase> {
  dbp ??= new Promise((resolve, reject) => {
    const r = indexedDB.open(NAME, 1);
    r.onupgradeneeded = () => {
      const db = r.result;
      db.createObjectStore('captures', { keyPath: 'id' }).createIndex('createdAt', 'createdAt');
      db.createObjectStore('tiles', { keyPath: ['captureId', 'index'] });
      db.createObjectStore('frames', { keyPath: ['captureId', 'index'] });
      db.createObjectStore('kv');
    };
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => { dbp = null; reject(r.error); };
  });
  return dbp;
}

function done<T>(r: IDBRequest<T>): Promise<T> {
  return new Promise((resolve, reject) => { r.onsuccess = () => resolve(r.result); r.onerror = () => reject(r.error); });
}
async function store(name: string, mode: IDBTransactionMode = 'readonly') {
  return (await openDb()).transaction(name, mode).objectStore(name);
}
/**
 * Stores one record and waits until it is really kept. A write counts as accepted before its
 * picture is on the disk, and a page that moves on at that moment can lose it, or a full disk
 * can still refuse it.
 */
async function keep(name: string, record: unknown): Promise<void> {
  const tx = (await openDb()).transaction(name, 'readwrite');
  tx.objectStore(name).put(record);
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error); });
}
const range = (captureId: string) => IDBKeyRange.bound([captureId, 0], [captureId, Number.MAX_SAFE_INTEGER]);

export const putFrame = async (f: FrameRecord) => { await done((await store('frames', 'readwrite')).put(f)); };
export const getFrame = async (captureId: string, index: number) => done<FrameRecord | undefined>((await store('frames')).get([captureId, index]));
export const deleteFrames = async (captureId: string) => { await done((await store('frames', 'readwrite')).delete(range(captureId))); };
export const clearFrames = async () => { await done((await store('frames', 'readwrite')).clear()); };

export const putTile = (t: TileRecord) => keep('tiles', t);
export const getTile = async (captureId: string, index: number) => done<TileRecord | undefined>((await store('tiles')).get([captureId, index]));

export const putCapture = (c: CaptureRecord) => keep('captures', c);
export const getCapture = async (id: string) => done<CaptureRecord | undefined>((await store('captures')).get(id));
/**
 * Changes a stored capture, reading and writing it in one transaction: a capture deleted in the
 * meantime stays deleted, and the write can still finish while its page is being closed.
 */
export async function updateCapture(id: string, change: (c: CaptureRecord) => void): Promise<void> {
  const tx = (await openDb()).transaction('captures', 'readwrite');
  const captures = tx.objectStore('captures');
  const read = captures.get(id);
  read.onsuccess = () => {
    const c = read.result as CaptureRecord | undefined;
    if (!c) return;
    change(c);
    captures.put(c);
  };
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = tx.onabort = () => reject(tx.error); });
}
export const listCaptures = async () => (await done<CaptureRecord[]>((await store('captures')).getAll())).sort((a, b) => b.createdAt - a.createdAt);

/** Everything kept for one capture: its record, its image, any leftover frames and its page text. */
export async function deleteCapture(id: string): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['captures', 'tiles', 'frames', 'kv'], 'readwrite');
  tx.objectStore('captures').delete(id);
  tx.objectStore('tiles').delete(range(id));
  tx.objectStore('frames').delete(range(id));
  tx.objectStore('kv').delete(`text:${id}`);
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
}

export async function clearAll(): Promise<void> {
  const db = await openDb();
  const tx = db.transaction(['captures', 'tiles', 'frames', 'kv'], 'readwrite');
  for (const s of ['captures', 'tiles', 'frames']) tx.objectStore(s).clear();
  // The key-value store also holds the chosen save folder, which stays.
  tx.objectStore('kv').delete(IDBKeyRange.bound('text:', 'text:\uffff'));
  await new Promise<void>((resolve, reject) => { tx.oncomplete = () => resolve(); tx.onerror = () => reject(tx.error); });
}

export const kvGet = async <T>(key: string) => done<T | undefined>((await store('kv')).get(key));
export const kvSet = async (key: string, value: unknown) => { await done((await store('kv', 'readwrite')).put(value, key)); };
export const kvDelete = async (key: string) => { await done((await store('kv', 'readwrite')).delete(key)); };
