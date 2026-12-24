// Reading the words off a picture, for captures that have no page text: a sheet or a document
// that an app draws itself, a picture opened from a file, a page the browser does not let
// extensions read. The picture is cut into strips, each strip is read by the Tesseract engine in
// a worker (src/ocr/worker.ts), and this file turns what comes back into the same list of words
// that a capture of an ordinary page keeps (textlayer.ts). Everything here is arithmetic on
// numbers and text, so it can be tested without a browser.
import type { Word } from './textlayer';

/** What the page tells a reader. */
export type ToReader =
  /** The engine to run: its script, its compiled code, and what it knows about the language. */
  | { type: 'start'; core: string; module: WebAssembly.Module; data: ArrayBuffer }
  /**
   * A strip to read: its pixels as a canvas gives them (four bytes for each), its size, and from
   * the plan how many of its pixels make one CSS pixel of the page, how much to enlarge it, and
   * how many dots make an inch once it is enlarged.
   */
  | { type: 'read'; id: number; rgba: ArrayBuffer; w: number; h: number; scale: number; up: number; dpi: number };

/** What a reader tells the page. */
export type FromReader =
  | { type: 'ready' }
  /** How far it is with a picture, from 0 to 1. */
  | { type: 'progress'; id: number; part: number }
  /** The words of a strip, in the engine's table form (see `readsOfStrip`). */
  | { type: 'done'; id: number; tsv: string }
  | { type: 'failed'; id?: number; why: string };

/** A band of the picture that is read on its own. All values are rows of the picture. */
export interface Strip {
  /** The rows handed to the reader. */
  y: number; h: number;
  /** The rows this strip answers for: a line of text belongs to the strip that holds its middle. */
  from: number; to: number;
}

export interface ReadPlan {
  /** How many pixels of the picture are taken to make one CSS pixel of the page it shows. */
  scale: number;
  /** How much each strip is enlarged before it is read. */
  up: number;
  /** How many dots make an inch in an enlarged strip, which the engine wants to know. */
  dpi: number;
  strips: Strip[];
}

/** Letters on a screen at 100% are about 10 dots tall. The engine reads them best at half as many again. */
const WANTED_SCALE = 1.5;
/** A strip is about this tall, in the units a page is measured in (CSS pixels). */
const STRIP = 1400;
/** Neighbouring strips share this much, so a line of text up to this tall is whole in one of them. */
const SHARED = 100;
/** No strip is made shorter than this only to give every reader one. */
const SHORTEST = 500;
/** Wider than this once enlarged, a picture is read as it is: it would take too long otherwise. */
const WIDEST = 6000;
/**
 * An enlarged strip has no more pixels than this. A reader needs some tens of bytes of memory for
 * each, and several readers work at once.
 */
const MOST = 9_000_000;

/**
 * How a picture is cut up for reading. `scale` is how many of its pixels make one CSS pixel of the
 * page it shows (1 on an ordinary screen at 100%, 2 on a high density one). A picture opened from
 * a file says nothing about that, so it is taken for a screenshot at 100% unless it is too wide to
 * be one. `readers` is how many strips can be read at the same time: a picture tall enough is cut
 * into at least that many.
 */
export function readPlan(width: number, height: number, scale: number, opened = false, readers = 1): ReadPlan {
  const s = opened && width > 2600 ? WANTED_SCALE : Math.max(0.5, scale);
  let up = Math.max(1, WANTED_SCALE / s);
  if (width * up > WIDEST) up = 1;
  const tall = height / s;
  // Whole rows only: half a row would have to be made up from the two rows around it.
  const shared = Math.round((SHARED * s) / 2);
  // The rows a strip of a very wide picture can answer for and stay within MOST with what it
  // shares (one row less, because where a strip begins and ends is rounded).
  const rows = Math.max(2 * shared, Math.floor(MOST / (width * up * up)) - 2 * shared - 1);
  const count = Math.max(1, Math.ceil(tall / STRIP), Math.ceil(height / rows), Math.min(readers, Math.floor(tall / SHORTEST)));
  const strips: Strip[] = [];
  for (let i = 0; i < count; i++) {
    const from = Math.round((height * i) / count), to = Math.round((height * (i + 1)) / count);
    const y = Math.max(0, from - shared), bottom = Math.min(height, to + shared);
    strips.push({ y, h: bottom - y, from, to });
  }
  return { scale: s, up, dpi: Math.round(96 * s * up), strips };
}

const HAS_WORD = /[\p{L}\p{N}]/u;
/**
 * A word as the engine gave it, tidied: lines of a table are often read as "|", "_" or "[" stuck
 * to the word beside them. A bracket is only taken off where it has no partner in the word.
 */
export function tidy(text: string): string {
  let t = text.trim();
  for (;;) {
    const before = t;
    t = t.replace(/^[|_¦\s]+|[|_¦\s]+$/g, '');
    if (/^[[{]/.test(t) && !/[\]}]/.test(t)) t = t.slice(1);
    if (/[\]}]$/.test(t) && !/[[{]/.test(t)) t = t.slice(0, -1);
    if (t === before) break;
  }
  return t;
}

/** A word as the engine read it, placed in the picture. */
export interface Read {
  x: number; y: number; w: number; h: number;
  text: string;
  /** How sure the engine is of the word, from 0 to 100. */
  sure: number;
}

/**
 * What the engine found in one strip, placed in the picture. The engine answers with a table, one
 * row for each page, block, paragraph, line and word: level, page, block, paragraph, line, word,
 * left, top, width, height, how sure it is, text. A word takes its left and right from its own
 * row and its top and bottom from its line, so all the words of a line stand on one level. Only
 * the lines whose middle lies in the rows this strip answers for are taken.
 */
export function readsOfStrip(tsv: string, strip: Strip, up: number, size: { w: number; h: number }): Read[] {
  const reads: Read[] = [];
  let line: { top: number; height: number } | null = null;
  for (const row of tsv.split('\n')) {
    const c = row.split('\t');
    if (c.length < 12) continue;
    const level = Number(c[0]), left = Number(c[6]), top = Number(c[7]), width = Number(c[8]), height = Number(c[9]), sure = Number(c[10]);
    if (level === 4) { line = { top, height }; continue; }
    if (level !== 5 || !line) continue;
    const text = tidy(c.slice(11).join(' '));
    if (!text) continue;
    const y = strip.y + line.top / up, h = line.height / up;
    const middle = y + h / 2;
    if (middle < strip.from || middle >= strip.to) continue;
    const x = Math.max(0, left / up), right = Math.min(size.w, (left + width) / up);
    const y0 = Math.max(0, y), bottom = Math.min(size.h, y + h);
    if (right - x < 1 || bottom - y0 < 1) continue;
    reads.push({ x: round(x), y: round(y0), w: round(right - x), h: round(bottom - y0), text, sure });
  }
  return reads;
}

/**
 * How sure the engine has to be of a word, from 0 to 100, for the word to be kept. Of the words
 * it gets wrong or makes up out of a line or an icon, it is less sure than this of one in seven,
 * and of the words it gets right, of one in 1,500. A word left out cannot be found in the PDF, and
 * a word made up does little harm there, so the bar is low.
 */
const SURE = 30;
/** A mark with no letter or digit in it is only kept when the engine is this sure of it. */
const SURE_OF_MARK = 75;

/** The reads worth keeping, as the words a capture stores, in the order they are read in. */
export function toWords(reads: Read[]): Word[] {
  return leftToRight(reads.filter((r) => r.sure >= SURE && (HAS_WORD.test(r.text) || r.sure >= SURE_OF_MARK))).map((r) => [r.x, r.y, r.w, r.h, r.text]);
}

/**
 * The engine gives the pieces of text it finds in an order of its own, and the cells of one row
 * of a table often not from left to right. A PDF holds its words in the order they are written
 * to it, and a reader that meets a word to the left of the one before it on the same line may
 * run the two together. So words that follow each other and stand on one level are put in order
 * from left to right. What counts as one level is what counts as one line when the PDF is
 * written (`sameLine` in pdftext.ts): they overlap by at least half the height of the smaller.
 * Lines further apart keep the engine's order, which reads a column to its end before the next.
 */
export function leftToRight(reads: Read[]): Read[] {
  const level = (a: Read, b: Read) => Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) >= 0.5 * Math.min(a.h, b.h);
  const out: Read[] = [];
  for (let i = 0; i < reads.length;) {
    let j = i + 1;
    while (j < reads.length && level(reads[j - 1], reads[j])) j++;
    out.push(...reads.slice(i, j).sort((a, b) => a.x - b.x));
    i = j;
  }
  return out;
}

const round = (n: number) => Math.round(n * 10) / 10;

/**
 * The words of all strips as one list, top strip first. Where two strips meet, a line whose middle
 * falls right on the border could be claimed by both: of two words in nearly the same place, the
 * second is left out.
 */
export function joinStrips(parts: Read[][]): Read[] {
  const out: Read[] = [];
  let before: Read[] = [];
  for (const part of parts) {
    const kept = part.filter((r) => !before.some((b) => samePlace(b, r)));
    out.push(...kept);
    before = part;
  }
  return out;
}

function samePlace(a: Read, b: Read): boolean {
  const w = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x), h = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return w > 0 && h > 0 && w * h > 0.5 * Math.min(a.w * a.h, b.w * b.h);
}

/**
 * The words a page gave as text together with the words read off its picture. The page's own
 * words are exact, so they all stay, in their order. A read word is added after them unless it is
 * one of them read again: its middle lies on a page word, or the middle of a page word lies on
 * it (as when the page has "14" and "min" and the engine read "14min"). What is left is what the
 * page drew itself: the cells of a sheet, the writing in an image.
 */
export function withReads(own: Word[], read: Word[]): Word[] {
  if (!own.length) return read;
  // The page's words by where they are, so that each read word is only compared with its neighbours.
  const CELL = 128;
  const cells = new Map<string, Word[]>();
  const over = (w: Word, each: (key: string) => boolean | void): boolean => {
    for (let cx = Math.floor(w[0] / CELL); cx <= Math.floor((w[0] + w[2]) / CELL); cx++) {
      for (let cy = Math.floor(w[1] / CELL); cy <= Math.floor((w[1] + w[3]) / CELL); cy++) if (each(`${cx},${cy}`)) return true;
    }
    return false;
  };
  for (const w of own) over(w, (key) => { const list = cells.get(key); if (list) list.push(w); else cells.set(key, [w]); });
  const middleOn = (a: Word, b: Word): boolean => {
    const x = a[0] + a[2] / 2, y = a[1] + a[3] / 2;
    return x >= b[0] && x <= b[0] + b[2] && y >= b[1] && y <= b[1] + b[3];
  };
  return [...own, ...read.filter((r) => !over(r, (key) => cells.get(key)?.some((w) => middleOn(r, w) || middleOn(w, r))))];
}
