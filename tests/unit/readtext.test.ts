import { describe, expect, it } from 'vitest';
import { joinStrips, leftToRight, readPlan, readsOfStrip, tidy, toWords, withReads, type Read } from '../../src/shared/readtext';
import type { Word } from '../../src/shared/textlayer';

const read = (x: number, y: number, text: string, sure = 95, w = 40, h = 12): Read => ({ x, y, w, h, text, sure });
const texts = (reads: (Read | Word)[]) => reads.map((r) => (Array.isArray(r) ? r[4] : r.text)).join(' ');

describe('readPlan', () => {
  it('reads a small picture in one piece, enlarged by half', () => {
    expect(readPlan(1280, 400, 1)).toEqual({ scale: 1, up: 1.5, dpi: 144, strips: [{ y: 0, h: 400, from: 0, to: 400 }] });
  });

  it('cuts a tall picture into strips that share a band with their neighbours', () => {
    const { strips } = readPlan(2560, 3171, 1, false, 4);
    expect(strips.length).toBe(4);
    // Between them the strips answer for every row once.
    expect(strips[0].from).toBe(0);
    expect(strips[3].to).toBe(3171);
    for (let i = 1; i < 4; i++) expect(strips[i].from).toBe(strips[i - 1].to);
    // Each is handed 50 rows more at both ends, where the picture has them.
    for (const s of strips) expect([s.y, s.y + s.h]).toEqual([Math.max(0, s.from - 50), Math.min(3171, s.to + 50)]);
  });

  it('never starts a strip between two rows', () => {
    for (const [w, h, scale] of [[1600, 2790, 1.25], [1408, 4321, 1.1], [1919, 2999, 1.5]]) {
      for (const s of readPlan(w, h, scale, false, 4).strips) expect([s.y, s.h, s.from, s.to].every(Number.isInteger), `${w} x ${h} at ${scale}`).toBe(true);
    }
  });

  it('enlarges less on a denser screen and more on a page that was zoomed out', () => {
    expect(readPlan(2880, 1000, 2)).toMatchObject({ scale: 2, up: 1, dpi: 192 });
    expect(readPlan(1920, 1000, 1.5)).toMatchObject({ scale: 1.5, up: 1, dpi: 144 });
    expect(readPlan(960, 500, 0.75)).toMatchObject({ scale: 0.75, up: 2, dpi: 144 });
    expect(readPlan(400, 300, 0.25)).toMatchObject({ scale: 0.5, up: 3, dpi: 144 });
  });

  it('takes an opened picture for a screenshot at 100%, unless it is too wide to be one', () => {
    expect(readPlan(1920, 1080, 1, true)).toMatchObject({ scale: 1, up: 1.5, dpi: 144 });
    expect(readPlan(3024, 1964, 1, true)).toMatchObject({ scale: 1.5, up: 1, dpi: 144 });
  });

  it('does not enlarge a picture that would get too wide', () => {
    expect(readPlan(4000, 1000, 1)).toMatchObject({ up: 1.5, dpi: 144 });
    expect(readPlan(4500, 1000, 1)).toMatchObject({ up: 1, dpi: 96 });
  });

  it('makes a strip for every reader, but none shorter than 500, and none much taller than 1400', () => {
    expect(readPlan(1280, 1200, 1, false, 4).strips.length).toBe(2);
    expect(readPlan(1280, 1200, 1, false, 1).strips.length).toBe(1);
    expect(readPlan(1280, 2400, 1, false, 4).strips.length).toBe(4);
    expect(readPlan(1280, 6000, 1, false, 1).strips.length).toBe(5);
    // Twice as many rows make the same page on a screen of twice the density.
    expect(readPlan(2560, 12000, 2, false, 1).strips.length).toBe(5);
  });

  it('keeps the strips of a very wide picture small enough to read', () => {
    for (const [w, h, scale] of [[5120, 20000, 2], [5800, 9000, 1], [3840, 30000, 1], [12000, 5000, 1]]) {
      const plan = readPlan(w, h, scale, false, 4);
      for (const s of plan.strips) expect(w * s.h * plan.up * plan.up, `${w} x ${h} at ${scale}`).toBeLessThanOrEqual(9_000_000);
      expect(plan.strips[plan.strips.length - 1].to).toBe(h);
    }
  });
});

describe('tidy', () => {
  it('takes off the pieces of table lines the engine reads as part of a word', () => {
    expect(tidy('|Total|')).toBe('Total');
    expect(tidy('_name_')).toBe('name');
    expect(tidy(' ¦ 12.50 ')).toBe('12.50');
    expect(tidy('|')).toBe('');
  });

  it('takes off a bracket that has no partner, and leaves a pair alone', () => {
    expect(tidy('[Paid')).toBe('Paid');
    expect(tidy('Paid]')).toBe('Paid');
    expect(tidy('{x')).toBe('x');
    expect(tidy('[1]')).toBe('[1]');
    expect(tidy('|[Paid|')).toBe('Paid');
    expect(tidy('(net)')).toBe('(net)');
  });
});

/** A row of the engine's table: level 4 is a line of text, level 5 a word. */
const row = (level: number, left: number, top: number, width: number, height: number, sure: number, text = '') => [level, 1, 1, 1, 1, 1, left, top, width, height, sure, text].join('\t');

describe('readsOfStrip', () => {
  // A strip that was handed rows 100 to 400 of an 800 x 1000 picture and answers for rows 150 to 350, read at one and a half times its size.
  const strip = { y: 100, h: 300, from: 150, to: 350 };
  const size = { w: 800, h: 1000 };

  it('places a word in the picture: left and right from the word, top and bottom from its line', () => {
    const tsv = [row(1, 0, 0, 1200, 450, -1), row(4, 30, 150, 600, 30, -1), row(5, 30, 156, 90, 18, 96.4, 'Total'), row(5, 135, 152, 60, 24, 91, 'due')].join('\n');
    expect(readsOfStrip(tsv, strip, 1.5, size)).toEqual([
      { x: 20, y: 200, w: 60, h: 20, text: 'Total', sure: 96.4 },
      { x: 90, y: 200, w: 40, h: 20, text: 'due', sure: 91 },
    ]);
  });

  it('takes only the lines whose middle lies in the rows the strip answers for', () => {
    const tsv = [
      row(4, 0, 30, 300, 30, -1), row(5, 0, 30, 60, 30, 95, 'above'),       // rows 120 to 140
      row(4, 0, 60, 300, 30, -1), row(5, 0, 60, 60, 30, 95, 'first'),       // rows 140 to 160: its middle is row 150
      row(4, 0, 345, 300, 30, -1), row(5, 0, 345, 60, 30, 95, 'last'),      // rows 330 to 350
      row(4, 0, 360, 300, 30, -1), row(5, 0, 360, 60, 30, 95, 'below'),     // rows 340 to 360: its middle is row 350
    ].join('\n');
    expect(texts(readsOfStrip(tsv, strip, 1.5, size))).toBe('first last');
  });

  it('tidies each word, and leaves out what is nothing after that', () => {
    const tsv = [row(4, 30, 150, 600, 30, -1), row(5, 30, 150, 90, 30, 90, '|Paid'), row(5, 150, 150, 6, 30, 90, '|'), row(5, 180, 150, 90, 30, 90, ' '), row(5, 300, 150, 90, 30, 90, 'a\tb')].join('\n');
    expect(texts(readsOfStrip(tsv, strip, 1.5, size))).toBe('Paid a b');
  });

  it('keeps a word inside the picture, and skips rows it cannot make sense of', () => {
    const tsv = ['', 'not a row', row(5, 0, 150, 60, 30, 90, 'no-line-yet'), row(4, -9, 150, 1300, 30, -1), row(5, -9, 150, 60, 30, 90, 'edge'), row(5, 1170, 150, 60, 30, 90, 'end'), row(5, 1200, 150, 30, 30, 90, 'outside')].join('\n');
    expect(readsOfStrip(tsv, strip, 1.5, size)).toEqual([
      { x: 0, y: 200, w: 34, h: 20, text: 'edge', sure: 90 },
      { x: 780, y: 200, w: 20, h: 20, text: 'end', sure: 90 },
    ]);
  });
});

describe('toWords', () => {
  it('keeps the words the engine is sure enough of, and a mark only when it is very sure', () => {
    const words = toWords([read(0, 0, 'guess', 29), read(0, 30, 'Paid', 30), read(0, 60, '-', 74), read(0, 90, '§', 75), read(0, 120, '7', 31), read(0, 150, '(a)', 40)]);
    expect(texts(words)).toBe('Paid § 7 (a)');
    expect(words[0]).toEqual([0, 30, 40, 12, 'Paid']);
  });
});

describe('leftToRight', () => {
  it('puts the cells of a table row in order when the engine gave them out of order', () => {
    const reads = [read(353, 390, 'corner'), read(697, 390, '63.75', 95, 37, 11), read(833, 391, 'Overdue', 95, 57, 11), read(54, 390, 'Priya', 95, 33, 14), read(92, 390, 'Raman', 95, 47, 14)];
    expect(texts(leftToRight(reads))).toBe('Priya Raman corner 63.75 Overdue');
  });

  it('leaves lines that follow each other down the page as the engine gave them', () => {
    // Two columns, read one after the other: the second column starts higher up than the first ended.
    const reads = [read(300, 10, 'left'), read(350, 10, 'one'), read(20, 40, 'left'), read(70, 40, 'two'), read(600, 10, 'right'), read(650, 10, 'one'), read(600, 40, 'right'), read(650, 40, 'two')];
    expect(leftToRight(reads)).toEqual(reads);
  });

  it('counts two words as on one level when they overlap by half the height of the smaller', () => {
    expect(texts(leftToRight([read(200, 100, 'b', 95, 40, 12), read(20, 106, 'a', 95, 40, 12)]))).toBe('a b');
    expect(texts(leftToRight([read(200, 100, 'b', 95, 40, 12), read(20, 107, 'a', 95, 40, 12)]))).toBe('b a');
    expect(texts(leftToRight([read(200, 100, 'B', 95, 40, 40), read(20, 120, 'a', 95, 40, 10)]))).toBe('a B');
  });
});

describe('joinStrips', () => {
  it('leaves out a word that the strip before has in the same place', () => {
    const parts = [[read(10, 100, 'top'), read(10, 300, 'seam')], [read(11, 301, 'seam'), read(60, 300, 'next'), read(10, 500, 'bottom')]];
    expect(texts(joinStrips(parts))).toBe('top seam next bottom');
  });

  it('keeps words that only touch, and compares neighbouring strips only', () => {
    // Overlapping by less than half of the smaller word is not the same place.
    expect(texts(joinStrips([[read(10, 300, 'one')], [read(31, 300, 'two')]]))).toBe('one two');
    expect(texts(joinStrips([[read(10, 300, 'one')], [read(29, 300, 'two')]]))).toBe('one');
    expect(texts(joinStrips([[read(10, 300, 'one')], [], [read(10, 300, 'again')]]))).toBe('one again');
  });
});

describe('withReads', () => {
  const page: Word[] = [[10, 10, 60, 16, 'Invoice'], [80, 10, 20, 16, '14'], [104, 10, 30, 16, 'min'], [10, 400, 50, 16, 'Total', 1]];

  it('keeps every word the page gave, as it was and in its order, and adds the read ones after them', () => {
    const out = withReads(page, [[300, 200, 70, 14, 'Beetroot'], [380, 200, 40, 14, 'April']]);
    expect(out.slice(0, 4)).toEqual(page);
    expect(texts(out.slice(4))).toBe('Beetroot April');
  });

  it('leaves out a read word that is a page word read again', () => {
    // On the page's word, a little off, and spelled wrong: the page knows better.
    expect(texts(withReads(page, [[12, 12, 58, 12, 'lnvoice'], [300, 200, 70, 14, 'Beetroot']]).slice(4))).toBe('Beetroot');
    // Two page words read as one: the middle of each lies on it.
    expect(withReads(page, [[80, 11, 54, 13, '14min']])).toEqual(page);
    // One page word read as two.
    expect(withReads(page, [[10, 11, 20, 13, 'Inv'], [32, 11, 38, 13, 'oice']])).toEqual(page);
  });

  it('adds a word that only lies beside a page word, however close', () => {
    expect(texts(withReads(page, [[136, 10, 40, 16, 'left'], [10, 28, 60, 16, 'below']]).slice(4))).toBe('left below');
  });

  it('finds page words far apart and very large ones', () => {
    const wide: Word[] = [[0, 0, 3000, 400, 'BANNER'], [5000, 9000, 40, 12, 'far']];
    expect(withReads(wide, [[1400, 150, 200, 100, 'banner'], [5002, 9001, 36, 10, 'fat'], [5000, 9100, 40, 12, 'new']])).toEqual([...wide, [5000, 9100, 40, 12, 'new']]);
  });

  it('gives the read words back when the page gave none', () => {
    const reads: Word[] = [[300, 200, 70, 14, 'Beetroot']];
    expect(withReads([], reads)).toBe(reads);
  });
});
