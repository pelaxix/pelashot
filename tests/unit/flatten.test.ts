import { describe, expect, it } from 'vitest';
import { enlarged, flatten, flattenGrey, greyOf } from '../../src/shared/flatten';

/** A grey picture to draw test pages on: boxes, lines, and words made of thin strokes. */
class Pic {
  d: Uint8Array;
  constructor(public w: number, public h: number, fill = 255) { this.d = new Uint8Array(w * h).fill(fill); }
  rect(x: number, y: number, w: number, h: number, v: number): this {
    for (let yy = y; yy < y + h; yy++) this.d.fill(v, yy * this.w + x, yy * this.w + x + w);
    return this;
  }
  /** A word: letters 5 wide and 9 tall, shaped like "l", "n" and "o", with strokes one pixel thick. */
  word(x: number, y: number, letters: number, v: number): this {
    for (let k = 0; k < letters; k++) {
      const lx = x + k * 7;
      this.rect(lx, y, 1, 9, v);
      if (k % 3 !== 0) this.rect(lx + 4, y + 3, 1, 6, v).rect(lx, y + 3, 5, 1, v);
      if (k % 3 === 2) this.rect(lx, y + 8, 5, 1, v);
    }
    return this;
  }
  at(x: number, y: number): number { return this.d[y * this.w + x]; }
  count(test: (v: number) => boolean): number { return this.d.reduce((n, v) => n + (test(v) ? 1 : 0), 0); }
  /** The same picture with every pixel made into four, as a screen of twice the density shows it. */
  twice(): Pic {
    const p = new Pic(this.w * 2, this.h * 2);
    for (let y = 0; y < p.h; y++) for (let x = 0; x < p.w; x++) p.d[y * p.w + x] = this.d[(y >> 1) * this.w + (x >> 1)];
    return p;
  }
  /** What the reader is given: the picture as paper and ink. */
  flat(scale = 1): Pic {
    const out = new Pic(this.w, this.h);
    out.d = flattenGrey(this.d.slice(), this.w, this.h, scale);
    return out;
  }
}

const WHITE = (v: number) => v === 255;
const DARK = (v: number) => v <= 30;
const X = 40, Y = 40, CW = 120, CH = 28, COLS = 4, ROWS = 6;
/**
 * A table on a white page: grey lines one pixel thick, a word in every cell but those of the
 * second column below the first row. With `headed`, the first row is a dark bar with light words.
 */
function table(headed: boolean): Pic {
  const p = new Pic(640, 300);
  if (headed) p.rect(X, Y, COLS * CW + 1, CH, 40);
  for (let r = headed ? 1 : 0; r <= ROWS; r++) p.rect(X, Y + r * CH, COLS * CW + 1, 1, 200);
  for (let c = 0; c <= COLS; c++) p.rect(X + c * CW, Y + (headed ? CH : 0), 1, (ROWS - (headed ? 1 : 0)) * CH + 1, 200);
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      if (headed && r === 0) p.word(X + 10 + c * CW, Y + 10, 6, 240);
      else if (!(c === 1 && r > 0)) p.word(X + 10 + c * CW, Y + 10 + r * CH, 6, 30);
    }
  }
  return p;
}

describe('flattenGrey', () => {
  it('leaves black writing on a white page exactly as it is', () => {
    const p = new Pic(400, 200).word(30, 40, 8, 0).word(100, 40, 6, 0).word(30, 60, 9, 0);
    expect([...p.flat().d]).toEqual([...p.d]);
  });

  it('turns light writing on a dark box into dark writing on white', () => {
    const p = new Pic(400, 200).rect(40, 60, 200, 30, 40).word(50, 70, 8, 240).word(120, 70, 6, 240).word(40, 30, 7, 20);
    const f = p.flat();
    expect([f.at(42, 62), f.at(5, 5)]).toEqual([255, 255]);
    expect(f.at(50, 73)).toBe(0);
    expect(f.at(40, 33)).toBe(0);
    // Nothing is left of the box: the strokes of the words are all that is not white.
    expect(f.count((v) => !WHITE(v))).toBe(p.count((v) => v === 240 || v === 20));
  });

  it('makes grey writing on a tinted cell nearly as dark as black on white', () => {
    const p = new Pic(400, 200).rect(40, 60, 200, 30, 225).word(50, 70, 8, 130).word(120, 70, 6, 130);
    const f = p.flat();
    expect(f.at(42, 62)).toBe(255);
    expect(DARK(f.at(50, 73))).toBe(true);
  });

  it('reads a dark page as paper too', () => {
    const p = new Pic(400, 200, 30).word(30, 40, 8, 230).word(100, 40, 6, 230).rect(30, 80, 120, 28, 70).word(40, 90, 6, 250);
    const f = p.flat();
    expect([f.at(5, 5), f.at(33, 83)]).toEqual([255, 255]);
    expect([f.at(30, 43), f.at(40, 93)]).toEqual([0, 0]);
  });

  it('takes out the lines of a table and keeps what is in the cells', () => {
    const p = table(false), f = p.flat();
    expect(f.count((v) => !WHITE(v))).toBe(p.count((v) => v === 30));
    expect(f.count(DARK)).toBe(p.count((v) => v === 30));
    expect(f.at(X + 10, Y + 12)).toBe(0);
  });

  it('keeps the empty cells under a dark header row white', () => {
    const p = table(true), f = p.flat();
    // The header bar is paper, its light words are ink.
    expect(f.at(X + 3, Y + 3)).toBe(255);
    expect(f.at(X + 10, Y + 12)).toBe(0);
    // An empty cell right under the bar, and one further down, are measured against the cells beside them, not the bar.
    expect([f.at(X + CW + 30, Y + CH + 12), f.at(X + CW + 30, Y + 3 * CH + 12)]).toEqual([255, 255]);
    expect(f.count((v) => !WHITE(v) && !DARK(v))).toBe(0);
    expect(f.count(DARK)).toBe(p.count((v) => v === 30 || v === 240));
  });

  it('measures an empty rounded field against the page it lies on, not the dark bar above it', () => {
    // A dark bar with light words, and right under it a white field with round ends and a thin
    // grey outline. The field is no box, so it is not paper itself; the bar is nearer to most of
    // it than the page is.
    const p = new Pic(400, 200).rect(0, 40, 400, 30, 40).word(20, 50, 8, 240).word(200, 50, 6, 240);
    const inside: number[] = [];
    for (let y = 70; y < 94; y++) {
      for (let x = 60; x < 120; x++) {
        const cx = Math.min(Math.max(x + 0.5, 72), 108), far = Math.hypot(x + 0.5 - cx, y + 0.5 - 82);
        if (far <= 12) { p.d[y * 400 + x] = far > 11 ? 200 : 255; if (far <= 11) inside.push(y * 400 + x); }
      }
    }
    const f = p.flat();
    expect(inside.length).toBeGreaterThan(1000);
    expect(inside.filter((i) => f.d[i] !== 255).length).toBe(0);
    expect(f.at(20, 53)).toBe(0);
  });

  it('works out the same on a screen of twice the density', () => {
    for (const p of [table(false), table(true)]) expect([...p.twice().flat(2).d]).toEqual([...p.flat().twice().d]);
  });

  it('does not take a fat letter for a box, nor the hole in one', () => {
    const p = new Pic(400, 300);
    // An "O" with strokes 34 thick and a stem like that of an "I", 22 wide.
    for (let y = 0; y < 300; y++) for (let x = 0; x < 400; x++) { const r = Math.hypot(x - 120, y - 150); if (r <= 60 && r >= 26) p.d[y * 400 + x] = 20; }
    p.rect(250, 90, 22, 120, 20);
    const f = p.flat();
    expect([f.at(120, 105), f.at(260, 150)]).toEqual([0, 0]);
    expect([f.at(120, 150), f.at(5, 5)]).toEqual([255, 255]);
    expect(f.count(DARK)).toBe(p.count((v) => v === 20));
  });

  it('takes a large box with nothing in it for paper', () => {
    const f = new Pic(400, 300).rect(100, 80, 120, 90, 60).flat();
    expect(f.count(WHITE)).toBe(400 * 300);
  });

  it('copes with a picture that is one small button', () => {
    const p = new Pic(120, 40, 60).word(30, 15, 8, 250), f = p.flat();
    expect(f.at(3, 3)).toBe(255);
    expect(f.at(30, 18)).toBe(0);
    expect(f.count((v) => !WHITE(v))).toBe(p.count((v) => v === 250));
  });

  it('copes with a small picture of a box on a page', () => {
    const p = new Pic(240, 60).rect(20, 15, 200, 30, 40).word(30, 25, 8, 240), f = p.flat();
    expect([f.at(5, 5), f.at(22, 17)]).toEqual([255, 255]);
    expect(f.at(30, 28)).toBe(0);
  });

  it('gives a photo back as it came, and a picture too small to hold a word', () => {
    const p = new Pic(64, 64);
    let seed = 7;
    for (let i = 0; i < p.d.length; i++) { seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0; p.d[i] = seed >>> 24; }
    expect([...p.flat().d]).toEqual([...p.d]);
    const tiny = new Pic(7, 30, 40).rect(2, 2, 3, 20, 250);
    expect([...tiny.flat().d]).toEqual([...tiny.d]);
  });
});

describe('greyOf, flatten and enlarged', () => {
  it('weighs red, green and blue as the eye does', () => {
    expect([...greyOf(new Uint8ClampedArray([255, 255, 255, 255, 0, 0, 0, 255, 255, 0, 0, 255, 0, 255, 0, 255, 0, 0, 255, 255]), 5)]).toEqual([255, 0, 76, 149, 28]);
  });

  it('takes the pixels of a canvas in one step', () => {
    const p = new Pic(400, 200).rect(40, 60, 200, 30, 40).word(50, 70, 8, 240);
    const rgba = new Uint8ClampedArray(p.d.length * 4);
    p.d.forEach((v, i) => rgba.set([v, v, v, 255], i * 4));
    expect([...flatten(rgba, 400, 200, 1)]).toEqual([...p.flat().d]);
  });

  it('enlarges by working out what lies between the pixels', () => {
    const big = enlarged(new Uint8Array([0, 0, 255, 255, 0, 0, 255, 255]), 4, 2, 1.5);
    expect([big.w, big.h]).toEqual([6, 3]);
    expect([...big.data.slice(0, 6)]).toEqual([0, 0, 43, 212, 255, 255]);
    expect([...big.data.slice(6, 12)]).toEqual([...big.data.slice(0, 6)]);
    const flat = enlarged(new Uint8Array(12).fill(77), 4, 3, 2);
    expect([flat.w, flat.h, [...new Set(flat.data)]]).toEqual([8, 6, [77]]);
    const same = new Uint8Array([1, 2, 3, 4]);
    expect(enlarged(same, 2, 2, 1).data).toBe(same);
  });
});
